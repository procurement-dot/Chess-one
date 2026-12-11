/**
 * @file classify.js
 * Pure classification and accuracy functions for game review.
 * No database, engine, network, or side effects.
 */

const REVIEW_CONFIG = Object.freeze({
  ep: Object.freeze({
    kBase: 0.0022,
    kPerRating: 0.0000012,
    minRating: 400,
    maxRating: 2800,
    defaultRating: 1200,
  }),
  cpClamp: 10000,
  thresholds: Object.freeze({
    excellent: 0.02,
    good: 0.05,
    inaccuracy: 0.10,
    mistake: 0.20,
  }),
});

/**
 * Frozen array of all possible move classification labels.
 */
const LABELS = Object.freeze([
  "BRILLIANT",
  "GREAT",
  "BEST",
  "EXCELLENT",
  "GOOD",
  "BOOK",
  "FORCED",
  "INACCURACY",
  "MISTAKE",
  "MISS",
  "BLUNDER",
]);

/**
 * Helper to round a number to a fixed number of decimals.
 * @param {number} value
 * @param {number} decimals
 * @returns {number}
 */
function roundTo(value, decimals) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return 0;
  }
  const factor = Math.pow(10, decimals);
  return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
}

/**
 * Converts a White-perspective centipawn score to the specified player's perspective.
 * Clamps to ±REVIEW_CONFIG.cpClamp. Null/undefined/NaN is treated as 0.
 *
 * @param {number|null|undefined} cpWhite - Centipawns from White's perspective (+ = good for White)
 * @param {"w"|"b"|string} color - Player color ("w" or "b")
 * @returns {number} Clamped centipawn score from player's perspective
 */
function toPlayerCp(cpWhite, color) {
  if (cpWhite === null || cpWhite === undefined || Number.isNaN(Number(cpWhite))) {
    return 0;
  }
  const val = Number(cpWhite);
  const isBlack = String(color).toLowerCase() === "b";
  const playerVal = isBlack ? -val : val;
  const limit = REVIEW_CONFIG.cpClamp;
  return Math.max(-limit, Math.min(limit, playerVal));
}

/**
 * Calculates a player's expected points (winning chance) from 0 to 1 based on centipawn eval and rating.
 *
 * @param {number} cpWhite - Centipawn score from White's perspective
 * @param {"w"|"b"|string} color - Player color
 * @param {number|null|undefined} rating - Player's Elo rating
 * @returns {number} Winning chance between 0 and 1
 */
function expectedPoints(cpWhite, color, rating) {
  const { kBase, kPerRating, minRating, maxRating, defaultRating } = REVIEW_CONFIG.ep;
  const rInput = (rating === null || rating === undefined || Number.isNaN(Number(rating)))
    ? defaultRating
    : Number(rating);
  const r = Math.max(minRating, Math.min(maxRating, rInput));
  const k = kBase + r * kPerRating;
  const cp = toPlayerCp(cpWhite, color);
  return 1 / (1 + Math.exp(-k * cp));
}

/**
 * Calculates rating-independent winning percentage from 0 to 100 (used for accuracy calculations).
 *
 * @param {number} cpWhite - Centipawn score from White's perspective
 * @param {"w"|"b"|string} color - Player color
 * @returns {number} Win percentage between 0 and 100
 */
function winPercent(cpWhite, color) {
  const cp = toPlayerCp(cpWhite, color);
  const win = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
  return Math.max(0, Math.min(100, win));
}

/**
 * Calculates accuracy for a single move based on win% before and after the move.
 *
 * @param {number} winBefore - Player's win% before the move (0..100)
 * @param {number} winAfter - Player's win% after the move (0..100)
 * @returns {number} Move accuracy between 0 and 100
 */
function moveAccuracy(winBefore, winAfter) {
  const loss = Math.max(0, Number(winBefore) - Number(winAfter));
  const acc = 103.1668 * Math.exp(-0.04354 * loss) - 3.1669;
  return Math.max(0, Math.min(100, acc));
}

/**
 * Aggregates per-move accuracies into an overall game accuracy for a player.
 * Averages the arithmetic mean and harmonic mean (punishing major blunders).
 *
 * @param {number[]} moveAccuracies - Array of move accuracies (0..100)
 * @returns {number|null} Overall accuracy rounded to 1 decimal, or null if empty
 */
function gameAccuracy(moveAccuracies) {
  if (!Array.isArray(moveAccuracies) || moveAccuracies.length === 0) {
    return null;
  }
  const n = moveAccuracies.length;
  let sum = 0;
  let harmonicSum = 0;
  for (let i = 0; i < n; i++) {
    const val = Number(moveAccuracies[i]);
    sum += val;
    harmonicSum += 1 / Math.max(1, val);
  }
  const arithmeticMean = sum / n;
  const harmonicMean = n / harmonicSum;
  const combined = (arithmeticMean + harmonicMean) / 2;
  return roundTo(combined, 1);
}

/**
 * Determines basic classification label based on expected points loss and best move status.
 *
 * @param {number} epLoss - Expected points loss (0..1)
 * @param {boolean} isBestMove - Whether the move matches engine's best move
 * @returns {string} Label from LABELS
 */
function basicLabel(epLoss, isBestMove) {
  if (isBestMove) {
    return "BEST";
  }
  const loss = Math.max(0, Number(epLoss) || 0);
  const { excellent, good, inaccuracy, mistake } = REVIEW_CONFIG.thresholds;
  if (loss <= excellent) return "EXCELLENT";
  if (loss <= good) return "GOOD";
  if (loss <= inaccuracy) return "INACCURACY";
  if (loss <= mistake) return "MISTAKE";
  return "BLUNDER";
}

/**
 * Classifies a played move against the engine's best move.
 *
 * @param {Object} ctx
 * @param {"w"|"b"} ctx.color - Player who moved
 * @param {number|null} [ctx.rating] - That player's rating
 * @param {number} ctx.bestCpWhite - Eval (White perspective) after engine best move (position before move)
 * @param {number} ctx.playedCpWhite - Eval (White perspective) after played move
 * @param {string} ctx.playedUci - Played move in UCI format (e.g. "e2e4")
 * @param {string} ctx.bestUci - Engine's best move in UCI format
 * @param {number} ctx.legalMoveCount - Total legal moves available in position
 * @returns {{
 *   label: string,
 *   epBefore: number,
 *   epAfter: number,
 *   epLoss: number,
 *   winBefore: number,
 *   winAfter: number,
 *   accuracy: number
 * }}
 */
function classifyMove(ctx) {
  const isBestMove = Boolean(
    ctx.playedUci &&
    ctx.bestUci &&
    ctx.playedUci.toLowerCase() === ctx.bestUci.toLowerCase()
  );

  const rawEpBefore = expectedPoints(ctx.bestCpWhite, ctx.color, ctx.rating);
  const rawEpAfter = expectedPoints(ctx.playedCpWhite, ctx.color, ctx.rating);
  const epBefore = roundTo(rawEpBefore, 4);
  const epAfter = roundTo(rawEpAfter, 4);

  // If isBestMove is true, epLoss must be reported as 0 even if the two evals differ slightly
  const epLoss = isBestMove ? 0 : roundTo(Math.max(0, epBefore - epAfter), 4);

  const rawWinBefore = winPercent(ctx.bestCpWhite, ctx.color);
  const rawWinAfter = winPercent(ctx.playedCpWhite, ctx.color);
  const winBefore = roundTo(rawWinBefore, 2);
  const winAfter = roundTo(rawWinAfter, 2);

  const accuracy = roundTo(moveAccuracy(winBefore, winAfter), 1);

  let label;
  if (ctx.legalMoveCount === 1) {
    label = "FORCED";
  } else {
    // TODO (Milestone 5): BOOK, BRILLIANT, GREAT, MISS
    label = basicLabel(epLoss, isBestMove);
  }

  return {
    label,
    epBefore,
    epAfter,
    epLoss,
    winBefore,
    winAfter,
    accuracy,
  };
}

module.exports = {
  REVIEW_CONFIG,
  LABELS,
  toPlayerCp,
  expectedPoints,
  winPercent,
  moveAccuracy,
  gameAccuracy,
  basicLabel,
  classifyMove,
};
