const { EventEmitter } = require("events");
const { Chess } = require("chess.js");
const prisma = require("../../config/database");
const { AppError } = require("../../middleware/error.middleware");
const {
  REVIEW_VERSION,
  REVIEW_DEPTH,
  REVIEW_MULTIPV,
  ENGINE_VERSION,
  MIN_PLIES,
  MAX_ATTEMPTS,
  PROGRESS_STEP,
  AUTO_REVIEW_ENABLED,
  AUTO_REVIEW_MIN_PLIES,
  AUTO_QUEUE_MAX,
} = require("./review-config");
const reviewConfig = require("./review-config");
const { generateCoachText } = require("./coach-text");
const { analyseGame } = require("./analyse-game");

// Module-level hook for test mocking
let analyseGameFn = analyseGame;

function __setAnalyseGameForTests(fn) {
  analyseGameFn = fn || analyseGame;
}

function isDbUnavailableError(err) {
  if (!err) return false;
  const msg = String(err.message || "");
  const driverMsg = String(err.meta?.driverAdapterError?.message || "");
  return (
    err.name === "PrismaClientInitializationError" ||
    err.code === "P1001" ||
    err.code === "ECONNREFUSED" ||
    err.code === "XX000" ||
    msg.includes("Can't reach database server") ||
    msg.includes("tenant/user") ||
    msg.includes("timed out") ||
    driverMsg.includes("tenant/user") ||
    driverMsg.includes("DatabaseNotReachable")
  );
}

/**
 * Format a database GameReview row into the canonical public API representation
 */
function toPublic(row) {
  if (!row) return null;
  const summary = row.summary && typeof row.summary === "object" ? row.summary : {};
  return {
    gameId: row.gameId,
    status: row.status,
    progress: row.progress,
    depth: row.depth,
    reviewVersion: row.reviewVersion,
    error: row.status === "FAILED" ? row.error : null,
    review:
      row.status === "DONE"
        ? {
            accuracyWhite: row.accuracyWhite,
            accuracyBlack: row.accuracyBlack,
            whiteRating: row.whiteRating,
            blackRating: row.blackRating,
            openingName: row.openingName,
            openingEco: row.openingEco,
            counts: summary.counts || null,
            evalGraph: summary.evalGraph || [],
            keyMoments: summary.keyMoments || [],
            coach: summary.coach || null,
            moves: row.moves || [],
          }
        : null,
    createdAt: row.createdAt,
    finishedAt: row.finishedAt,
  };
}

class GameReviewService {
  constructor() {
    this.reviewEvents = new EventEmitter();
    this._highQueue = []; // FIFO array of user-requested gameIds
    this._lowQueue = []; // FIFO array of automatic / startup recovered gameIds
    this._queueSet = new Set(); // O(1) membership check across both queues
    this._isProcessing = false;
    this._currentJobGameId = null;
    this._stopped = false;
    this._idleWaiters = [];
    this._inMemoryReviews = new Map();
    this._nextInMemoryReviewId = 1;
  }

  _getInMemoryGame(gameIdOrCode) {
    try {
      const { inMemoryGames } = require("../game.service");
      if (!inMemoryGames) return null;
      const rawStr = String(gameIdOrCode ?? "").trim();
      const parsedNum = /^\d+$/.test(rawStr) ? parseInt(rawStr, 10) : NaN;
      if (Number.isInteger(parsedNum) && inMemoryGames.has(parsedNum)) {
        return inMemoryGames.get(parsedNum);
      }
      const upper = rawStr.toUpperCase();
      if (upper && inMemoryGames.has(upper)) {
        return inMemoryGames.get(upper);
      }
    } catch {}
    return null;
  }

  _countActiveInMemoryForUser(userId) {
    let count = 0;
    for (const row of this._inMemoryReviews.values()) {
      if (
        row.requestedById === userId &&
        (row.status === "PENDING" || row.status === "RUNNING")
      ) {
        count++;
      }
    }
    return count;
  }

  async _findReviewRow(gameId, preferMemory = false) {
    if (this._inMemoryReviews.has(gameId)) {
      return this._inMemoryReviews.get(gameId);
    }
    if (preferMemory) {
      return null;
    }
    try {
      return await prisma.gameReview.findUnique({ where: { gameId } });
    } catch (err) {
      if (isDbUnavailableError(err)) {
        return this._inMemoryReviews.get(gameId) || null;
      }
      throw err;
    }
  }

  _upsertInMemoryRow(gameId, data) {
    const now = new Date();
    const existing = this._inMemoryReviews.get(gameId);
    if (!existing) {
      const created = {
        id: this._nextInMemoryReviewId++,
        gameId,
        status: data.status || "PENDING",
        requestedById: data.requestedById ?? null,
        depth: data.depth ?? REVIEW_DEPTH,
        reviewVersion: data.reviewVersion ?? REVIEW_VERSION,
        engineVersion: data.engineVersion ?? ENGINE_VERSION,
        progress: data.progress ?? 0,
        attempts: data.attempts ?? 0,
        accuracyWhite: data.accuracyWhite ?? null,
        accuracyBlack: data.accuracyBlack ?? null,
        whiteRating: data.whiteRating ?? null,
        blackRating: data.blackRating ?? null,
        openingName: data.openingName ?? null,
        openingEco: data.openingEco ?? null,
        moves: data.moves ?? null,
        summary: data.summary ?? null,
        error: data.error ?? null,
        createdAt: data.createdAt || now,
        startedAt: data.startedAt ?? null,
        finishedAt: data.finishedAt ?? null,
      };
      this._inMemoryReviews.set(gameId, created);
      return created;
    }
    const next = { ...existing, ...data };
    if (data.attempts && typeof data.attempts === "object" && data.attempts.increment) {
      next.attempts = (existing.attempts || 0) + data.attempts.increment;
    }
    this._inMemoryReviews.set(gameId, next);
    return next;
  }

  _queueLength() {
    return this._highQueue.length + this._lowQueue.length;
  }

  _queueSnapshot() {
    return {
      high: [...this._highQueue],
      low: [...this._lowQueue],
      running: this._currentJobGameId,
    };
  }

  _inQueue(gameId) {
    return this._queueSet.has(gameId) || this._currentJobGameId === gameId;
  }

  _enqueueHigh(gameId) {
    if (this._currentJobGameId === gameId) {
      return;
    }

    // Check if waiting in lowQueue: promote!
    const lowIdx = this._lowQueue.indexOf(gameId);
    if (lowIdx !== -1) {
      this._lowQueue.splice(lowIdx, 1);
      this._highQueue.push(gameId);
      if (!this._stopped) {
        setImmediate(() => this._processNext());
      }
      return;
    }

    // If already in highQueue: do nothing
    if (this._highQueue.includes(gameId)) {
      return;
    }

    this._highQueue.push(gameId);
    this._queueSet.add(gameId);
    if (!this._stopped) {
      setImmediate(() => this._processNext());
    }
  }

  _enqueueLow(gameId) {
    if (this._currentJobGameId === gameId || this._queueSet.has(gameId)) {
      return;
    }

    if (this._lowQueue.length >= reviewConfig.AUTO_QUEUE_MAX) {
      console.warn(
        `[GameReview:auto] lowQueue full (${this._lowQueue.length}/${reviewConfig.AUTO_QUEUE_MAX}), dropping auto review for game ${gameId}`
      );
      return;
    }

    this._lowQueue.push(gameId);
    this._queueSet.add(gameId);
    if (!this._stopped) {
      setImmediate(() => this._processNext());
    }
  }

  _enqueue(gameId) {
    this._enqueueHigh(gameId);
  }

  _isIdle() {
    if (this._stopped) {
      return !this._isProcessing;
    }
    return (
      this._highQueue.length === 0 &&
      this._lowQueue.length === 0 &&
      !this._isProcessing
    );
  }

  waitForIdle() {
    if (this._isIdle()) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this._idleWaiters.push(resolve);
    });
  }

  _notifyIdle() {
    if (this._isIdle()) {
      while (this._idleWaiters.length > 0) {
        const waiter = this._idleWaiters.shift();
        waiter();
      }
    }
  }

  async stop() {
    this._stopped = true;
    return this.waitForIdle();
  }

  start() {
    this._stopped = false;
    setImmediate(() => this._processNext());
  }

  /**
   * Helper to load game with players and moves by numeric id or gameCode
   */
  async _resolveGame(gameIdOrCode) {
    const rawStr = String(gameIdOrCode ?? "").trim();
    const parsedNum = /^\d+$/.test(rawStr) ? parseInt(rawStr, 10) : NaN;
    const isInt32 = Number.isInteger(parsedNum) && parsedNum > 0 && parsedNum <= 2147483647;

    // Fast-path for offline/in-memory games created when DB is unavailable
    const memFast = this._getInMemoryGame(gameIdOrCode);
    if (memFast && memFast.id >= 7000 && memFast.id < 9000) {
      return memFast;
    }

    const where = isInt32
      ? { id: parsedNum }
      : { gameCode: rawStr.toUpperCase() };

    let game = null;
    try {
      game = await prisma.game.findFirst({
        where,
        include: {
          whitePlayer: { select: { id: true, name: true, rating: true } },
          blackPlayer: { select: { id: true, name: true, rating: true } },
          moves: { orderBy: { id: "asc" } },
        },
      });
    } catch (err) {
      if (!isDbUnavailableError(err)) throw err;
      const memFallback = memFast || this._getInMemoryGame(gameIdOrCode);
      if (memFallback) return memFallback;
      throw err;
    }

    if (!game) {
      const memFallback = memFast || this._getInMemoryGame(gameIdOrCode);
      if (memFallback) return memFallback;
      throw new AppError("GAME_NOT_FOUND", "Game not found", 404);
    }
    return game;
  }

  /**
   * Helper to verify review access permissions
   */
  _checkAccess(game, user) {
    if (!user) {
      throw new AppError("FORBIDDEN", "You can only review your own games", 403);
    }
    const isAdmin = user.role === "ADMIN" || user.activeRole === "ADMIN";
    const isParticipant =
      user.id === game.whitePlayerId ||
      user.id === game.blackPlayerId ||
      user.id === game.createdBy;

    if (!isAdmin && !isParticipant) {
      throw new AppError("FORBIDDEN", "You can only review your own games", 403);
    }
  }

  async _createReviewRow(data, preferMemory = false) {
    if (preferMemory || this._inMemoryReviews.has(data.gameId)) {
      return this._upsertInMemoryRow(data.gameId, data);
    }
    try {
      return await prisma.gameReview.create({ data });
    } catch (err) {
      if (err.code === "P2002") {
        return await prisma.gameReview.findUnique({
          where: { gameId: data.gameId },
        });
      }
      if (isDbUnavailableError(err)) {
        return this._upsertInMemoryRow(data.gameId, data);
      }
      throw err;
    }
  }

  async _updateReviewRow(row, data, preferMemory = false) {
    if (preferMemory || this._inMemoryReviews.has(row.gameId)) {
      return this._upsertInMemoryRow(row.gameId, data);
    }
    try {
      return await prisma.gameReview.update({
        where: { id: row.id },
        data,
      });
    } catch (err) {
      if (isDbUnavailableError(err)) {
        return this._upsertInMemoryRow(row.gameId, data);
      }
      throw err;
    }
  }

  /**
   * Request review generation for a game
   */
  async requestReview(gameIdOrCode, user) {
    // 1. Load game
    const game = await this._resolveGame(gameIdOrCode);

    // 2. Access check
    this._checkAccess(game, user);

    // 3. Status check
    if (game.status !== "COMPLETED") {
      throw new AppError(
        "GAME_NOT_FINISHED",
        "Game review is available after the game ends",
        409
      );
    }

    // 4. Count plies
    let plyCount = (game.moves && game.moves.length) || 0;
    if (plyCount === 0 && game.pgn) {
      try {
        const pgnChess = new Chess();
        pgnChess.loadPgn(game.pgn);
        plyCount = pgnChess.history().length;
      } catch (err) {}
    }
    if (plyCount < MIN_PLIES) {
      throw new AppError("GAME_TOO_SHORT", "Not enough moves to review", 409);
    }

    const preferMemory = false;

    // 5. Look up existing GameReview
    let reviewRow = await this._findReviewRow(game.id, preferMemory);

    if (reviewRow) {
      if (reviewRow.status === "DONE") {
        if (reviewRow.reviewVersion === REVIEW_VERSION) {
          return toPublic(reviewRow);
        }
        // Stale version: reset to PENDING and enqueue
        reviewRow = await this._updateReviewRow(
          reviewRow,
          {
            status: "PENDING",
            progress: 0,
            attempts: 0,
            error: null,
            depth: REVIEW_DEPTH,
            reviewVersion: REVIEW_VERSION,
            engineVersion: ENGINE_VERSION,
          },
          preferMemory
        );
        this._enqueueHigh(game.id);
        return toPublic(reviewRow);
      }

      if (reviewRow.status === "PENDING" || reviewRow.status === "RUNNING") {
        if (reviewRow.status === "PENDING") {
          if (!reviewRow.requestedById && user?.id) {
            await this._updateReviewRow(
              reviewRow,
              { requestedById: user.id },
              preferMemory
            ).catch(() => {});
          }
          this._enqueueHigh(game.id);
        }
        return toPublic(reviewRow);
      }

      if (reviewRow.status === "FAILED") {
        if (reviewRow.attempts < MAX_ATTEMPTS) {
          reviewRow = await this._updateReviewRow(
            reviewRow,
            {
              status: "PENDING",
              progress: 0,
              error: null,
            },
            preferMemory
          );
          this._enqueueHigh(game.id);
          return toPublic(reviewRow);
        }
        // attempts >= MAX_ATTEMPTS
        return toPublic(reviewRow);
      }
    } else {
      // None -> create PENDING row
      reviewRow = await this._createReviewRow(
        {
          gameId: game.id,
          status: "PENDING",
          requestedById: user.id,
          depth: REVIEW_DEPTH,
          reviewVersion: REVIEW_VERSION,
          engineVersion: ENGINE_VERSION,
        },
        preferMemory
      );
      this._enqueueHigh(game.id);
    }

    return toPublic(reviewRow);
  }

  /**
   * Get current review status and data
   */
  async getReview(gameIdOrCode, user) {
    const game = await this._resolveGame(gameIdOrCode);
    this._checkAccess(game, user);

    const preferMemory = false;
    const reviewRow = await this._findReviewRow(game.id, preferMemory);

    if (!reviewRow) {
      throw new AppError(
        "REVIEW_NOT_FOUND",
        "No review requested for this game yet",
        404
      );
    }

    return toPublic(reviewRow);
  }

  /**
   * Automatically enqueue a game for review if eligible.
   * Safe fire-and-forget: never throws, logs with [GameReview:auto].
   */
  async enqueueAutoReview(gameId) {
    try {
      if (!reviewConfig.AUTO_REVIEW_ENABLED) {
        return;
      }

      if (!gameId || isNaN(gameId)) {
        return;
      }
      const numGameId = parseInt(gameId, 10);

      // Fast-path: if lowQueue is already at max, drop early
      if (this._lowQueue.length >= reviewConfig.AUTO_QUEUE_MAX) {
        console.warn(
          `[GameReview:auto] lowQueue full (${this._lowQueue.length}/${reviewConfig.AUTO_QUEUE_MAX}), skipping auto review for game ${numGameId}`
        );
        return;
      }

      if (this._inQueue(numGameId)) {
        return;
      }

      // Load game (fast-path for offline/in-memory games)
      const memGame = this._getInMemoryGame(numGameId);
      let game = memGame && memGame.id >= 7000 && memGame.id < 9000 ? memGame : null;
      const preferMemory = false;
      if (!game) {
        try {
          game = await prisma.game.findUnique({
            where: { id: numGameId },
            select: {
              id: true,
              status: true,
              gameType: true,
              pgn: true,
              moves: { select: { id: true } },
            },
          });
        } catch (err) {
          if (!isDbUnavailableError(err)) throw err;
          game = memGame;
        }
        if (!game) {
          game = memGame;
        }
      }

      if (!game) {
        return;
      }

      if (game.status !== "COMPLETED") {
        return;
      }

      if (
        game.gameType !== "PLAYER_VS_PLAYER" &&
        game.gameType !== "PLAYER_VS_AI"
      ) {
        return;
      }

      let plyCount = (game.moves && game.moves.length) || 0;
      if (plyCount === 0 && game.pgn) {
        try {
          const pgnChess = new Chess();
          pgnChess.loadPgn(game.pgn);
          plyCount = pgnChess.history().length;
        } catch (err) {}
      }

      if (plyCount < reviewConfig.AUTO_REVIEW_MIN_PLIES) {
        return;
      }

      // If a GameReview row already exists (any status) -> return
      const existing = await this._findReviewRow(numGameId, preferMemory);
      if (existing) {
        return;
      }

      if (this._lowQueue.length >= reviewConfig.AUTO_QUEUE_MAX) {
        console.warn(
          `[GameReview:auto] lowQueue full (${this._lowQueue.length}/${reviewConfig.AUTO_QUEUE_MAX}), skipping auto review for game ${numGameId}`
        );
        return;
      }

      await this._createReviewRow(
        {
          gameId: numGameId,
          status: "PENDING",
          requestedById: null,
          depth: reviewConfig.REVIEW_DEPTH,
          reviewVersion: reviewConfig.REVIEW_VERSION,
          engineVersion: reviewConfig.ENGINE_VERSION,
        },
        preferMemory
      );

      this._enqueueLow(numGameId);
    } catch (err) {
      console.error(
        `[GameReview:auto] Failed to enqueue auto review for game ${gameId}:`,
        err
      );
    }
  }

  /**
   * Recover pending and interrupted reviews from database on server startup.
   * Safe to call once; returns { requeuedHigh, requeuedLow, failed } and logs it.
   */
  async recoverOnStartup() {
    let requeuedHigh = 0;
    let requeuedLow = 0;
    let failed = 0;

    // 1. Rows with status RUNNING (the server died mid-job)
    const runningRows = await prisma.gameReview.findMany({
      where: { status: "RUNNING" },
    });

    const now = new Date();
    for (const row of runningRows) {
      if (row.attempts >= reviewConfig.MAX_ATTEMPTS) {
        await prisma.gameReview.update({
          where: { id: row.id },
          data: {
            status: "FAILED",
            error: "Interrupted by server restart",
            finishedAt: now,
          },
        });
        failed++;
      } else {
        await prisma.gameReview.update({
          where: { id: row.id },
          data: {
            status: "PENDING",
            progress: 0,
          },
        });
      }
    }

    // 2. All PENDING rows ordered by createdAt asc
    const pendingRows = await prisma.gameReview.findMany({
      where: { status: "PENDING" },
      orderBy: { createdAt: "asc" },
    });

    for (const row of pendingRows) {
      if (this._inQueue(row.gameId)) {
        continue;
      }

      if (row.requestedById !== null && row.requestedById !== undefined) {
        this._enqueueHigh(row.gameId);
        requeuedHigh++;
      } else {
        if (this._lowQueue.length < reviewConfig.AUTO_QUEUE_MAX) {
          this._enqueueLow(row.gameId);
          requeuedLow++;
        }
      }
    }

    const summary = { requeuedHigh, requeuedLow, failed };
    console.log(
      `[GameReview] Startup recovery complete: ${requeuedHigh} high-priority, ${requeuedLow} low-priority queued, ${failed} marked failed`
    );
    return summary;
  }

  /**
   * Internal queue worker loop
   */
  async _processNext() {
    if (this._stopped || this._isProcessing) {
      this._notifyIdle();
      return;
    }

    let gameId = null;
    if (this._highQueue.length > 0) {
      gameId = this._highQueue.shift();
    } else if (this._lowQueue.length > 0) {
      gameId = this._lowQueue.shift();
    }

    if (!gameId) {
      this._notifyIdle();
      return;
    }

    this._queueSet.delete(gameId);
    this._currentJobGameId = gameId;
    this._isProcessing = true;

    try {
      await this._runJob(gameId);
    } catch (err) {
      // Uncaught top-level errors are swallowed to keep queue alive
      console.error(`[GameReview] Unexpected error processing game ${gameId}:`, err);
    } finally {
      this._currentJobGameId = null;
      this._isProcessing = false;
      this._notifyIdle();
      // Continue queue
      if (!this._stopped) {
        this._processNext();
      }
    }
  }

  /**
   * Execute an individual game review job
   */
  async _runJob(gameId) {
    // 1. Atomically claim
    const now = new Date();
    let isMemoryRow = this._inMemoryReviews.has(gameId);

    if (isMemoryRow) {
      const existingMem = this._inMemoryReviews.get(gameId);
      if (!existingMem || existingMem.status !== "PENDING") {
        return;
      }
      this._upsertInMemoryRow(gameId, {
        status: "RUNNING",
        startedAt: now,
        progress: 0,
        attempts: (existingMem.attempts || 0) + 1,
      });
    } else {
      const claim = await prisma.gameReview.updateMany({
        where: { gameId, status: "PENDING" },
        data: {
          status: "RUNNING",
          startedAt: now,
          progress: 0,
          attempts: { increment: 1 },
        },
      });

      if (claim.count === 0) {
        return;
      }
    }

    // 2. Reload game
    let game = null;
    if (isMemoryRow) {
      game = await this._resolveGame(gameId).catch(() => null);
    } else {
      try {
        game = await prisma.game.findUnique({
          where: { id: gameId },
          include: {
            whitePlayer: { select: { id: true, name: true, rating: true } },
            blackPlayer: { select: { id: true, name: true, rating: true } },
            moves: { orderBy: { id: "asc" } },
          },
        });
      } catch (err) {
        if (!isDbUnavailableError(err)) throw err;
        game = this._getInMemoryGame(gameId);
      }
      if (!game) {
        game = this._getInMemoryGame(gameId);
      }
    }

    if (!game) {
      throw new Error(`Game ${gameId} not found during review run`);
    }

    const userIds = [game.whitePlayerId, game.blackPlayerId].filter(
      (id) => typeof id === "number" && id !== null
    );

    try {
      // Moves source
      let moveSANs = [];
      if (game.moves && game.moves.length > 0) {
        moveSANs = game.moves.map((m) => m.san);
      } else if (game.pgn) {
        const pgnChess = new Chess();
        pgnChess.loadPgn(game.pgn);
        moveSANs = pgnChess.history();
      }

      // 3. Ratings at game time
      const whiteRating = game.whitePlayerId
        ? (game.whitePlayer?.rating ?? 1200) - (game.whiteRatingChange ?? 0)
        : null;
      const blackRating = game.blackPlayerId
        ? (game.blackPlayer?.rating ?? 1200) - (game.blackRatingChange ?? 0)
        : null;

      // 4. OnProgress callback bounded to PROGRESS_STEP
      let lastEmittedProgress = 0;
      const onProgress = async (percent) => {
        const currentStep = Math.floor(percent / PROGRESS_STEP) * PROGRESS_STEP;
        if (currentStep > lastEmittedProgress && currentStep <= 100) {
          lastEmittedProgress = currentStep;
          if (isMemoryRow || this._inMemoryReviews.has(gameId)) {
            this._upsertInMemoryRow(gameId, { progress: currentStep });
          } else {
            await prisma.gameReview
              .update({
                where: { gameId },
                data: { progress: currentStep },
              })
              .catch(() => {});
          }

          this.reviewEvents.emit("progress", {
            gameId,
            userIds,
            progress: currentStep,
          });
        }
      };

      // 4. Run Stockfish analysis
      const analysis = await analyseGameFn(
        {
          moves: moveSANs,
          pgn: game.pgn || null,
          whiteRating,
          blackRating,
        },
        {
          depth: REVIEW_DEPTH,
          multiPv: REVIEW_MULTIPV,
          onProgress,
        }
      );

      // 5. Player names
      const whiteName = game.whitePlayer?.name || "White";
      const blackName =
        game.blackPlayer?.name ||
        (game.gameType === "PLAYER_VS_AI"
          ? `Stockfish (${
              game.aiDifficulty
                ? game.aiDifficulty.charAt(0).toUpperCase() +
                  game.aiDifficulty.slice(1).toLowerCase()
                : "Medium"
            })`
          : "Black");

      // 6. Coach commentary
      const coach = await generateCoachText({
        whiteName,
        blackName,
        accuracyWhite: analysis.accuracyWhite,
        accuracyBlack: analysis.accuracyBlack,
        keyMoments: analysis.keyMoments,
        moves: analysis.moves,
      });

      // Merge moment comments into matching moves by ply
      const commentMap = new Map();
      if (coach && Array.isArray(coach.momentComments)) {
        for (const mc of coach.momentComments) {
          if (mc && typeof mc.ply === "number" && mc.comment) {
            commentMap.set(mc.ply, mc.comment);
          }
        }
      }

      const enrichedMoves = (analysis.moves || []).map((m) => {
        if (commentMap.has(m.ply)) {
          return { ...m, comment: commentMap.get(m.ply) };
        }
        return m;
      });

      // 7. Save results
      const summary = {
        counts: analysis.counts,
        evalGraph: analysis.evalGraph,
        keyMoments: analysis.keyMoments,
        coach: {
          summary: coach.summary,
          verdict: coach.verdict,
          keyTakeaway: coach.keyTakeaway,
          coachRating: coach.coachRating,
          turningPoint: coach.turningPoint,
        },
        timingMs: analysis.timingMs,
      };

      const doneData = {
        status: "DONE",
        progress: 100,
        accuracyWhite: analysis.accuracyWhite,
        accuracyBlack: analysis.accuracyBlack,
        whiteRating,
        blackRating,
        moves: enrichedMoves,
        summary,
        error: null,
        finishedAt: new Date(),
      };

      if (isMemoryRow || this._inMemoryReviews.has(gameId)) {
        this._upsertInMemoryRow(gameId, doneData);
      } else {
        await prisma.gameReview.update({
          where: { gameId },
          data: doneData,
        });
      }

      if (lastEmittedProgress < 100) {
        this.reviewEvents.emit("progress", {
          gameId,
          userIds,
          progress: 100,
        });
      }

      this.reviewEvents.emit("done", { gameId, userIds });
    } catch (err) {
      const shortMessage = err.message ? err.message.slice(0, 500) : "Review analysis failed";
      const latestRow = await this._findReviewRow(gameId, isMemoryRow).catch(() => null);
      const attemptNum = latestRow?.attempts || 1;
      console.error(`[GameReview] job failed gameId=${gameId} attempt=${attemptNum}`);

      if (isMemoryRow || this._inMemoryReviews.has(gameId)) {
        this._upsertInMemoryRow(gameId, {
          status: "FAILED",
          error: shortMessage,
          finishedAt: new Date(),
        });
      } else {
        await prisma.gameReview
          .update({
            where: { gameId },
            data: {
              status: "FAILED",
              error: shortMessage,
              finishedAt: new Date(),
            },
          })
          .catch(() => {});
      }

      this.reviewEvents.emit("failed", {
        gameId,
        userIds,
        message: shortMessage,
      });
    }
  }
}

const gameReviewService = new GameReviewService();

// Export singleton along with test helpers
module.exports = gameReviewService;
module.exports.gameReviewService = gameReviewService;
module.exports.toPublic = toPublic;
module.exports.__setAnalyseGameForTests = __setAnalyseGameForTests;
