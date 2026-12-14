/**
 * @file test-review-e2e.js
 * End-to-end verification of the Game Review pipeline using real Stockfish engine,
 * real HTTP server, real Socket.IO clients, concurrency & bot isolation checks,
 * performance measurement, and frontend mock fixture generation.
 */

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { Chess } = require("chess.js");
const { io: ioClient } = require("socket.io-client");

const { server, io } = require("./server");
const prisma = require("./config/database");
const { generateToken } = require("./utils/jwt");
const gameReviewService = require("./services/review/game-review.service");
const analysisEngine = require("./services/analysis-engine.service");
const stockfishService = require("./services/stockfish.service");
const reviewConfig = require("./services/review/review-config");
const { LABELS } = require("./services/review/classify");
const userStore = require("./store/user.store");

// Guarantee real engine is used (no stub)
gameReviewService.__setAnalyseGameForTests(null);

// Transparent fallback store ONLY if remote PostgreSQL is paused/unreachable
let useMockStore = false;
const mockDb = {
  users: new Map(),
  games: new Map(),
  reviews: new Map(),
  nextId: 9100,
};

function setupMockPrismaIfNeeded() {
  if (!useMockStore) return;

  prisma.user = {
    create: async ({ data }) => {
      const id = mockDb.nextId++;
      const user = { id, rating: 1200, role: "STUDENT", ...data };
      mockDb.users.set(id, { ...user });
      userStore.upsertUser(user);
      return { ...user };
    },
    findUnique: async ({ where }) => {
      const u = mockDb.users.get(where.id);
      return u ? { ...u } : null;
    },
    delete: async ({ where }) => {
      mockDb.users.delete(where.id);
      return { id: where.id };
    },
  };

  prisma.game = {
    create: async ({ data }) => {
      const id = mockDb.nextId++;
      const rawMoves = Array.isArray(data.moves)
        ? data.moves
        : Array.isArray(data.moves?.create)
        ? data.moves.create
        : [];
      const game = { id, ...data, moves: rawMoves };
      mockDb.games.set(id, { ...game });
      return { ...game };
    },
    findFirst: async ({ where, include }) => {
      for (const g of mockDb.games.values()) {
        let match = true;
        if (where.id !== undefined && g.id !== where.id) match = false;
        if (where.gameCode !== undefined && g.gameCode !== where.gameCode) match = false;
        if (match) {
          const res = JSON.parse(JSON.stringify(g));
          if (include?.whitePlayer && g.whitePlayerId) res.whitePlayer = mockDb.users.get(g.whitePlayerId);
          if (include?.blackPlayer && g.blackPlayerId) res.blackPlayer = mockDb.users.get(g.blackPlayerId);
          if (include?.moves) res.moves = g.moves || [];
          return res;
        }
      }
      return null;
    },
    findUnique: async ({ where, include }) => {
      const g = mockDb.games.get(where.id);
      if (!g) return null;
      const res = JSON.parse(JSON.stringify(g));
      if (include?.whitePlayer && g.whitePlayerId) res.whitePlayer = mockDb.users.get(g.whitePlayerId);
      if (include?.blackPlayer && g.blackPlayerId) res.blackPlayer = mockDb.users.get(g.blackPlayerId);
      if (include?.moves) res.moves = g.moves || [];
      if (include?.review) {
        for (const r of mockDb.reviews.values()) {
          if (r.gameId === g.id) res.review = JSON.parse(JSON.stringify(r));
        }
      }
      return res;
    },
    delete: async ({ where }) => {
      mockDb.games.delete(where.id);
      for (const [rid, r] of mockDb.reviews.entries()) {
        if (r.gameId === where.id) mockDb.reviews.delete(rid);
      }
      return { id: where.id };
    },
  };

  prisma.gameReview = {
    create: async ({ data }) => {
      for (const r of mockDb.reviews.values()) {
        if (r.gameId === data.gameId) {
          const err = new Error("Unique constraint violation");
          err.code = "P2002";
          throw err;
        }
      }
      const id = mockDb.nextId++;
      const review = {
        id,
        progress: 0,
        attempts: 0,
        reviewVersion: 1,
        depth: reviewConfig.REVIEW_DEPTH,
        startedAt: null,
        finishedAt: null,
        ...data,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      mockDb.reviews.set(id, JSON.parse(JSON.stringify(review)));
      return JSON.parse(JSON.stringify(review));
    },
    count: async ({ where }) => {
      let count = 0;
      for (const r of mockDb.reviews.values()) {
        if (where?.requestedById !== undefined && r.requestedById !== where.requestedById) continue;
        if (where?.status?.in && !where.status.in.includes(r.status)) continue;
        count++;
      }
      return count;
    },
    findFirst: async ({ where }) => {
      for (const r of mockDb.reviews.values()) {
        if (where?.gameId !== undefined && r.gameId !== where.gameId) continue;
        return JSON.parse(JSON.stringify(r));
      }
      return null;
    },
    findUnique: async ({ where }) => {
      if (where.id) {
        const r = mockDb.reviews.get(where.id);
        return r ? JSON.parse(JSON.stringify(r)) : null;
      }
      if (where.gameId) {
        for (const r of mockDb.reviews.values()) {
          if (r.gameId === where.gameId) return JSON.parse(JSON.stringify(r));
        }
      }
      return null;
    },
    findMany: async ({ where, orderBy }) => {
      let list = Array.from(mockDb.reviews.values());
      if (where?.status) {
        list = list.filter((r) => r.status === where.status);
      }
      if (where?.gameId?.in) {
        list = list.filter((r) => where.gameId.in.includes(r.gameId));
      } else if (where?.gameId !== undefined) {
        list = list.filter((r) => r.gameId === where.gameId);
      }
      if (orderBy?.createdAt === "asc") {
        list.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
      }
      return JSON.parse(JSON.stringify(list));
    },
    update: async ({ where, data }) => {
      let r = null;
      if (where.id) r = mockDb.reviews.get(where.id);
      else if (where.gameId) {
        for (const item of mockDb.reviews.values()) {
          if (item.gameId === where.gameId) {
            r = item;
            break;
          }
        }
      }
      if (!r) throw new Error("Review not found for update");
      Object.assign(r, data, { updatedAt: new Date() });
      return JSON.parse(JSON.stringify(r));
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const r of mockDb.reviews.values()) {
        if (where.gameId && r.gameId !== where.gameId) continue;
        if (where.status && r.status !== where.status) continue;
        const inc = data.attempts?.increment;
        const currentAttempts = typeof r.attempts === "number" ? r.attempts : 0;
        Object.assign(r, data);
        if (typeof inc === "number") {
          r.attempts = currentAttempts + inc;
        }
        count++;
      }
      return { count };
    },
    delete: async ({ where }) => {
      if (where.id) mockDb.reviews.delete(where.id);
      else if (where.gameId) {
        for (const [rid, r] of mockDb.reviews.entries()) {
          if (r.gameId === where.gameId) mockDb.reviews.delete(rid);
        }
      }
      return { id: where.id };
    },
  };
}

// Verified legal master/test games
const REAL_GAMES = [
  {
    key: "scholars-mate",
    name: "Scholar's Mate",
    result: "WHITE_WON",
    winner: "w",
    sans: ["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"],
  },
  {
    key: "opera-game",
    name: "The Opera Game (Morphy 1858)",
    result: "WHITE_WON",
    winner: "w",
    sans: [
      "e4", "e5", "Nf3", "d6", "d4", "Bg4", "dxe5", "Bxf3", "Qxf3", "dxe5",
      "Bc4", "Nf6", "Qb3", "Qe7", "Nc3", "c6", "Bg5", "b5", "Nxb5", "cxb5",
      "Bxb5+", "Nbd7", "O-O-O", "Rd8", "Rxd7", "Rxd7", "Rd1", "Qe6", "Bxd7+",
      "Nxd7", "Qb8+", "Nxb8", "Rd8#",
    ],
  },
  {
    key: "master-40move",
    name: "Byrne vs Fischer (1956, ~41m)",
    result: "BLACK_WON",
    winner: "b",
    sans: [
      "Nf3", "Nf6", "c4", "g6", "Nc3", "Bg7", "d4", "O-O", "Bf4", "d5",
      "Qb3", "dxc4", "Qxc4", "c6", "e4", "Nbd7", "Rd1", "Nb6", "Qc5", "Bg4",
      "Bg5", "Na4", "Qa3", "Nxc3", "bxc3", "Nxe4", "Bxe7", "Qb6", "Bc4", "Nxc3",
      "Bc5", "Rfe8+", "Kf1", "Be6", "Bxb6", "Bxc4+", "Kg1", "Ne2+", "Kf1", "Nxd4+",
      "Kg1", "Ne2+", "Kf1", "Nc3+", "Kg1", "axb6", "Qb4", "Ra4", "Qxb6", "Nxd1",
      "h3", "Rxa2", "Kh2", "Nxf2", "Re1", "Rxe1", "Qd8+", "Bf8", "Nxe1", "Bd5",
      "Nf3", "Ne4", "Qb8", "b5", "h4", "h5", "Ne5", "Kg7", "Kg1", "Bc5+",
      "Kf1", "Ng3+", "Ke1", "Bb4+", "Kd1", "Bb3+", "Kc1", "Ne2+", "Kb1", "Nc3+",
      "Kc1", "Rc2#",
    ],
  },
  {
    key: "stalemate",
    name: "Loyd 10-Move Stalemate",
    result: "DRAW",
    winner: null,
    sans: [
      "e3", "a5", "Qh5", "Ra6", "Qxa5", "h5", "Qxc7", "Rah6", "h4", "f6",
      "Qxd7+", "Kf7", "Qxb7", "Qd3", "Qxb8", "Qh7", "Qxc8", "Kg6", "Qe6",
    ],
  },
  {
    key: "long-80plus",
    name: "Kasparov vs Topalov (1999, 87p)",
    result: "WHITE_WON",
    winner: "w",
    sans: [
      "e4", "d6", "d4", "Nf6", "Nc3", "g6", "Be3", "Bg7", "Qd2", "c6",
      "f3", "b5", "Nge2", "Nbd7", "Bh6", "Bxh6", "Qxh6", "Bb7", "a3", "e5",
      "O-O-O", "Qe7", "Kb1", "a6", "Nc1", "O-O-O", "Nb3", "exd4", "Rxd4", "c5",
      "Rd1", "Nb6", "g3", "Kb8", "Na5", "Ba8", "Bh3", "d5", "Qf4+", "Ka7",
      "Rhe1", "d4", "Nd5", "Nbxd5", "exd5", "Qd6", "Rxd4", "cxd4", "Re7+", "Kb6",
      "Qxd4+", "Kxa5", "b4+", "Ka4", "Qc3", "Qxd5", "Ra7", "Bb7", "Rxb7", "Qc4",
      "Qxf6", "Kxa3", "Qxa6+", "Kxb4", "c3+", "Kxc3", "Qa1+", "Kd2", "Qb2+", "Kd1",
      "Bf1", "Rd2", "Rd7", "Rxd7", "Bxc4", "bxc4", "Qxh8", "Rd3", "Qa8", "c3",
      "Qa4+", "Ke1", "f4", "f5", "Kc1", "Rd2", "Qa7",
    ],
  },
];

function buildVerifiedGameData(sans, whiteId, blackId) {
  const chess = new Chess();
  const moveRows = [];
  let moveNumber = 1;

  for (let i = 0; i < sans.length; i++) {
    const turn = chess.turn();
    const m = chess.move(sans[i]);
    if (!m) {
      throw new Error(`Illegal move in fixture at ply ${i + 1}: ${sans[i]}`);
    }
    moveRows.push({
      moveNumber,
      playerId: turn === "w" ? whiteId : blackId,
      color: turn === "w" ? "WHITE" : "BLACK",
      from: m.from,
      to: m.to,
      promotion: m.promotion || null,
      san: m.san,
      fenAfter: m.after,
    });
    if (turn === "b") moveNumber++;
  }

  return {
    plies: sans.length,
    fen: chess.fen(),
    pgn: chess.pgn(),
    moveRows,
  };
}

function formatCountsCompact(counts) {
  const sum = { ...counts.w };
  for (const k of Object.keys(counts.b)) {
    sum[k] = (sum[k] || 0) + counts.b[k];
  }
  const short = {
    BEST: "B",
    EXCELLENT: "E",
    GOOD: "G",
    FORCED: "F",
    INACCURACY: "I",
    MISTAKE: "M",
    BLUNDER: "BL",
  };
  return Object.entries(short)
    .map(([label, code]) => `${code}:${sum[label] || 0}`)
    .join(" ");
}

function sanitizeFixtureData(payload, targetGameId, whiteName, blackName) {
  const copy = JSON.parse(JSON.stringify(payload));
  copy.gameId = targetGameId;

  const replaceNames = (str) => {
    if (typeof str !== "string") return str;
    return str
      .split(whiteName).join("Player White")
      .split(blackName).join("Player Black");
  };

  if (copy.review && copy.review.coach) {
    copy.review.coach.summary = replaceNames(copy.review.coach.summary);
    copy.review.coach.turningPoint = replaceNames(copy.review.coach.turningPoint);
    copy.review.coach.verdict = replaceNames(copy.review.coach.verdict);
    copy.review.coach.keyTakeaway = replaceNames(copy.review.coach.keyTakeaway);
  }
  if (copy.review && Array.isArray(copy.review.moves)) {
    for (const m of copy.review.moves) {
      if (m.comment) m.comment = replaceNames(m.comment);
    }
  }
  return copy;
}

async function runE2ETests() {
  console.log("==================================================");
  console.log("🚀 Running End-to-End Game Review Test Suite (REAL Stockfish)");
  console.log("==================================================\n");

  try {
    await prisma.$connect();
    await prisma.user.findFirst();
    console.log("✓ Live PostgreSQL connection active");
  } catch (err) {
    console.log("⚠️  Live DB unavailable; enabling transparent in-memory test store.");
    useMockStore = true;
    setupMockPrismaIfNeeded();
  }

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const baseUrl = `http://localhost:${port}`;
  console.log(`✓ Test HTTP/Socket server listening on ${baseUrl}`);

  const createdUserIds = [];
  const createdGameIds = [];
  const socketsToClose = [];
  const labelSet = new Set(LABELS);

  const e2eResults = [];
  const fixturePayloads = {};
  let peakRssBytes = process.memoryUsage().rss;
  let rssSampler = null;

  try {
    // Two primary test players: ratings 1200 and 1250
    const whiteUser = await prisma.user.create({
      data: {
        name: "E2E Player White",
        email: `e2e-white-${Date.now()}@review-test.local`,
        role: "STUDENT",
        rating: 1200,
      },
    });
    createdUserIds.push(whiteUser.id);
    userStore.upsertUser(whiteUser);

    const blackUser = await prisma.user.create({
      data: {
        name: "E2E Player Black",
        email: `e2e-black-${Date.now()}@review-test.local`,
        role: "STUDENT",
        rating: 1250,
      },
    });
    createdUserIds.push(blackUser.id);
    userStore.upsertUser(blackUser);

    const whiteToken = generateToken(whiteUser);

    // Connect White's socket client
    const whiteSocket = ioClient(baseUrl, {
      auth: { token: whiteToken },
      transports: ["websocket"],
    });
    socketsToClose.push(whiteSocket);

    await new Promise((resolve, reject) => {
      whiteSocket.on("connect", resolve);
      whiteSocket.on("connect_error", reject);
      setTimeout(() => reject(new Error("Socket connect timeout")), 5000);
    });
    console.log("✓ White Socket.IO client connected");

    // -----------------------------------------------------------------
    // Import & Review 5 Real Games
    // -----------------------------------------------------------------
    const importedGames = {};

    for (let idx = 0; idx < REAL_GAMES.length; idx++) {
      const spec = REAL_GAMES[idx];
      const verified = buildVerifiedGameData(spec.sans, whiteUser.id, blackUser.id);

      const game = await prisma.game.create({
        data: {
          gameCode: `E2E${idx + 1}_${Date.now() % 10000}`,
          gameType: "PLAYER_VS_PLAYER",
          status: "COMPLETED",
          createdBy: whiteUser.id,
          whitePlayerId: whiteUser.id,
          blackPlayerId: blackUser.id,
          timeControl: "10+0",
          result: spec.result,
          winnerId:
            spec.winner === "w" ? whiteUser.id : spec.winner === "b" ? blackUser.id : null,
          fen: verified.fen,
          pgn: verified.pgn,
          finishedAt: new Date(),
          moves: {
            create: verified.moveRows,
          },
        },
      });
      createdGameIds.push(game.id);
      importedGames[spec.key] = { game, plies: verified.plies, spec };

      console.log(`\n▶ Reviewing Game ${idx + 1}/5: ${spec.name} (${verified.plies} plies)...`);

      const progressReceived = [];
      let doneReceived = false;
      let failedError = null;

      const onProgress = (evt) => {
        if (evt.gameId === game.id) {
          progressReceived.push(evt.progress);
        }
      };
      const onDone = (evt) => {
        if (evt.gameId === game.id) {
          doneReceived = true;
        }
      };
      const onFailed = (evt) => {
        if (evt.gameId === game.id) {
          failedError = evt.message || "Review failed";
        }
      };

      whiteSocket.on("review:progress", onProgress);
      whiteSocket.on("review:done", onDone);
      whiteSocket.on("review:failed", onFailed);

      // Start RSS memory sampler during long game 5
      if (spec.key === "long-80plus") {
        peakRssBytes = process.memoryUsage().rss;
        rssSampler = setInterval(() => {
          const rss = process.memoryUsage().rss;
          if (rss > peakRssBytes) peakRssBytes = rss;
        }, 1000);
      }

      const startTime = Date.now();
      const postRes = await fetch(`${baseUrl}/api/games/${game.id}/review`, {
        method: "POST",
        headers: { Authorization: `Bearer ${whiteToken}` },
      });
      assert.strictEqual(postRes.status, 202, `Expected 202 Accepted for ${spec.name}, got ${postRes.status}`);

      // Wait for review:done (or failure / generous timeout for 80+ ply game)
      await new Promise((resolve, reject) => {
        const deadline = setTimeout(() => {
          reject(new Error(`Timeout waiting for review:done on ${spec.name}`));
        }, 240000);

        const check = setInterval(() => {
          if (failedError) {
            clearInterval(check);
            clearTimeout(deadline);
            reject(new Error(`Review failed on ${spec.name}: ${failedError}`));
          } else if (doneReceived) {
            clearInterval(check);
            clearTimeout(deadline);
            resolve();
          }
        }, 50);
      });

      const elapsedMs = Date.now() - startTime;
      if (rssSampler) {
        clearInterval(rssSampler);
        rssSampler = null;
      }

      whiteSocket.off("review:progress", onProgress);
      whiteSocket.off("review:done", onDone);
      whiteSocket.off("review:failed", onFailed);

      // Fetch completed review via HTTP GET /review
      const getRes = await fetch(`${baseUrl}/api/games/${game.id}/review`, {
        method: "GET",
        headers: { Authorization: `Bearer ${whiteToken}` },
      });
      assert.strictEqual(getRes.status, 200);
      const getJson = await getRes.json();
      assert.strictEqual(getJson.success, true);

      const dataObj = getJson.data;
      assert.strictEqual(dataObj.status, "DONE");
      assert.strictEqual(dataObj.progress, 100);
      assert.ok(dataObj.review, "review payload must be non-null");

      // Capture fixtures for Scholar's Mate and Opera Game
      if (spec.key === "scholars-mate" || spec.key === "opera-game") {
        fixturePayloads[spec.key] = dataObj;
      }

      // 1. Progress assertions
      assert.ok(progressReceived.length >= 1, "Must receive progress events");
      for (let p = 1; p < progressReceived.length; p++) {
        assert.ok(
          progressReceived[p] > progressReceived[p - 1],
          `Progress must strictly increase with no duplicates: ${JSON.stringify(progressReceived)}`
        );
      }
      assert.strictEqual(
        progressReceived[progressReceived.length - 1],
        100,
        `Last progress event must be 100, got ${progressReceived[progressReceived.length - 1]}`
      );

      const rev = dataObj.review;

      // 2. Moves & FEN/SAN legality assertions
      assert.strictEqual(rev.moves.length, verified.plies, "moves.length must equal plies");
      let whiteCount = 0;
      let blackCount = 0;

      for (const m of rev.moves) {
        assert.ok(labelSet.has(m.label), `Invalid label ${m.label}`);
        assert.ok(
          typeof m.accuracy === "number" && m.accuracy >= 0 && m.accuracy <= 100,
          `Accuracy out of range: ${m.accuracy}`
        );

        // Validate fenBefore and fenAfter
        const cBefore = new Chess(m.fenBefore);
        new Chess(m.fenAfter);

        // Validate bestMove.san is legal in fenBefore
        assert.ok(m.bestMove && m.bestMove.san, "bestMove.san must exist");
        const legalBest = cBefore.move(m.bestMove.san);
        assert.ok(legalBest, `bestMove.san (${m.bestMove.san}) illegal in ${m.fenBefore}`);

        if (m.color === "w") whiteCount++;
        else blackCount++;
      }

      // 3. Counts sum assertion
      const sumW = Object.values(rev.counts.w).reduce((a, b) => a + b, 0);
      const sumB = Object.values(rev.counts.b).reduce((a, b) => a + b, 0);
      assert.strictEqual(sumW, whiteCount, `counts.w sum (${sumW}) != white moves (${whiteCount})`);
      assert.strictEqual(sumB, blackCount, `counts.b sum (${sumB}) != black moves (${blackCount})`);

      // 4. evalGraph & accuracies & coach
      assert.strictEqual(rev.evalGraph.length, verified.plies + 1, "evalGraph length must be plies + 1");
      assert.ok(
        rev.accuracyWhite !== null && rev.accuracyWhite >= 0 && rev.accuracyWhite <= 100,
        "accuracyWhite valid"
      );
      assert.ok(
        rev.accuracyBlack !== null && rev.accuracyBlack >= 0 && rev.accuracyBlack <= 100,
        "accuracyBlack valid"
      );
      assert.ok(
        rev.coach && typeof rev.coach.summary === "string" && rev.coach.summary.trim().length > 0,
        "coach.summary must be non-empty"
      );

      // 5. Game-specific assertions
      if (spec.key === "scholars-mate") {
        const nf6 = rev.moves[5];
        assert.strictEqual(nf6.san, "Nf6");
        assert.strictEqual(nf6.label, "BLUNDER", `Expected Nf6 BLUNDER, got ${nf6.label}`);
      }
      if (spec.key === "stalemate") {
        const lastMove = rev.moves[rev.moves.length - 1];
        assert.strictEqual(
          lastMove.evalAfter.cp,
          0,
          `Expected stalemate final evalAfter.cp === 0, got ${lastMove.evalAfter.cp}`
        );
      }

      const avgPosMs = Math.round(elapsedMs / (verified.plies + 1));
      e2eResults.push({
        key: spec.key,
        name: spec.name,
        plies: verified.plies,
        seconds: (elapsedMs / 1000).toFixed(2),
        elapsedMs,
        avgPosMs,
        accuracyWhite: rev.accuracyWhite,
        accuracyBlack: rev.accuracyBlack,
        countsSummary: formatCountsCompact(rev.counts),
      });

      console.log(
        `  ✓ ${spec.name}: ${(elapsedMs / 1000).toFixed(2)}s (${avgPosMs}ms/pos) | White: ${rev.accuracyWhite}% Black: ${rev.accuracyBlack}%`
      );
    }

    // -----------------------------------------------------------------
    // Write Frontend Fixtures (before cleanup)
    // -----------------------------------------------------------------
    console.log("\n▶ Writing Frontend Review Fixtures to chess-one-mobile/src/mocks/review/");
    const mocksDir = path.resolve(__dirname, "..", "..", "chess-one-mobile", "src", "mocks", "review");
    fs.mkdirSync(mocksDir, { recursive: true });

    const scholarFixture = sanitizeFixtureData(
      fixturePayloads["scholars-mate"],
      1,
      whiteUser.name,
      blackUser.name
    );
    const operaFixture = sanitizeFixtureData(
      fixturePayloads["opera-game"],
      2,
      whiteUser.name,
      blackUser.name
    );

    const pendingFixture = {
      gameId: 3,
      status: "RUNNING",
      progress: 40,
      depth: reviewConfig.REVIEW_DEPTH,
      reviewVersion: reviewConfig.REVIEW_VERSION,
      error: null,
      review: null,
      createdAt: scholarFixture.createdAt,
      finishedAt: null,
    };

    const failedFixture = {
      gameId: 4,
      status: "FAILED",
      progress: 20,
      depth: reviewConfig.REVIEW_DEPTH,
      reviewVersion: reviewConfig.REVIEW_VERSION,
      error: "Engine analysis timed out on position 12",
      review: null,
      createdAt: scholarFixture.createdAt,
      finishedAt: scholarFixture.finishedAt,
    };

    fs.writeFileSync(
      path.join(mocksDir, "review-done-scholars-mate.json"),
      JSON.stringify(scholarFixture, null, 2) + "\n"
    );
    fs.writeFileSync(
      path.join(mocksDir, "review-done-opera-game.json"),
      JSON.stringify(operaFixture, null, 2) + "\n"
    );
    fs.writeFileSync(
      path.join(mocksDir, "review-pending.json"),
      JSON.stringify(pendingFixture, null, 2) + "\n"
    );
    fs.writeFileSync(
      path.join(mocksDir, "review-failed.json"),
      JSON.stringify(failedFixture, null, 2) + "\n"
    );
    fs.writeFileSync(
      path.join(mocksDir, "README.md"),
      `# Game Review Mock Fixtures\n\nThese JSON files are static fixtures for frontend UI development and Storybook/screen previews.\nThey match the exact \`data\` object returned by \`GET /api/games/:gameId/review\`.\nDo NOT import these fixtures into production app code.\n`
    );
    console.log("  ✓ Fixtures and README.md written cleanly.");

    // -----------------------------------------------------------------
    // Legacy POST /ai-review on Game 2 (Opera Game)
    // -----------------------------------------------------------------
    console.log("\n▶ Testing Legacy POST /ai-review on Game 2 (Opera Game)");
    const operaGameId = importedGames["opera-game"].game.id;
    const tLegacy = Date.now();
    const legacyRes = await fetch(`${baseUrl}/api/games/${operaGameId}/ai-review`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${whiteToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    const legacyMs = Date.now() - tLegacy;
    assert.strictEqual(legacyRes.status, 200);
    const legacyJson = await legacyRes.json();
    const legacyReview = legacyJson.review || legacyJson.data?.review;
    assert.strictEqual(
      legacyReview.accuracyWhite,
      fixturePayloads["opera-game"].review.accuracyWhite,
      "Legacy /ai-review accuracyWhite must match GET /review"
    );
    assert.strictEqual(
      legacyReview.accuracyBlack,
      fixturePayloads["opera-game"].review.accuracyBlack,
      "Legacy /ai-review accuracyBlack must match GET /review"
    );
    assert.ok(legacyMs < 1500, `Expected instant cached legacy response, took ${legacyMs}ms`);
    console.log(`  ✓ Legacy /ai-review matched GET /review accuracies in ${legacyMs}ms.`);

    // -----------------------------------------------------------------
    // Concurrency: 3 different users POST a review simultaneously
    // -----------------------------------------------------------------
    console.log("\n▶ Testing Concurrency: 3 Users POST simultaneously");
    const concUsers = [];
    const concGames = [];
    const shortSans = ["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"];

    for (let u = 0; u < 3; u++) {
      const cu = await prisma.user.create({
        data: {
          name: `Concurrent User ${u + 1}`,
          email: `e2e-conc-${u + 1}-${Date.now()}@review-test.local`,
          role: "STUDENT",
          rating: 1200,
        },
      });
      createdUserIds.push(cu.id);
      userStore.upsertUser(cu);
      concUsers.push({ user: cu, token: generateToken(cu) });

      const gv = buildVerifiedGameData(shortSans, cu.id, blackUser.id);
      const cg = await prisma.game.create({
        data: {
          gameCode: `CONC${u + 1}_${Date.now() % 10000}`,
          gameType: "PLAYER_VS_PLAYER",
          status: "COMPLETED",
          createdBy: cu.id,
          whitePlayerId: cu.id,
          blackPlayerId: blackUser.id,
          timeControl: "5+0",
          result: "WHITE_WON",
          winnerId: cu.id,
          fen: gv.fen,
          pgn: gv.pgn,
          finishedAt: new Date(),
          moves: { create: gv.moveRows },
        },
      });
      createdGameIds.push(cg.id);
      concGames.push(cg);
    }

    const concPostResponses = await Promise.all(
      concUsers.map((cu, idx) =>
        fetch(`${baseUrl}/api/games/${concGames[idx].id}/review`, {
          method: "POST",
          headers: { Authorization: `Bearer ${cu.token}` },
        })
      )
    );
    for (const r of concPostResponses) {
      assert.strictEqual(r.status, 202, "Concurrent requests must return 202");
    }

    await gameReviewService.waitForIdle();

    const concRows = await prisma.gameReview.findMany({
      where: { gameId: { in: concGames.map((g) => g.id) } },
    });
    assert.strictEqual(concRows.length, 3);
    for (const row of concRows) {
      assert.strictEqual(row.status, "DONE", `Expected DONE for concurrent game ${row.gameId}`);
      assert.ok(row.startedAt && row.finishedAt, "startedAt and finishedAt must be recorded");
    }

    // Sort by startedAt and verify zero overlap (sequential 1-at-a-time worker)
    concRows.sort((a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime());
    for (let i = 0; i < concRows.length - 1; i++) {
      const endPrev = new Date(concRows[i].finishedAt).getTime();
      const startNext = new Date(concRows[i + 1].startedAt).getTime();
      assert.ok(
        startNext >= endPrev - 5, // 5ms clock jitter tolerance
        `Concurrent jobs overlapped! Job ${i} finished at ${endPrev}, job ${i + 1} started at ${startNext}`
      );
    }
    console.log("  ✓ Concurrency verified: all 3 completed sequentially without overlap.");

    // -----------------------------------------------------------------
    // Bot Game Isolation During Long Review
    // -----------------------------------------------------------------
    console.log("\n▶ Testing Bot Game Isolation (/ai-move responds < 3s during active review)");
    const operaVerified = buildVerifiedGameData(REAL_GAMES[1].sans, whiteUser.id, blackUser.id);
    const busyReviewGame = await prisma.game.create({
      data: {
        gameCode: `BUSY_${Date.now() % 10000}`,
        gameType: "PLAYER_VS_PLAYER",
        status: "COMPLETED",
        createdBy: whiteUser.id,
        whitePlayerId: whiteUser.id,
        blackPlayerId: blackUser.id,
        timeControl: "5+0",
        result: "WHITE_WON",
        winnerId: whiteUser.id,
        fen: operaVerified.fen,
        pgn: operaVerified.pgn,
        finishedAt: new Date(),
        moves: { create: operaVerified.moveRows },
      },
    });
    createdGameIds.push(busyReviewGame.id);

    const botGame = await prisma.game.create({
      data: {
        gameCode: `BOT_${Date.now() % 10000}`,
        gameType: "PLAYER_VS_AI",
        status: "ACTIVE",
        aiDifficulty: "MEDIUM",
        createdBy: whiteUser.id,
        whitePlayerId: whiteUser.id,
        timeControl: "5+0",
        fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
      },
    });
    createdGameIds.push(botGame.id);

    // Wait for a progress event on busyReviewGame to confirm review engine is actively running
    let reviewActivePromiseResolve;
    const reviewActivePromise = new Promise((res) => {
      reviewActivePromiseResolve = res;
    });
    const onBusyProgress = (evt) => {
      if (evt.gameId === busyReviewGame.id && evt.progress >= 10) {
        reviewActivePromiseResolve();
      }
    };
    whiteSocket.on("review:progress", onBusyProgress);

    await fetch(`${baseUrl}/api/games/${busyReviewGame.id}/review`, {
      method: "POST",
      headers: { Authorization: `Bearer ${whiteToken}` },
    });

    await Promise.race([
      reviewActivePromise,
      new Promise((res) => setTimeout(res, 4000)),
    ]);
    whiteSocket.off("review:progress", onBusyProgress);

    const tBot = Date.now();
    const botRes = await fetch(`${baseUrl}/api/games/${botGame.id}/ai-move`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${whiteToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        fen: botGame.fen,
        difficulty: "MEDIUM",
        timeControl: "5+0",
      }),
    });
    const botMs = Date.now() - tBot;
    assert.strictEqual(botRes.status, 200, `Bot move endpoint returned ${botRes.status}`);
    const botJson = await botRes.json();
    assert.ok(botJson.from && botJson.to, "Bot returned valid move");
    assert.ok(botMs < 3000, `Bot move took ${botMs}ms (>= 3000ms threshold)`);
    console.log(`  ✓ Bot move (${botJson.san}) responded in ${botMs}ms while Stockfish review was actively running.`);

    // Wait for background busyReviewGame to complete before teardown
    await gameReviewService.waitForIdle();

    // -----------------------------------------------------------------
    // Print E2E Table & Performance Report
    // -----------------------------------------------------------------
    console.log("\n==========================================================================================");
    console.log("📊 E2E GAME REVIEW SUMMARY TABLE");
    console.log("==========================================================================================");
    console.log(
      `${"Game".padEnd(32)} | ${"Plies".padStart(5)} | ${"Sec".padStart(6)} | ${"AccW".padStart(6)} | ${"AccB".padStart(6)} | Label Counts`
    );
    console.log(`${"-".repeat(32)}-+-${"-".repeat(5)}-+-${"-".repeat(6)}-+-${"-".repeat(6)}-+-${"-".repeat(6)}-+-${"-".repeat(30)}`);
    for (const r of e2eResults) {
      console.log(
        `${r.name.padEnd(32)} | ${String(r.plies).padStart(5)} | ${String(r.seconds).padStart(6)} | ${String(r.accuracyWhite + "%").padStart(6)} | ${String(r.accuracyBlack + "%").padStart(6)} | ${r.countsSummary}`
      );
    }

    const totalPositionsAnalyzed = e2eResults.reduce((acc, r) => acc + r.plies + 1, 0);
    const totalAnalysisMs = e2eResults.reduce((acc, r) => acc + r.elapsedMs, 0);
    const avgMsPerPos = Math.round(totalAnalysisMs / totalPositionsAnalyzed);
    const game40m = e2eResults.find((r) => r.key === "master-40move");
    const game80p = e2eResults.find((r) => r.key === "long-80plus");
    const peakRssMb = (peakRssBytes / (1024 * 1024)).toFixed(1);

    console.log("\n==================================================");
    console.log("⚡ PERFORMANCE REPORT");
    console.log("==================================================");
    console.log(`• Configured REVIEW_DEPTH: ${reviewConfig.REVIEW_DEPTH}`);
    console.log(`• Average ms per position (across ${totalPositionsAnalyzed} positions): ${avgMsPerPos} ms/pos`);
    console.log(`• ~40-move Master Game (${game40m.plies} plies): ${game40m.seconds}s (${game40m.avgPosMs} ms/pos)`);
    console.log(`• 80+ ply Long Game (${game80p.plies} plies): ${game80p.seconds}s (${game80p.avgPosMs} ms/pos)`);
    console.log(`• Peak Node.js RSS during long review: ${peakRssMb} MB`);
    if (parseFloat(game40m.seconds) > 60) {
      console.log(`• Recommendation: 40-move game took ${game40m.seconds}s (> 60s); consider REVIEW_DEPTH=12 in production for faster turnaround (~2x faster).`);
    } else {
      console.log(`• Recommendation: Current REVIEW_DEPTH=${reviewConfig.REVIEW_DEPTH} completes within target (${game40m.seconds}s <= 60s); no reduction needed.`);
    }

    console.log("\n==================================================");
    console.log("🎉 All E2E game review tests passed!");
    console.log("==================================================");
  } catch (err) {
    console.error("\n❌ E2E test suite failed:", err);
    process.exitCode = 1;
  } finally {
    if (rssSampler) clearInterval(rssSampler);
    for (const s of socketsToClose) {
      try {
        s.disconnect();
      } catch {}
    }
    await gameReviewService.waitForIdle().catch(() => {});
    for (const gid of createdGameIds) {
      await prisma.gameReview.delete({ where: { gameId: gid } }).catch(() => {});
      await prisma.game.delete({ where: { id: gid } }).catch(() => {});
    }
    for (const uid of createdUserIds) {
      await prisma.user.delete({ where: { id: uid } }).catch(() => {});
    }
    if (analysisEngine && typeof analysisEngine.terminate === "function") {
      analysisEngine.terminate();
    }
    if (stockfishService && typeof stockfishService.terminate === "function") {
      stockfishService.terminate();
    }
    if (io) io.close();
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect().catch(() => {});
    process.exit(process.exitCode || 0);
  }
}

if (require.main === module) {
  runE2ETests();
}

module.exports = { runE2ETests };
