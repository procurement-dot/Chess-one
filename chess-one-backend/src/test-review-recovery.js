const assert = require("assert");
const prisma = require("./config/database");
const gameReviewService = require("./services/review/game-review.service");
const { toPublic, __setAnalyseGameForTests } = gameReviewService;
const reviewConfig = require("./services/review/review-config");
const { REVIEW_VERSION, MAX_ATTEMPTS } = reviewConfig;
const gameService = require("./services/game.service");
const analysisEngine = require("./services/analysis-engine.service");

// Fallback in-memory store if remote DB is unavailable
let useMockStore = false;
const mockDb = {
  users: new Map(),
  games: new Map(),
  reviews: new Map(),
  nextId: 9600,
};

function setupMockPrismaIfNeeded() {
  if (!useMockStore) return;

  prisma.user = {
    create: async ({ data }) => {
      const id = mockDb.nextId++;
      const user = { id, rating: 1200, ...data };
      mockDb.users.set(id, { ...user });
      return { ...user };
    },
    delete: async ({ where }) => {
      mockDb.users.delete(where.id);
      return { id: where.id };
    },
  };

  prisma.game = {
    create: async ({ data }) => {
      const id = mockDb.nextId++;
      const game = {
        id,
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        status: "ACTIVE",
        result: null,
        winnerId: null,
        ...data,
      };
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
    update: async ({ where, data }) => {
      const g = mockDb.games.get(where.id);
      if (!g) throw new Error("Game not found for update");
      Object.assign(g, data);
      return JSON.parse(JSON.stringify(g));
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
        depth: 14,
        ...data,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      mockDb.reviews.set(id, JSON.parse(JSON.stringify(review)));
      return JSON.parse(JSON.stringify(review));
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
      if (where?.gameId !== undefined) {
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

async function runTestSuite() {
  console.log("==================================================");
  console.log("🔄 Running Game Review Recovery & Auto-Review Test Suite");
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

  const createdUserIds = [];
  const createdGameIds = [];

  try {
    // -----------------------------------------------------------------
    // Setup Fake analyseGame with ~300ms delay & runOrder tracking
    // -----------------------------------------------------------------
    const runOrder = [];
    const callCounts = new Map();

    __setAnalyseGameForTests(async (args, opts) => {
      const currentGid = gameReviewService._currentJobGameId;
      if (currentGid) {
        runOrder.push(currentGid);
        callCounts.set(currentGid, (callCounts.get(currentGid) || 0) + 1);
      }

      await new Promise((resolve) => setTimeout(resolve, 300));
      if (opts?.onProgress) await opts.onProgress(100);

      return {
        depth: 14,
        totalPlies: (args.moves && args.moves.length) || 6,
        accuracyWhite: 85.0,
        accuracyBlack: 75.0,
        counts: { w: {}, b: {} },
        evalGraph: [0, 15, -10],
        keyMoments: [],
        moves: [],
        timingMs: 300,
      };
    });

    // Create test players
    const userWhite = await prisma.user.create({
      data: { name: "Recov White", email: `rwhite-${Date.now()}@review-test.local`, rating: 1400 },
    });
    createdUserIds.push(userWhite.id);

    const userBlack = await prisma.user.create({
      data: { name: "Recov Black", email: `rblack-${Date.now()}@review-test.local`, rating: 1400 },
    });
    createdUserIds.push(userBlack.id);

    async function makeTestGame(status = "COMPLETED", plies = 6) {
      const g = await prisma.game.create({
        data: {
          gameCode: `RCV_${Date.now() % 100000}_${Math.floor(Math.random() * 1000)}`,
          status,
          gameType: "PLAYER_VS_PLAYER",
          whitePlayerId: userWhite.id,
          blackPlayerId: userBlack.id,
          fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
          pgn: "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5",
          timeControl: "5+0",
          result: status === "COMPLETED" ? "WHITE_WON" : null,
          winnerId: status === "COMPLETED" ? userWhite.id : null,
        },
      });
      createdGameIds.push(g.id);
      return g;
    }

    // ==================================================
    // TEST 1: Priority Execution Order (D before B and C)
    // ==================================================
    console.log("▶ TEST 1: Priority: D runs before B and C");
    runOrder.length = 0;

    const gameA = await makeTestGame("COMPLETED", 6);
    const gameB = await makeTestGame("COMPLETED", 6);
    const gameC = await makeTestGame("COMPLETED", 6);
    const gameD = await makeTestGame("COMPLETED", 6);

    // Enqueue auto review on A, B, C
    gameReviewService.enqueueAutoReview(gameA.id);
    gameReviewService.enqueueAutoReview(gameB.id);
    gameReviewService.enqueueAutoReview(gameC.id);

    // Wait 50ms so A starts running and B, C are queued in lowQueue
    await new Promise((r) => setTimeout(r, 50));

    // Player requests review for game D -> enqueued to high
    await gameReviewService.requestReview(gameD.id, userWhite);

    const snap1 = gameReviewService._queueSnapshot();
    assert.strictEqual(snap1.high.includes(gameD.id), true, "D must be in highQueue");
    assert.strictEqual(snap1.low.includes(gameB.id), true, "B must be in lowQueue");
    assert.strictEqual(snap1.low.includes(gameC.id), true, "C must be in lowQueue");

    await gameReviewService.waitForIdle();

    assert.strictEqual(runOrder[0], gameA.id, "Game A started first");
    assert.strictEqual(runOrder[1], gameD.id, "Game D (high) ran before B and C");
    const posD = runOrder.indexOf(gameD.id);
    const posB = runOrder.indexOf(gameB.id);
    const posC = runOrder.indexOf(gameC.id);
    assert.strictEqual(posD < posB && posD < posC, true, "D ran before B and C");
    console.log("  ✓ [PASS] Test 1: Priority verified. Run order:", runOrder);

    // ==================================================
    // TEST 2: Promotion: Auto-review moved to High on Request
    // ==================================================
    console.log("▶ TEST 2: Promotion: Auto-review moved to High and runs once");
    runOrder.length = 0;
    const gameBlocker = await makeTestGame("COMPLETED", 6);
    const gameE = await makeTestGame("COMPLETED", 6);

    // Start blocker so gameE will wait in lowQueue
    gameReviewService.enqueueAutoReview(gameBlocker.id);
    await new Promise((r) => setTimeout(r, 50));

    gameReviewService.enqueueAutoReview(gameE.id);
    await new Promise((r) => setTimeout(r, 50));

    let snap2 = gameReviewService._queueSnapshot();
    assert.strictEqual(snap2.low.includes(gameE.id), true, "Game E is waiting in lowQueue");

    // Request review on E as player before it runs
    await gameReviewService.requestReview(gameE.id, userWhite);

    snap2 = gameReviewService._queueSnapshot();
    assert.strictEqual(snap2.high.includes(gameE.id), true, "Game E promoted to highQueue");
    assert.strictEqual(snap2.low.includes(gameE.id), false, "Game E removed from lowQueue");

    await gameReviewService.waitForIdle();

    // Verify it ran exactly once
    assert.strictEqual(callCounts.get(gameE.id), 1, "Game E must run exactly once");
    const eRows = await prisma.gameReview.findMany({ where: { gameId: gameE.id } });
    assert.strictEqual(eRows.length, 1, "Game E keeps exactly one database row");
    assert.strictEqual(eRows[0].status, "DONE");
    console.log("  ✓ [PASS] Test 2: Promotion verified without duplicates.");

    // ==================================================
    // TEST 3: enqueueAutoReview No-Op Conditions
    // ==================================================
    console.log("▶ TEST 3: enqueueAutoReview No-Op Conditions");

    // 3a. Active game
    const actGame = await makeTestGame("ACTIVE");
    await gameReviewService.enqueueAutoReview(actGame.id);
    let checkRow = await prisma.gameReview.findUnique({ where: { gameId: actGame.id } });
    assert.strictEqual(checkRow, null, "Must not enqueue active game");

    // 3b. Game has 2 plies (< AUTO_REVIEW_MIN_PLIES = 4)
    const twoPlyGame = await prisma.game.create({
      data: {
        gameCode: `2PLY_${Date.now() % 10000}`,
        status: "COMPLETED",
        gameType: "PLAYER_VS_PLAYER",
        whitePlayerId: userWhite.id,
        blackPlayerId: userBlack.id,
        pgn: "1. e4 e5", // 2 plies
        fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
      },
    });
    createdGameIds.push(twoPlyGame.id);
    await gameReviewService.enqueueAutoReview(twoPlyGame.id);
    checkRow = await prisma.gameReview.findUnique({ where: { gameId: twoPlyGame.id } });
    assert.strictEqual(checkRow, null, "Must not enqueue game with < 4 plies");

    // 3c. Row already exists: DONE
    const doneGame = await makeTestGame("COMPLETED", 6);
    await prisma.gameReview.create({
      data: { gameId: doneGame.id, status: "DONE", accuracyWhite: 99.0, depth: 14, reviewVersion: 1 },
    });
    await gameReviewService.enqueueAutoReview(doneGame.id);
    checkRow = await prisma.gameReview.findUnique({ where: { gameId: doneGame.id } });
    assert.strictEqual(checkRow.accuracyWhite, 99.0, "Must not overwrite existing DONE review");

    // 3d. Row already exists: FAILED
    const failedGame = await makeTestGame("COMPLETED", 6);
    await prisma.gameReview.create({
      data: { gameId: failedGame.id, status: "FAILED", error: "Existing error", attempts: 1 },
    });
    await gameReviewService.enqueueAutoReview(failedGame.id);
    checkRow = await prisma.gameReview.findUnique({ where: { gameId: failedGame.id } });
    assert.strictEqual(checkRow.error, "Existing error", "Must not overwrite existing FAILED review");

    // 3e. AUTO_REVIEW_ENABLED is false
    reviewConfig.AUTO_REVIEW_ENABLED = false;
    const offGame = await makeTestGame("COMPLETED", 6);
    await gameReviewService.enqueueAutoReview(offGame.id);
    checkRow = await prisma.gameReview.findUnique({ where: { gameId: offGame.id } });
    assert.strictEqual(checkRow, null, "Must not enqueue when AUTO_REVIEW_ENABLED is false");
    reviewConfig.AUTO_REVIEW_ENABLED = true;
    console.log("  ✓ [PASS] Test 3: All no-op gating conditions verified.");

    // ==================================================
    // TEST 4: Auto Queue Cap (AUTO_QUEUE_MAX)
    // ==================================================
    console.log("▶ TEST 4: Auto queue cap (AUTO_QUEUE_MAX)");
    const prevCap = reviewConfig.AUTO_QUEUE_MAX;
    reviewConfig.AUTO_QUEUE_MAX = 2;

    await gameReviewService.stop();

    const capG1 = await makeTestGame("COMPLETED", 6);
    const capG2 = await makeTestGame("COMPLETED", 6);
    const capG3 = await makeTestGame("COMPLETED", 6);

    await gameReviewService.enqueueAutoReview(capG1.id);
    await gameReviewService.enqueueAutoReview(capG2.id);
    await gameReviewService.enqueueAutoReview(capG3.id); // Exceeds cap

    const capRow3 = await prisma.gameReview.findUnique({ where: { gameId: capG3.id } });
    assert.strictEqual(capRow3, null, "3rd auto review must not create row when cap is reached");

    reviewConfig.AUTO_QUEUE_MAX = prevCap;
    gameReviewService.start();
    await gameReviewService.waitForIdle();
    console.log("  ✓ [PASS] Test 4: Capacity limit enforced cleanly.");

    // ==================================================
    // TEST 5: Startup Recovery (recoverOnStartup)
    // ==================================================
    console.log("▶ TEST 5: Startup Recovery: RUNNING and PENDING rows");
    runOrder.length = 0;
    await gameReviewService.stop();

    // 1. RUNNING with attempts 1 (requestedById set)
    const recRun1 = await makeTestGame("COMPLETED", 6);
    await prisma.gameReview.create({
      data: { gameId: recRun1.id, status: "RUNNING", attempts: 1, requestedById: userWhite.id },
    });

    // 2. RUNNING with attempts = MAX_ATTEMPTS (3)
    const recRunMax = await makeTestGame("COMPLETED", 6);
    await prisma.gameReview.create({
      data: { gameId: recRunMax.id, status: "RUNNING", attempts: MAX_ATTEMPTS, requestedById: userWhite.id },
    });

    // 3. PENDING with requestedById null (auto)
    const recPendAuto = await makeTestGame("COMPLETED", 6);
    await prisma.gameReview.create({
      data: { gameId: recPendAuto.id, status: "PENDING", requestedById: null },
    });

    // 4. PENDING with requestedById set (user)
    const recPendUser = await makeTestGame("COMPLETED", 6);
    await prisma.gameReview.create({
      data: { gameId: recPendUser.id, status: "PENDING", requestedById: userWhite.id },
    });

    const recCounts = await gameReviewService.recoverOnStartup();
    assert.strictEqual(recCounts.failed, 1, "recRunMax must be marked FAILED");
    assert.strictEqual(recCounts.requeuedHigh >= 2, true, "recRun1 and recPendUser requeued high");
    assert.strictEqual(recCounts.requeuedLow >= 1, true, "recPendAuto requeued low");

    // Check failed row
    const failedRow = await prisma.gameReview.findUnique({ where: { gameId: recRunMax.id } });
    assert.strictEqual(failedRow.status, "FAILED");
    assert.strictEqual(failedRow.error, "Interrupted by server restart");

    // Start queue and process all recovered jobs
    gameReviewService.start();
    await gameReviewService.waitForIdle();

    const row1 = await prisma.gameReview.findUnique({ where: { gameId: recRun1.id } });
    const rowUser = await prisma.gameReview.findUnique({ where: { gameId: recPendUser.id } });
    const rowAuto = await prisma.gameReview.findUnique({ where: { gameId: recPendAuto.id } });

    assert.strictEqual(row1.status, "DONE");
    assert.strictEqual(rowUser.status, "DONE");
    assert.strictEqual(rowAuto.status, "DONE");

    // User-requested jobs must run before the automatic one
    const userPos = runOrder.indexOf(recPendUser.id);
    const autoPos = runOrder.indexOf(recPendAuto.id);
    assert.strictEqual(userPos < autoPos, true, "User pending job ran before auto pending job");
    console.log("  ✓ [PASS] Test 5: Startup recovery handled running states, failures, and queue order.");

    // ==================================================
    // TEST 6: Game Completion Hook via Service Call
    // ==================================================
    console.log("▶ TEST 6: Game Completion Hook via game.service.resignGame");
    const liveGame = await makeTestGame("ACTIVE", 6);

    const tStart = Date.now();
    await gameService.resignGame({ gameId: liveGame.id, userId: userWhite.id });
    const resignDuration = Date.now() - tStart;

    // Must return fast without waiting for the 300ms review analysis
    assert.strictEqual(
      resignDuration < 250,
      true,
      `resignGame took ${resignDuration}ms, must return immediately without awaiting review`
    );

    // Wait for the fire-and-forget enqueue and background review to finish
    await new Promise((r) => setTimeout(r, 50));
    await gameReviewService.waitForIdle();

    const autoRow = await prisma.gameReview.findUnique({ where: { gameId: liveGame.id } });
    assert.notStrictEqual(autoRow, null, "GameReview row must be created via auto-review hook");
    assert.strictEqual(autoRow.status, "DONE");
    assert.strictEqual(autoRow.requestedById, null);
    console.log(`  ✓ [PASS] Test 6: Resign returned in ${resignDuration}ms; auto-review completed in background.`);

    // ==================================================
    // TEST 7: Graceful Shutdown: stop()
    // ==================================================
    console.log("▶ TEST 7: stop(): 1st job finishes, 2nd stays PENDING in DB");
    const stopG1 = await makeTestGame("COMPLETED", 6);
    const stopG2 = await makeTestGame("COMPLETED", 6);

    // Enqueue first auto job (starts running immediately)
    gameReviewService.enqueueAutoReview(stopG1.id);
    await new Promise((r) => setTimeout(r, 50));

    // Enqueue second auto job (waiting in queue)
    gameReviewService.enqueueAutoReview(stopG2.id);
    await new Promise((r) => setTimeout(r, 50));

    // Call stop() while stopG1 is still running
    await gameReviewService.stop();

    // stopG1 must have finished
    const rStop1 = await prisma.gameReview.findUnique({ where: { gameId: stopG1.id } });
    assert.strictEqual(rStop1.status, "DONE", "First job must finish under stop()");

    // stopG2 must NOT have run and remains PENDING
    const rStop2 = await prisma.gameReview.findUnique({ where: { gameId: stopG2.id } });
    assert.strictEqual(rStop2.status, "PENDING", "Second job must stay PENDING in DB");
    assert.strictEqual(
      callCounts.get(stopG2.id) || 0,
      0,
      "Second job must not have executed"
    );

    gameReviewService.start();
    await gameReviewService.waitForIdle();
    console.log("  ✓ [PASS] Test 7: stop() allowed running job to finish while queued job stayed PENDING.");

    // ==================================================
    // TEST 8: Cleanup and Teardown
    // ==================================================
    console.log("▶ TEST 8: Teardown and Resource Cleanup");
    for (const gid of createdGameIds) {
      await prisma.gameReview.delete({ where: { gameId: gid } }).catch(() => {});
      await prisma.game.delete({ where: { id: gid } }).catch(() => {});
    }
    for (const uid of createdUserIds) {
      await prisma.user.delete({ where: { id: uid } }).catch(() => {});
    }

    __setAnalyseGameForTests(null);
    if (analysisEngine && typeof analysisEngine.terminate === "function") {
      analysisEngine.terminate();
    }

    console.log("\n==================================================");
    console.log("All review recovery tests passed");
    console.log("==================================================");
  } catch (err) {
    console.error("\n❌ Test suite failed:", err);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

if (require.main === module) {
  runTestSuite()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => {
      process.exit(process.exitCode || 0);
    });
}

module.exports = { runTestSuite };
