/**
 * @file analyse-game.js
 * Move-by-move game analysis using Stockfish and classification logic.
 * Evaluates each game position once sequentially and classifies every move.
 */

const { Chess } = require("chess.js");
const analysisEngineService = require("../analysis-engine.service");
const {
  classifyMove,
  gameAccuracy,
  LABELS,
} = require("./classify");

/**
 * Creates an empty counts map with 0 for all labels in LABELS.
 * @returns {Record<string, number>}
 */
function createEmptyCounts() {
  const counts = {};
  for (const label of LABELS) {
    counts[label] = 0;
  }
  return counts;
}

/**
 * Helper to determine evaluation { cp, mate } for a position.
 * Handles normal positions from engine lines as well as terminal positions.
 *
 * @param {object} evalResult - Result from analysis-engine
 * @param {string} fen - Position FEN
 * @returns {{ cp: number, mate: number|null }}
 */
function getPositionEval(evalResult, fen) {
  if (evalResult && evalResult.lines && evalResult.lines.length > 0) {
    return {
      cp: evalResult.lines[0].cp,
      mate: evalResult.lines[0].mate,
    };
  }

  // Terminal game over / checkmate / stalemate position
  const c = new Chess(fen);
  if (c.isCheckmate()) {
    // The side to move is mated
    const isWhiteMated = c.turn() === "w";
    return {
      cp: isWhiteMated ? -10000 : 10000,
      mate: 0,
    };
  }

  // Draw / Stalemate
  return {
    cp: 0,
    mate: null,
  };
}

/**
 * Analyses a single position with a single retry at depth-2 if timeout occurs.
 *
 * @param {string} fen - FEN string
 * @param {number} depth - Search depth
 * @param {number} multiPv - MultiPV count
 * @returns {Promise<object>}
 */
async function analysePositionWithRetry(fen, depth, multiPv) {
  try {
    return await analysisEngineService.analysePosition(fen, { depth, multiPv });
  } catch (err) {
    if (err && err.message === "ANALYSIS_TIMEOUT") {
      const retryDepth = Math.max(1, depth - 2);
      return await analysisEngineService.analysePosition(fen, { depth: retryDepth, multiPv });
    }
    throw err;
  }
}

/**
 * Analyses an entire chess game move-by-move.
 *
 * @param {object} input - Input specification
 * @param {string[]|null} [input.moves] - List of SAN moves (e.g. ["e4", "e5", "Nf3"])
 * @param {string|null} [input.pgn] - Standard PGN string (used if moves is null or empty)
 * @param {string|null} [input.startFen] - Starting FEN (defaults to standard start position)
 * @param {number|null} [input.whiteRating] - White player rating (default 1200)
 * @param {number|null} [input.blackRating] - Black player rating (default 1200)
 * @param {object} [options] - Options
 * @param {number} [options.depth=14] - Engine search depth
 * @param {number} [options.multiPv=3] - Engine multiPv lines
 * @param {Function|null} [options.onProgress] - Progress callback (percent: number 0..100)
 * @returns {Promise<object>}
 */
async function analyseGame(input = {}, options = {}) {
  const startTime = Date.now();

  const depth = options.depth !== undefined ? options.depth : 14;
  const multiPv = options.multiPv !== undefined ? options.multiPv : 3;
  const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;

  const whiteRating = input && input.whiteRating !== undefined ? input.whiteRating : null;
  const blackRating = input && input.blackRating !== undefined ? input.blackRating : null;

  // 1. Initialize chess instance with startFen if provided
  const chess = input && input.startFen ? new Chess(input.startFen) : new Chess();
  const startFen = chess.fen();

  // Determine move list
  let sanList = [];
  if (input && Array.isArray(input.moves) && input.moves.length > 0) {
    sanList = input.moves;
  } else if (input && typeof input.pgn === "string" && input.pgn.trim().length > 0) {
    try {
      const pgnChess = new Chess();
      pgnChess.loadPgn(input.pgn);
      sanList = pgnChess.history();
    } catch (err) {
      throw new Error(`ILLEGAL_MOVE in PGN: ${err.message}`);
    }
  }

  // Validate and play each move sequentially to build history
  const playedMoves = [];
  for (let i = 0; i < sanList.length; i++) {
    const san = sanList[i];
    let moveObj;
    try {
      moveObj = chess.move(san);
    } catch (err) {
      throw new Error(`ILLEGAL_MOVE at ply ${i + 1}: ${san}`);
    }
    if (!moveObj) {
      throw new Error(`ILLEGAL_MOVE at ply ${i + 1}: ${san}`);
    }
    playedMoves.push(moveObj);
  }

  const totalPlies = playedMoves.length;

  // Zero moves -> return empty result without calling engine
  if (totalPlies === 0) {
    return {
      depth,
      totalPlies: 0,
      accuracyWhite: null,
      accuracyBlack: null,
      counts: {
        w: createEmptyCounts(),
        b: createEmptyCounts(),
      },
      evalGraph: [],
      keyMoments: [],
      moves: [],
      timingMs: Date.now() - startTime,
    };
  }

  // 2. Build list of positions: fen[0] = start, fen[i] = position after ply i. Total = plies + 1
  const positions = [startFen];
  for (let i = 0; i < totalPlies; i++) {
    positions.push(playedMoves[i].after);
  }
  const totalPositions = positions.length;

  // 3. Analyse EACH position ONCE, sequentially
  const evals = [];
  for (let i = 0; i < totalPositions; i++) {
    const fen = positions[i];
    const evalResult = await analysePositionWithRetry(fen, depth, multiPv);
    evals.push(evalResult);

    if (onProgress) {
      try {
        const percent = Math.round(((i + 1) / totalPositions) * 100);
        onProgress(percent);
      } catch {}
    }
  }

  // 4. Helper evalCp(i): White-perspective cp of position i
  function evalCp(idx) {
    const ev = evals[idx];
    if (ev && ev.lines && ev.lines.length > 0) {
      return ev.lines[0].cp;
    }
    const c = new Chess(positions[idx]);
    if (c.isCheckmate()) {
      return c.turn() === "w" ? -10000 : 10000;
    }
    return 0;
  }

  // 5. For each ply i (1..N), classify the move from fen[i-1] to fen[i]
  const analyzedMoves = [];
  let currentFullMove = parseInt(startFen.split(" ")[5] || "1", 10);

  for (let i = 1; i <= totalPlies; i++) {
    const fenBefore = positions[i - 1];
    const fenAfter = positions[i];
    const moveObj = playedMoves[i - 1];

    const posChessBefore = new Chess(fenBefore);
    const color = posChessBefore.turn(); // "w" or "b"
    const rating = color === "w" ? whiteRating : blackRating;

    const moveNumber = currentFullMove;
    if (color === "b") {
      currentFullMove++;
    }

    const legalMoveCount = posChessBefore.moves().length;
    const playedUci = (
      moveObj.from +
      moveObj.to +
      (moveObj.promotion ? moveObj.promotion.toLowerCase() : "")
    ).toLowerCase();

    const bestLine = evals[i - 1]?.lines?.[0] || null;
    const bestUci = bestLine ? bestLine.uci.toLowerCase() : playedUci;

    const bestCpWhite = evalCp(i - 1);
    let playedCpWhite = evalCp(i);

    // If played move matches best move, sync playedCpWhite to bestCpWhite to remove engine noise
    if (bestLine && playedUci === bestUci) {
      playedCpWhite = bestCpWhite;
    }

    const classification = classifyMove({
      color,
      rating,
      bestCpWhite,
      playedCpWhite,
      playedUci,
      bestUci,
      legalMoveCount,
    });

    const alternatives = (evals[i - 1]?.lines || []).slice(1).map((l) => ({
      san: l.san,
      uci: l.uci,
      cp: l.cp,
      mate: l.mate,
    }));

    const bestMove = {
      san: bestLine ? bestLine.san : moveObj.san,
      uci: bestLine ? bestLine.uci : playedUci,
      pv: bestLine?.pv || [playedUci],
    };

    analyzedMoves.push({
      ply: i,
      moveNumber,
      color,
      san: moveObj.san,
      uci: playedUci,
      fenBefore,
      fenAfter,
      evalBefore: getPositionEval(evals[i - 1], fenBefore),
      evalAfter: getPositionEval(evals[i], fenAfter),
      bestMove,
      alternatives,
      label: classification.label,
      epBefore: classification.epBefore,
      epAfter: classification.epAfter,
      epLoss: classification.epLoss,
      winBefore: classification.winBefore,
      winAfter: classification.winAfter,
      accuracy: classification.accuracy,
    });
  }

  // 6. Per player accuracies and label counts
  const whiteAccuracies = [];
  const blackAccuracies = [];
  const counts = {
    w: createEmptyCounts(),
    b: createEmptyCounts(),
  };

  for (const m of analyzedMoves) {
    if (m.color === "w") {
      whiteAccuracies.push(m.accuracy);
      counts.w[m.label] = (counts.w[m.label] || 0) + 1;
    } else {
      blackAccuracies.push(m.accuracy);
      counts.b[m.label] = (counts.b[m.label] || 0) + 1;
    }
  }

  const accuracyWhite = gameAccuracy(whiteAccuracies);
  const accuracyBlack = gameAccuracy(blackAccuracies);

  // 7. evalGraph: array of length N+1 clamped to ±1000
  const evalGraph = [];
  for (let i = 0; i <= totalPlies; i++) {
    const cp = evalCp(i);
    const clamped = Math.max(-1000, Math.min(1000, Math.round(cp)));
    evalGraph.push(clamped);
  }

  // 8. keyMoments: plies with BLUNDER, MISTAKE or MISS sorted by epLoss desc (max 6)
  const keyMomentLabels = new Set(["BLUNDER", "MISTAKE", "MISS"]);
  const keyMoments = analyzedMoves
    .filter((m) => keyMomentLabels.has(m.label))
    .map((m) => ({
      ply: m.ply,
      color: m.color,
      san: m.san,
      label: m.label,
      epLoss: m.epLoss,
    }))
    .sort((a, b) => b.epLoss - a.epLoss)
    .slice(0, 6);

  const timingMs = Date.now() - startTime;

  return {
    depth,
    totalPlies,
    accuracyWhite,
    accuracyBlack,
    counts,
    evalGraph,
    keyMoments,
    moves: analyzedMoves,
    timingMs,
  };
}

/**
 * Convenience helper to analyse a game directly from a PGN string.
 * @param {string} pgn - Standard PGN text
 * @param {object} [options] - Analysis options
 * @returns {Promise<object>}
 */
async function analyseGameFromPgn(pgn, options = {}) {
  return analyseGame({ pgn }, options);
}

analyseGame.analyseGame = analyseGame;
analyseGame.analyseGameFromPgn = analyseGameFromPgn;

module.exports = analyseGame;
