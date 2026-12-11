const prisma = require("../config/database");
const gameReviewService = require("./review/game-review.service");
const { AI_REVIEW_WAIT_MS } = require("./review/review-config");
const { AppError } = require("../middleware/error.middleware");

/**
 * Pure function to map a public GameReview result into the legacy response shape
 * expected by mobile and legacy clients.
 */
function toLegacyFormat(publicReview, { whiteName = "White", blackName = "Black" } = {}) {
  const analysisReview = (publicReview && publicReview.review) || {};
  const moves = analysisReview.moves || [];
  const keyMoments = analysisReview.keyMoments || [];

  // Best moves (max 3): BRILLIANT, then GREAT, then BEST where epAfter - epBefore was largest or checkmate (#)
  const candidateBestMoves = moves.filter((m) =>
    ["BRILLIANT", "GREAT", "BEST"].includes(m.label)
  );

  candidateBestMoves.sort((a, b) => {
    const tierOrder = { BRILLIANT: 1, GREAT: 2, BEST: 3 };
    const tierA = tierOrder[a.label] || 99;
    const tierB = tierOrder[b.label] || 99;
    if (tierA !== tierB) return tierA - tierB;

    const aMate = a.san && a.san.endsWith("#") ? 1 : 0;
    const bMate = b.san && b.san.endsWith("#") ? 1 : 0;
    if (aMate !== bMate) return bMate - aMate;

    const diffA = (a.epAfter ?? 0) - (a.epBefore ?? 0);
    const diffB = (b.epAfter ?? 0) - (b.epBefore ?? 0);
    return diffB - diffA;
  });

  const bestMoves = candidateBestMoves.slice(0, 3).map((m) => {
    const isMate = m.san && m.san.endsWith("#");
    let title = "Best Move";
    let explanation = "Engine's top choice.";

    if (m.label === "BRILLIANT") {
      title = "Brilliant Move";
      explanation = "Sacrificed material leading to a decisive advantage.";
    } else if (m.label === "GREAT") {
      title = "Great Move";
      explanation = "Only move that maintained the advantage.";
    } else if (isMate) {
      title = "Decisive Checkmate";
      explanation = "Delivered checkmate ending the game instantly.";
    }

    if (m.comment) {
      explanation = m.comment;
    }

    return {
      moveNumber: m.moveNumber,
      player: m.color === "w" ? "White" : "Black",
      san: m.san,
      title,
      explanation,
    };
  });

  // Worst moves (max 3): from keyMoments (BLUNDER, MISTAKE, MISS), highest epLoss first
  const worstMoves = keyMoments.slice(0, 3).map((km) => {
    const move = moves[km.ply - 1] || {};
    let title = "Mistake";
    if (km.label === "BLUNDER") {
      title = "Blunder";
    } else if (km.label === "MISS") {
      title = "Missed Opportunity";
    } else if (km.label === "MISTAKE") {
      title = "Mistake";
    }

    const betterMove = move.bestMove?.san || km.san;
    const player = km.color === "w" ? "White" : "Black";
    const epLossPct = Math.round((km.epLoss || 0) * 100);

    let explanation = `Lost ${epLossPct}% winning chances.`;
    if (move.comment) {
      explanation = move.comment;
    }

    return {
      moveNumber: move.moveNumber || Math.ceil(km.ply / 2),
      player,
      san: km.san,
      title,
      explanation,
      betterMove,
    };
  });

  const coach = analysisReview.coach || {};
  const accuracyWhite =
    analysisReview.accuracyWhite !== null && analysisReview.accuracyWhite !== undefined
      ? Math.round(analysisReview.accuracyWhite * 10) / 10
      : 0;
  const accuracyBlack =
    analysisReview.accuracyBlack !== null && analysisReview.accuracyBlack !== undefined
      ? Math.round(analysisReview.accuracyBlack * 10) / 10
      : 0;

  let turningPointDesc = coach.turningPoint;
  if (!turningPointDesc) {
    if (worstMoves.length > 0) {
      const biggestTurn = worstMoves[0];
      turningPointDesc = `Move ${biggestTurn.moveNumber}: ${biggestTurn.player} played ${biggestTurn.san}, shifting the advantage decisively (${biggestTurn.betterMove} was stronger).`;
    } else {
      turningPointDesc = "Evenly contested tactical struggle throughout the match.";
    }
  }

  const avgAcc = (accuracyWhite + accuracyBlack) / 2;
  const fallbackCoachRating =
    avgAcc >= 90
      ? "Master"
      : avgAcc >= 80
      ? "Advanced"
      : avgAcc >= 65
      ? "Intermediate"
      : "Beginner";

  return {
    summary:
      coach.summary ||
      `${whiteName} (${accuracyWhite}%) faced ${blackName} (${accuracyBlack}%). A tactical match.`,
    verdict: coach.verdict || (avgAcc >= 85 ? "High Precision Contest" : "Tactical Battle"),
    coachRating: coach.coachRating || fallbackCoachRating,
    accuracyWhite,
    accuracyBlack,
    bestMoves,
    worstMoves,
    turningPoint: turningPointDesc,
    keyTakeaway:
      coach.keyTakeaway ||
      (worstMoves.length > 0
        ? "Before making every move, check your opponent's threats and candidate responses."
        : "Maintain central piece control and coordinate your major pieces for the endgame."),
    moves,
    counts: analysisReview.counts || { w: {}, b: {} },
    evalGraph: analysisReview.evalGraph || [],
    depth: publicReview.depth || 14,
    timingMs: publicReview.timingMs || analysisReview.timingMs,
  };
}

class AiReviewService {
  /**
   * Thin adapter bridging legacy requests to the new GameReview queue & cache.
   *
   * @param {number|string} gameIdOrCode - Game numeric ID or unique gameCode
   * @param {object} user - Authenticated user object
   * @returns {Promise<object>} Legacy response shape
   */
  async analyzeGame(gameIdOrCode, user) {
    let targetNumericId =
      !isNaN(gameIdOrCode) && !isNaN(parseInt(gameIdOrCode, 10))
        ? parseInt(gameIdOrCode, 10)
        : null;

    let onDoneHandler = null;
    let onFailedHandler = null;
    let waitTimer = null;

    try {
      const waitPromise = new Promise((resolve, reject) => {
        onDoneHandler = (payload) => {
          if (targetNumericId && payload.gameId === targetNumericId) {
            resolve({ type: "done", payload });
          }
        };

        onFailedHandler = (payload) => {
          if (targetNumericId && payload.gameId === targetNumericId) {
            reject(
              new AppError(
                "REVIEW_FAILED",
                "Could not analyse this game right now. Please try again later.",
                503
              )
            );
          }
        };

        gameReviewService.reviewEvents.on("done", onDoneHandler);
        gameReviewService.reviewEvents.on("failed", onFailedHandler);

        waitTimer = setTimeout(() => {
          reject(
            new AppError(
              "REVIEW_PENDING",
              "Review is still being prepared. Please try again in a moment.",
              503
            )
          );
        }, AI_REVIEW_WAIT_MS || 110000);
      });

      // 1. Request review from authoritative background queue
      const initial = await gameReviewService.requestReview(gameIdOrCode, user);
      targetNumericId = initial.gameId;

      let publicReview;
      if (initial.status === "DONE") {
        publicReview = initial;
      } else if (initial.status === "FAILED") {
        throw new AppError(
          "REVIEW_FAILED",
          "Could not analyse this game right now. Please try again later.",
          503
        );
      } else {
        // PENDING or RUNNING: wait for background worker event
        await waitPromise;
        publicReview = await gameReviewService.getReview(gameIdOrCode, user);
      }

      // 2. Load player names for display
      const game = await gameReviewService._resolveGame(gameIdOrCode);
      const whiteName = game.whitePlayer?.name || "White (Player)";
      const blackName =
        game.blackPlayer?.name ||
        (game.gameType === "PLAYER_VS_AI"
          ? `AI (${game.aiDifficulty ? game.aiDifficulty.charAt(0).toUpperCase() + game.aiDifficulty.slice(1).toLowerCase() : "Medium"})`
          : "Black (Player)");

      return toLegacyFormat(publicReview, { whiteName, blackName });
    } finally {
      if (waitTimer) {
        clearTimeout(waitTimer);
      }
      if (onDoneHandler) {
        gameReviewService.reviewEvents.removeListener("done", onDoneHandler);
      }
      if (onFailedHandler) {
        gameReviewService.reviewEvents.removeListener("failed", onFailedHandler);
      }
    }
  }
}

const service = new AiReviewService();
service.toLegacyFormat = toLegacyFormat;

module.exports = service;
