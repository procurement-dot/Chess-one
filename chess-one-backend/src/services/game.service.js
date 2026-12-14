const fs = require("fs");
const path = require("path");
const prisma = require("../config/database");
const { generateGameCode } = require("../utils/game-code");
const { STARTING_FEN } = require("../utils/chess");
const { parseTimeControl, getLiveTimes } = require("./clock.service");
const { determineResult } = require("./result.service");
const { applyRating } = require("./rating.service");
const { emitToGame } = require("../config/socket");
const { AppError } = require("../middleware/error.middleware");

const inMemoryGames = new Map();
let nextInMemoryGameId = 7000;

const withTimeout = (promise, ms = 2000) =>
  Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`Prisma operation timed out after ${ms}ms`)), ms)
    ),
  ]);

function saveGamesToCache() {
  // Safe in-memory persist hook
}

class GameService {
  /**
   * Helper to format tournament info on games
   */
  _formatTournamentInfo(game) {
    if (!game.tournamentId) return null;
    const roundNumber = game.pairing?.round?.roundNumber ?? null;
    const boardNumber = game.pairing?.boardNumber ?? null;
    const name = game.tournament?.name || game.pairing?.round?.tournament?.name || null;
    return {
      id: game.tournamentId,
      name,
      roundNumber,
      boardNumber,
    };
  }

  /**
   * Helper to resolve game by integer ID or string gameCode
   */
  async findGameByIdOrCode(identifier, include = {}) {
    const isNum = !isNaN(identifier) && !isNaN(parseInt(identifier, 10));
    const numId = isNum ? parseInt(identifier, 10) : null;
    const strCode = identifier ? identifier.toString().toUpperCase() : null;

    // Only shortcut to in-memory for synthetic offline IDs (>= 7000); always read authoritative DB state for persisted games
    if (numId && numId >= 7000 && inMemoryGames.has(numId)) {
      return inMemoryGames.get(numId);
    }

    const where = isNum
      ? { id: numId }
      : { gameCode: strCode };

    let game = null;
    try {
      game = await withTimeout(
        prisma.game.findFirst({
          where,
          include: {
            creator: { select: { id: true, name: true, email: true, rating: true, avatarUrl: true } },
            whitePlayer: { select: { id: true, name: true, email: true, rating: true, avatarUrl: true } },
            blackPlayer: { select: { id: true, name: true, email: true, rating: true, avatarUrl: true } },
            winner: { select: { id: true, name: true, email: true, rating: true } },
            tournament: { select: { id: true, name: true } },
            pairing: {
              select: {
                boardNumber: true,
                round: {
                  select: {
                    roundNumber: true,
                    tournament: { select: { id: true, name: true } },
                  },
                },
              },
            },
            ...include,
          },
        }),
        5000
      );
    } catch (err) {
      if (numId && inMemoryGames.has(numId)) return inMemoryGames.get(numId);
      if (strCode && inMemoryGames.has(strCode)) return inMemoryGames.get(strCode);
      throw err;
    }

    if (!game) {
      if (numId && inMemoryGames.has(numId)) return inMemoryGames.get(numId);
      if (strCode && inMemoryGames.has(strCode)) return inMemoryGames.get(strCode);
      return null;
    }

    // Cache in memory for instant subsequent lookups
    inMemoryGames.set(game.id, game);
    if (game.gameCode) inMemoryGames.set(game.gameCode, game);

    return game;
  }

  /**
   * Create a new chess game (PvP or PvAI)
   */
  async createGame({ userId, gameType, timeControl, colorPreference = "RANDOM", aiDifficulty = "MEDIUM" }) {
    // Validate time control format
    const { initialTimeMs } = parseTimeControl(timeControl);

    // Generate unique game code
    let gameCode = generateGameCode();

    // Determine assigned colors
    let whitePlayerId = null;
    let blackPlayerId = null;

    let assignedColor = colorPreference;
    if (colorPreference === "RANDOM") {
      assignedColor = Math.random() < 0.5 ? "WHITE" : "BLACK";
    }

    if (assignedColor === "WHITE") {
      whitePlayerId = userId;
    } else {
      blackPlayerId = userId;
    }

    if (gameType === "PLAYER_VS_AI") {
      try {
        const game = await withTimeout(
          prisma.game.create({
            data: {
              gameCode,
              gameType: "PLAYER_VS_AI",
              status: "ACTIVE",
              createdBy: userId,
              whitePlayerId,
              blackPlayerId,
              aiDifficulty,
              timeControl,
              whiteTimeMs: initialTimeMs,
              blackTimeMs: initialTimeMs,
              fen: STARTING_FEN,
              pgn: "",
              currentTurn: "WHITE",
              startedAt: new Date(),
              lastMoveAt: null,
            },
          }),
          2000
        );

        // Cache in memory for instant lookups
        inMemoryGames.set(game.id, game);
        inMemoryGames.set(String(game.id), game);
        inMemoryGames.set(game.gameCode, game);

        // If AI is playing as White, schedule AI's opening move immediately
        if (!whitePlayerId) {
          const moveService = require("./move.service");
          moveService._scheduleAIMove(game.id, aiDifficulty);
        }

        return {
          gameId: game.id,
          gameCode: game.gameCode,
          gameType: game.gameType,
          status: game.status,
          playerColor: assignedColor,
          aiDifficulty: game.aiDifficulty,
          timeControl: game.timeControl,
        };
      } catch (dbErr) {
        console.warn("[GameService] Database unavailable for AI game create, falling back to inMemoryGames:", dbErr.message);
        const memGame = {
          id: nextInMemoryGameId++,
          gameCode,
          gameType: "PLAYER_VS_AI",
          status: "ACTIVE",
          createdBy: userId,
          whitePlayerId,
          blackPlayerId,
          aiDifficulty,
          timeControl,
          whiteTimeMs: initialTimeMs,
          blackTimeMs: initialTimeMs,
          fen: STARTING_FEN,
          pgn: "",
          currentTurn: "WHITE",
          startedAt: new Date(),
          lastMoveAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        inMemoryGames.set(memGame.id, memGame);
        inMemoryGames.set(String(memGame.id), memGame);
        inMemoryGames.set(memGame.gameCode, memGame);
        saveGamesToCache();

        if (!whitePlayerId) {
          const moveService = require("./move.service");
          moveService._scheduleAIMove(memGame.id, aiDifficulty);
        }

        return {
          gameId: memGame.id,
          gameCode: memGame.gameCode,
          gameType: memGame.gameType,
          status: memGame.status,
          playerColor: assignedColor,
          aiDifficulty: memGame.aiDifficulty,
          timeControl: memGame.timeControl,
        };
      }
    }

    // PLAYER_VS_PLAYER: Game waits for opponent
    try {
      const game = await withTimeout(
        prisma.game.create({
          data: {
            gameCode,
            gameType: "PLAYER_VS_PLAYER",
            status: "WAITING",
            createdBy: userId,
            whitePlayerId,
            blackPlayerId,
            timeControl,
            whiteTimeMs: initialTimeMs,
            blackTimeMs: initialTimeMs,
            fen: STARTING_FEN,
            pgn: "",
            currentTurn: "WHITE",
          },
        }),
        2000
      );

      inMemoryGames.set(game.id, game);
      inMemoryGames.set(String(game.id), game);
      inMemoryGames.set(game.gameCode, game);

      return {
        gameId: game.id,
        gameCode: game.gameCode,
        gameType: game.gameType,
        status: game.status,
        playerColor: assignedColor,
        timeControl: game.timeControl,
      };
    } catch (dbErr) {
      console.warn("[GameService] Database unavailable for PvP createGame, falling back to inMemoryGames:", dbErr.message);
      const userStore = require("../store/user.store");
      const creatorUser = userStore.getUser(userId) || { id: parseInt(userId, 10), name: `Player ${userId}`, rating: 1200 };
      const memGame = {
        id: nextInMemoryGameId++,
        gameCode,
        gameType: "PLAYER_VS_PLAYER",
        status: "WAITING",
        createdBy: userId,
        whitePlayerId,
        blackPlayerId,
        timeControl,
        whiteTimeMs: initialTimeMs,
        blackTimeMs: initialTimeMs,
        fen: STARTING_FEN,
        pgn: "",
        currentTurn: "WHITE",
        createdAt: new Date(),
        updatedAt: new Date(),
        creator: creatorUser,
        whitePlayer: assignedColor === "WHITE" ? creatorUser : null,
        blackPlayer: assignedColor === "BLACK" ? creatorUser : null,
      };
      inMemoryGames.set(memGame.id, memGame);
      inMemoryGames.set(String(memGame.id), memGame);
      inMemoryGames.set(memGame.gameCode, memGame);
      saveGamesToCache();

      return {
        gameId: memGame.id,
        gameCode: memGame.gameCode,
        gameType: memGame.gameType,
        status: memGame.status,
        playerColor: assignedColor,
        timeControl: memGame.timeControl,
      };
    }
  }

  /**
   * Get basic game details
   */
  async getGame(gameId) {
    const game = await this.findGameByIdOrCode(gameId);
    if (!game) {
      throw new AppError("GAME_NOT_FOUND", "Game not found", 404);
    }
    const userStore = require("../store/user.store");

    if (game.whitePlayerId) {
      const u = userStore.getUser(game.whitePlayerId);
      if (u && u.name) {
        game.whitePlayer = { ...u };
      }
    }
    if (game.blackPlayerId) {
      const u = userStore.getUser(game.blackPlayerId);
      if (u && u.name) {
        game.blackPlayer = { ...u };
      }
    }

    return {
      id: game.id,
      gameId: game.id,
      gameCode: game.gameCode,
      gameType: game.gameType,
      status: game.status,
      whitePlayerId: game.whitePlayerId,
      blackPlayerId: game.blackPlayerId,
      creator: game.creator,
      whitePlayer: game.whitePlayer,
      blackPlayer: game.blackPlayer,
      timeControl: game.timeControl,
      aiDifficulty: game.aiDifficulty,
      currentTurn: game.currentTurn,
      fen: game.fen,
      whiteTimeMs: game.whiteTimeMs,
      blackTimeMs: game.blackTimeMs,
      result: game.result,
      winner: game.winner,
      createdAt: game.createdAt,
      startedAt: game.startedAt,
      finishedAt: game.finishedAt,
      tournament: this._formatTournamentInfo(game),
    };
  }

  /**
   * Join a waiting game directly using gameId or gameCode
   */
  async joinGame({ gameId, userId }) {
    const game = await this.findGameByIdOrCode(gameId);

    // If user is already in the game, return current game info
    if (game.whitePlayerId === userId || game.blackPlayerId === userId) {
      return {
        gameId: game.id,
        gameCode: game.gameCode,
        status: game.status,
        playerColor: game.whitePlayerId === userId ? "WHITE" : "BLACK",
      };
    }

    if (game.tournamentId) {
      throw new AppError("NOT_A_PLAYER", "You are not a player in this tournament game", 403);
    }

    if (game.status !== "WAITING") {
      throw new AppError("GAME_ALREADY_STARTED", "Game is no longer waiting for players", 400);
    }

    if (game.createdBy === userId) {
      throw new AppError("ALREADY_CREATOR", "You cannot join your own game as an opponent", 400);
    }

    let whitePlayerId = game.whitePlayerId;
    let blackPlayerId = game.blackPlayerId;
    let joiningPlayerColor = "BLACK";

    if (whitePlayerId && !blackPlayerId) {
      blackPlayerId = userId;
      joiningPlayerColor = "BLACK";
    } else if (blackPlayerId && !whitePlayerId) {
      whitePlayerId = userId;
      joiningPlayerColor = "WHITE";
    } else {
      whitePlayerId = game.createdBy;
      blackPlayerId = userId;
      joiningPlayerColor = "BLACK";
    }

    const { initialTimeMs } = parseTimeControl(game.timeControl);
    const now = new Date();

    let updatedGame = null;
    try {
      updatedGame = await prisma.game.update({
        where: { id: game.id },
        data: {
          status: "ACTIVE",
          whitePlayerId,
          blackPlayerId,
          whiteTimeMs: initialTimeMs,
          blackTimeMs: initialTimeMs,
          startedAt: now,
          lastMoveAt: null,
        },
        include: {
          creator: { select: { id: true, name: true, email: true, rating: true } },
          whitePlayer: { select: { id: true, name: true, email: true, rating: true } },
          blackPlayer: { select: { id: true, name: true, email: true, rating: true } },
        },
      });
    } catch (err) {
      const userStore = require("../store/user.store");
      game.status = "ACTIVE";
      game.whitePlayerId = whitePlayerId;
      game.blackPlayerId = blackPlayerId;
      game.whiteTimeMs = initialTimeMs;
      game.blackTimeMs = initialTimeMs;
      game.startedAt = now;
      game.lastMoveAt = null;
      if (whitePlayerId) game.whitePlayer = userStore.getUser(whitePlayerId) || game.whitePlayer;
      if (blackPlayerId) game.blackPlayer = userStore.getUser(blackPlayerId) || game.blackPlayer;
      inMemoryGames.set(game.id, game);
      if (game.gameCode) inMemoryGames.set(game.gameCode, game);
      saveGamesToCache();
      updatedGame = game;
    }

    const payload = {
      gameId: updatedGame.id,
      gameCode: updatedGame.gameCode,
      status: updatedGame.status,
      playerColor: joiningPlayerColor,
      whitePlayer: updatedGame.whitePlayer,
      blackPlayer: updatedGame.blackPlayer,
      timeControl: updatedGame.timeControl,
      fen: updatedGame.fen,
      currentTurn: updatedGame.currentTurn,
    };

    emitToGame(updatedGame.id, "game:started", payload);
    emitToGame(updatedGame.id, "game:players-updated", {
      gameId: updatedGame.id,
      whitePlayer: updatedGame.whitePlayer,
      blackPlayer: updatedGame.blackPlayer,
    });
    return payload;
  }

  /**
   * Get live game state with clocks (authoritative for reconnection)
   */
  async getGameState(gameId) {
    const game = await this.findGameByIdOrCode(gameId);

    // Calculate live clocks and check for timeout
    const liveTimes = getLiveTimes(game);

    if (liveTimes.isTimedOut && game.status === "ACTIVE") {
      // Game timed out during inactivity
      const timeoutResult = determineResult({
        reason: "TIMEOUT",
        game,
        movingPlayerColor: liveTimes.timedOutColor,
      });

      let updated = null;
      try {
        updated = await prisma.game.update({
          where: { id: game.id },
          data: {
            status: timeoutResult.status,
            result: timeoutResult.result,
            winnerId: timeoutResult.winnerId,
            finishedAt: timeoutResult.finishedAt,
            whiteTimeMs: liveTimes.whiteTimeMs,
            blackTimeMs: liveTimes.blackTimeMs,
          },
        });
      } catch (err) {
        game.status = timeoutResult.status;
        game.result = timeoutResult.result;
        game.winnerId = timeoutResult.winnerId;
        game.finishedAt = timeoutResult.finishedAt;
        game.whiteTimeMs = liveTimes.whiteTimeMs;
        game.blackTimeMs = liveTimes.blackTimeMs;
        updated = game;
      }

      const ratingResult = await applyRating(game.id).catch(() => null);
    require("./review/game-review.service").enqueueAutoReview(game.id);
      require("./review/game-review.service").enqueueAutoReview(game.id);

      emitToGame(game.id, "game:finished", {
        gameId: game.id,
        gameCode: game.gameCode,
        result: updated.result,
        winnerId: updated.winnerId,
        whiteRatingChange: ratingResult?.whiteRatingChange ?? null,
        blackRatingChange: ratingResult?.blackRatingChange ?? null,
        whiteRating: ratingResult?.whiteRating ?? null,
        blackRating: ratingResult?.blackRating ?? null,
      });

      return {
        gameId: updated.id,
        gameCode: updated.gameCode,
        status: updated.status,
        fen: updated.fen,
        currentTurn: updated.currentTurn,
        whiteTimeMs: updated.whiteTimeMs,
        blackTimeMs: updated.blackTimeMs,
        lastMoveAt: updated.lastMoveAt,
        result: updated.result,
        winnerId: updated.winnerId,
        drawOfferFrom: updated.drawOfferFrom,
        whiteRatingChange: ratingResult?.whiteRatingChange ?? updated.whiteRatingChange ?? null,
        blackRatingChange: ratingResult?.blackRatingChange ?? updated.blackRatingChange ?? null,
      };
    }

    // Auto-trigger AI move if it's currently AI's turn in an active match
    if (
      game.gameType === "PLAYER_VS_AI" &&
      game.status === "ACTIVE" &&
      ((game.currentTurn === "WHITE" && !game.whitePlayerId) ||
        (game.currentTurn === "BLACK" && !game.blackPlayerId))
    ) {
      try {
        const moveService = require("./move.service");
        moveService._scheduleAIMove(game.id, game.aiDifficulty);
      } catch {}
    }

    let moveCount = 0;
    try {
      moveCount = await prisma.gameMove.count({ where: { gameId: game.id } });
    } catch (err) {
      moveCount = (game.moves && game.moves.length) || 0;
    }

    return {
      id: game.id,
      gameId: game.id,
      gameCode: game.gameCode,
      status: game.status,
      fen: game.fen,
      currentTurn: game.currentTurn,
      whiteTimeMs: liveTimes.whiteTimeMs,
      blackTimeMs: liveTimes.blackTimeMs,
      lastMoveAt: game.lastMoveAt,
      result: game.result,
      winnerId: game.winnerId,
      drawOfferFrom: game.drawOfferFrom,
      whiteRatingChange: game.whiteRatingChange,
      blackRatingChange: game.blackRatingChange,
      moveCount,
      tournament: this._formatTournamentInfo(game),
    };
  }

  /**
   * Cancel a waiting game (Creator only)
   */
  async cancelWaitingGame({ gameId, userId }) {
    const game = await this.findGameByIdOrCode(gameId);

    if (game.tournamentId) {
      throw new AppError("TOURNAMENT_GAME_LOCKED", "Tournament games can't be aborted or cancelled", 403);
    }

    if (game.createdBy !== userId) {
      throw new AppError("FORBIDDEN", "Only the game creator can cancel the game", 403);
    }

    if (game.status !== "WAITING") {
      throw new AppError("GAME_ALREADY_STARTED", "Cannot cancel a game that is no longer waiting", 400);
    }

    let updated = null;
    try {
      updated = await prisma.game.update({
        where: { id: game.id },
        data: { status: "CANCELLED" },
      });
    } catch (err) {
      game.status = "CANCELLED";
      updated = game;
    }

    emitToGame(game.id, "game:cancelled", {
      gameId: game.id,
      gameCode: game.gameCode,
    });

    return {
      gameId: updated.id,
      status: updated.status,
    };
  }

  /**
   * Abort game (first move timeout or disconnect)
   */
  async abortGame({ gameId, userId, reason = "FIRST_MOVE_TIMEOUT" }) {
    const game = await this.findGameByIdOrCode(gameId);

    if (game.tournamentId) {
      throw new AppError("TOURNAMENT_GAME_LOCKED", "Tournament games can't be aborted or cancelled", 403);
    }

    if (game.status === "COMPLETED" || game.status === "CANCELLED") {
      return { gameId: game.id, status: game.status, alreadyFinished: true };
    }

    let updated = null;
    try {
      updated = await prisma.game.update({
        where: { id: game.id },
        data: {
          status: "CANCELLED",
          finishedAt: new Date(),
        },
      });
    } catch (err) {
      game.status = "CANCELLED";
      game.finishedAt = new Date();
      updated = game;
    }

    const payload = {
      gameId: game.id,
      gameCode: game.gameCode,
      status: "CANCELLED",
      abortedBy: userId || null,
      reason,
    };

    emitToGame(game.id, "game:aborted", payload);
    emitToGame(game.id, "game:cancelled", payload);

    return payload;
  }

  /**
   * Resign an active game
   */
  async resignGame({ gameId, userId }) {
    const game = await this.findGameByIdOrCode(gameId);

    if (game.status !== "ACTIVE") {
      throw new AppError("GAME_NOT_ACTIVE", "Can only resign an active game", 400);
    }

    const isWhite = game.whitePlayerId === userId;
    const isBlack = game.blackPlayerId === userId;

    if (!isWhite && !isBlack) {
      throw new AppError("NOT_A_PLAYER", "You are not a player in this game", 403);
    }

    const resigningColor = isWhite ? "WHITE" : "BLACK";
    const resultData = determineResult({
      reason: "RESIGNATION",
      game,
      movingPlayerColor: resigningColor,
    });

    let updated = null;
    try {
      updated = await prisma.game.update({
        where: { id: game.id },
        data: {
          status: resultData.status,
          result: resultData.result,
          winnerId: resultData.winnerId,
          finishedAt: resultData.finishedAt,
        },
      });
    } catch (err) {
      game.status = resultData.status;
      game.result = resultData.result;
      game.winnerId = resultData.winnerId;
      game.finishedAt = resultData.finishedAt;
      updated = game;
    }

    const ratingResult = await applyRating(game.id).catch(() => null);
    require("./review/game-review.service").enqueueAutoReview(game.id);

    const payload = {
      gameId: game.id,
      gameCode: game.gameCode,
      result: updated.result,
      resignedBy: userId,
      winnerId: updated.winnerId,
      whiteRatingChange: ratingResult?.whiteRatingChange ?? null,
      blackRatingChange: ratingResult?.blackRatingChange ?? null,
      whiteRating: ratingResult?.whiteRating ?? null,
      blackRating: ratingResult?.blackRating ?? null,
    };

    emitToGame(game.id, "game:resigned", payload);
    emitToGame(game.id, "game:finished", payload);

    return payload;
  }

  /**
   * Offer a draw
   */
  async offerDraw({ gameId, userId }) {
    const game = await this.findGameByIdOrCode(gameId);

    if (game.status !== "ACTIVE") {
      throw new AppError("GAME_NOT_ACTIVE", "Cannot offer draw in an inactive game", 400);
    }

    const isWhite = game.whitePlayerId === userId;
    const isBlack = game.blackPlayerId === userId;

    if (!isWhite && !isBlack) {
      throw new AppError("NOT_A_PLAYER", "You are not a player in this game", 403);
    }

    const playerColor = isWhite ? "WHITE" : "BLACK";

    if (game.drawOfferFrom) {
      throw new AppError("DRAW_OFFER_EXISTS", "A draw offer is already pending", 400);
    }

    try {
      await prisma.game.update({
        where: { id: game.id },
        data: { drawOfferFrom: playerColor },
      });
    } catch (err) {
      game.drawOfferFrom = playerColor;
    }

    const payload = {
      gameId: game.id,
      offeredByColor: playerColor,
      offeredByUserId: userId,
    };

    emitToGame(game.id, "game:draw-offered", payload);

    return payload;
  }

  /**
   * Respond to a draw offer (accept or reject)
   */
  async respondDraw({ gameId, userId, accept }) {
    const game = await this.findGameByIdOrCode(gameId);

    if (game.status !== "ACTIVE") {
      throw new AppError("GAME_NOT_ACTIVE", "Game is not active", 400);
    }

    if (!game.drawOfferFrom) {
      throw new AppError("NO_DRAW_OFFER", "No draw offer exists to respond to", 400);
    }

    const isWhite = game.whitePlayerId === userId;
    const isBlack = game.blackPlayerId === userId;

    if (!isWhite && !isBlack) {
      throw new AppError("NOT_A_PLAYER", "You are not a player in this game", 403);
    }

    const responderColor = isWhite ? "WHITE" : "BLACK";

    if (game.drawOfferFrom === responderColor) {
      throw new AppError("CANNOT_ACCEPT_OWN_DRAW", "You cannot respond to your own draw offer", 400);
    }

    if (accept) {
      let updated = null;
      try {
        updated = await prisma.game.update({
          where: { id: game.id },
          data: {
            status: "COMPLETED",
            result: "DRAW",
            drawOfferFrom: null,
            finishedAt: new Date(),
          },
        });
      } catch (err) {
        game.status = "COMPLETED";
        game.result = "DRAW";
        game.drawOfferFrom = null;
        game.finishedAt = new Date();
        updated = game;
      }

      const ratingResult = await applyRating(game.id).catch(() => null);
    require("./review/game-review.service").enqueueAutoReview(game.id);
      require("./review/game-review.service").enqueueAutoReview(game.id);

      const payload = {
        gameId: game.id,
        gameCode: game.gameCode,
        result: "DRAW",
        winnerId: null,
        whiteRatingChange: ratingResult?.whiteRatingChange ?? null,
        blackRatingChange: ratingResult?.blackRatingChange ?? null,
        whiteRating: ratingResult?.whiteRating ?? null,
        blackRating: ratingResult?.blackRating ?? null,
      };

      emitToGame(game.id, "game:draw-accepted", payload);
      emitToGame(game.id, "game:finished", payload);

      return payload;
    } else {
      try {
        await prisma.game.update({
          where: { id: game.id },
          data: { drawOfferFrom: null },
        });
      } catch (err) {
        game.drawOfferFrom = null;
      }

      const payload = {
        gameId: game.id,
        rejectedByUserId: userId,
      };

      emitToGame(game.id, "game:draw-rejected", payload);

      return payload;
    }
  }

  /**
   * Get moves of a game
   */
  async getGameMoves(gameId) {
    const game = await this.findGameByIdOrCode(gameId);
    if (!game) return [];
    if (inMemoryGames.has(game.id) && Array.isArray(game.moves)) {
      return game.moves;
    }

    try {
      const moves = await withTimeout(
        prisma.gameMove.findMany({
          where: { gameId: game.id },
          orderBy: { id: "asc" },
          select: {
            id: true,
            moveNumber: true,
            color: true,
            from: true,
            to: true,
            promotion: true,
            san: true,
            createdAt: true,
          },
        }),
        1500
      );

      return moves;
    } catch (err) {
      return game.moves || [];
    }
  }

  /**
   * Get game PGN
   */
  async getGamePgn(gameId) {
    const game = await this.findGameByIdOrCode(gameId);
    return {
      gameId: game.id,
      gameCode: game.gameCode,
      pgn: game.pgn || "",
    };
  }

  /**
   * Get game final result
   */
  async getGameResult(gameId) {
    const game = await this.findGameByIdOrCode(gameId);

    let winner = null;
    let loser = null;

    if (game.winnerId) {
      if (game.whitePlayerId === game.winnerId) {
        winner = game.whitePlayer;
        loser = game.blackPlayer;
      } else {
        winner = game.blackPlayer;
        loser = game.whitePlayer;
      }
    }

    return {
      game: {
        id: game.id,
        gameCode: game.gameCode,
        gameType: game.gameType,
        status: game.status,
      },
      players: {
        white: game.whitePlayer,
        black: game.blackPlayer,
      },
      result: game.result,
      winner,
      loser,
      rating: {
        applied: game.ratingApplied,
        whiteRatingChange: game.whiteRatingChange,
        blackRatingChange: game.blackRatingChange,
      },
      finalFen: game.fen,
      pgn: game.pgn,
      finishedAt: game.finishedAt,
    };
  }

  /**
   * Get games for authenticated user
   */
  async getMyGames({ userId, status, gameType, page = 1, limit = 20 }) {
    const take = parseInt(limit, 10);
    const skip = (parseInt(page, 10) - 1) * take;

    const where = {
      OR: [
        { whitePlayerId: userId },
        { blackPlayerId: userId },
        { createdBy: userId },
      ],
    };

    if (status) {
      where.status = status;
    }

    if (gameType) {
      where.gameType = gameType;
    }

    try {
      const [total, games] = await Promise.all([
        prisma.game.count({ where }),
        prisma.game.findMany({
          where,
          take,
          skip,
          orderBy: { createdAt: "desc" },
          include: {
            whitePlayer: { select: { id: true, name: true, rating: true } },
            blackPlayer: { select: { id: true, name: true, rating: true } },
            winner: { select: { id: true, name: true, rating: true } },
          },
        }),
      ]);

      return {
        games,
        pagination: {
          page: parseInt(page, 10),
          limit: take,
          total,
          totalPages: Math.ceil(total / take),
        },
      };
    } catch (err) {
      const list = Array.from(inMemoryGames.values()).filter((g) => {
        return g.whitePlayerId === userId || g.blackPlayerId === userId || g.createdBy === userId;
      });
      return {
        games: list.slice(skip, skip + take),
        pagination: {
          page: parseInt(page, 10),
          limit: take,
          total: list.length,
          totalPages: Math.ceil(list.length / take) || 1,
        },
      };
    }
  }

  /**
   * Save complete final AI match state when played locally on client
   */
  async finishAiGame({ gameId, userId, fen, pgn, result, winnerId, whiteTimeMs, blackTimeMs, moves }) {
    const game = await this.findGameByIdOrCode(gameId);

    if (
      game.createdBy !== userId &&
      game.whitePlayerId !== userId &&
      game.blackPlayerId !== userId
    ) {
      throw new AppError("FORBIDDEN", "Only game player can record AI game results", 403);
    }

    const finishedAt = new Date();

    try {
      await prisma.$transaction(async (tx) => {
        if (moves && Array.isArray(moves) && moves.length > 0) {
          await tx.gameMove.deleteMany({ where: { gameId: game.id } });
          await tx.gameMove.createMany({
            data: moves.map((m, index) => ({
              gameId: game.id,
              moveNumber: m.moveNumber || Math.floor(index / 2) + 1,
              color: m.color || (index % 2 === 0 ? "WHITE" : "BLACK"),
              from: m.from,
              to: m.to,
              promotion: m.promotion || null,
              san: m.san || "",
              fenAfter: m.fenAfter || "",
              createdAt: m.createdAt ? new Date(m.createdAt) : new Date(),
            })),
          });
        }

        await tx.game.update({
          where: { id: game.id },
          data: {
            status: "COMPLETED",
            fen: fen || game.fen,
            pgn: pgn || game.pgn,
            result: result || "RESIGNATION",
            winnerId: winnerId !== undefined ? winnerId : null,
            whiteTimeMs: whiteTimeMs !== undefined ? whiteTimeMs : game.whiteTimeMs,
            blackTimeMs: blackTimeMs !== undefined ? blackTimeMs : game.blackTimeMs,
            finishedAt,
          },
        });
      });
    } catch (err) {
      game.status = "COMPLETED";
      game.fen = fen || game.fen;
      game.pgn = pgn || game.pgn;
      game.result = result || "RESIGNATION";
      game.winnerId = winnerId !== undefined ? winnerId : null;
      game.whiteTimeMs = whiteTimeMs !== undefined ? whiteTimeMs : game.whiteTimeMs;
      game.blackTimeMs = blackTimeMs !== undefined ? blackTimeMs : game.blackTimeMs;
      game.finishedAt = finishedAt;
      if (moves && Array.isArray(moves)) {
        game.moves = moves;
      }
    }

    return { gameId: game.id, status: "COMPLETED", result, winnerId };
  }
}

const gameService = new GameService();
gameService.inMemoryGames = inMemoryGames;
module.exports = gameService;
