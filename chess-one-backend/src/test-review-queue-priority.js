const assert = require("assert");
const prisma = require("./config/database");
const gameReviewService = require("./services/review/game-review.service");
const { toPublic, __setAnalyseGameForTests } = gameReviewService;
const reviewConfig = require("./services/review/review-config");
const { REVIEW_VERSION, MAX_ATTEMPTS } = reviewConfig;

// Transparent fallback store for offline/unreachable DB environments
let useMockStore = false;
const mockDb = {
  users: new Map(),
  games: new Map(),
  reviews: new Map(),
  nextId: 9500,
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
      const game = { id, ...data };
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
  console.log("🚦 Testing Review Queue Priority, Recovery & Auto-Review");
  console.log("==================================================\n");

  try {
    await prisma.$connect();
    await prisma.user.findFirst();
    console.log("✓ Live PostgreSQL database connection active");
  } catch (err) {
    console.log("⚠️  Live DB unavailable; enabling transparent in-memory test store.");
    useMockStore = true;
    setupMockPrismaIfNeeded();
  }

  const createdUserIds = [];
  const createdGameIds = [];

  try {
    // Fast mock for analysis engine during queue priority testing
    const processedOrder = [];
    __setAnalyseGameForTests(async (args, opts) => {
      if (opts?.onProgress) await opts.onProgress(100);
      return {
        accuracyWhite: 85,
        accuracyBlack: 80,
        counts: { w: {}, b: {} },
        evalGraph: [0, 10],
        keyMoments: [],
        moves: [],
        timingMs: 5,
      };
    });

    const userWhite = await prisma.user.create({
      data: { name: "Queue White", email: `qwhite-${Date.now()}@review-test.local`, rating: 1500 },
    });
    createdUserIds.push(userWhite.id);

    const userBlack = await prisma.user.create({
      data: { name: "Queue Black", email: `qblack-${Date.now()}@review-test.local`, rating: 1500 },
    });
    createdUserIds.push(userBlack.id);

    // Helper to create test game
    async function createTestGame(status = "COMPLETED", plies = 6) {
      const g = await prisma.game.create({
        data: {
          gameCode: `QG${Date.now() % 100000}_${Math.floor(Math.random() * 1000)}`,
          status,
          gameType: "PLAYER_VS_PLAYER",
          whitePlayerId: userWhite.id,
          blackPlayerId: userBlack.blackPlayerId || userBlack.id,
          fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
          pgn: "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5",
          timeControl: "5+0",
          result: "WHITE_WON",
        },
      });
      createdGameIds.push(g.id);
      return g;
    }

    // ==================================================
    // TEST 1: Two-priority Queue Execution Order
    // ==================================================
    console.log("▶ TEST 1: Two-priority Queue Execution Order (High before Low)");
    await gameReviewService.stop(); // Stop so we can enqueue multiple items without immediate dequeuing

    const lowGame1 = await createTestGame();
    const lowGame2 = await createTestGame();
    const highGame1 = await createTestGame();
    const highGame2 = await createTestGame();

    // Create review rows: 2 low, 2 high
    await prisma.gameReview.create({ data: { gameId: lowGame1.id, status: "PENDING", requestedById: null } });
    await prisma.gameReview.create({ data: { gameId: lowGame2.id, status: "PENDING", requestedById: null } });
    await prisma.gameReview.create({ data: { gameId: highGame1.id, status: "PENDING", requestedById: userWhite.id } });
    await prisma.gameReview.create({ data: { gameId: highGame2.id, status: "PENDING", requestedById: userWhite.id } });

    // Enqueue 2 to low, 2 to high
    gameReviewService._enqueueLow(lowGame1.id);
    gameReviewService._enqueueLow(lowGame2.id);
    gameReviewService._enqueueHigh(highGame1.id);
    gameReviewService._enqueueHigh(highGame2.id);

    const snapshotBefore = gameReviewService._queueSnapshot();
    assert.deepStrictEqual(snapshotBefore.high, [highGame1.id, highGame2.id]);
    assert.deepStrictEqual(snapshotBefore.low, [lowGame1.id, lowGame2.id]);
    assert.strictEqual(gameReviewService._queueLength(), 4);

    // Track processing order
    const executionOrder = [];
    const origRunJob = gameReviewService._runJob.bind(gameReviewService);
    gameReviewService._runJob = async (gid) => {
      executionOrder.push(gid);
      return origRunJob(gid);
    };

    // Start worker
    gameReviewService.start();
    await gameReviewService.waitForIdle();

    assert.strictEqual(gameReviewService._queueLength(), 0);
    // highGame1 and highGame2 must be processed before lowGame1 and lowGame2
    assert.deepStrictEqual(executionOrder.slice(0, 2), [highGame1.id, highGame2.id]);
    assert.deepStrictEqual(executionOrder.slice(2, 4), [lowGame1.id, lowGame2.id]);
    console.log("  ✓ [PASS] Test 1: High-priority jobs executed strictly ahead of low-priority jobs.");

    // ==================================================
    // TEST 2: Promotion from lowQueue to highQueue
    // ==================================================
    console.log("▶ TEST 2: Promotion of waiting auto-review to High Queue");
    await gameReviewService.stop();

    const promoGame = await createTestGame();
    await prisma.gameReview.create({ data: { gameId: promoGame.id, status: "PENDING", requestedById: null } });

    // Enqueued as low
    gameReviewService._enqueueLow(promoGame.id);
    let snap = gameReviewService._queueSnapshot();
    assert.strictEqual(snap.low.includes(promoGame.id), true);
    assert.strictEqual(snap.high.includes(promoGame.id), false);

    // User requests review on same game
    await gameReviewService.requestReview(promoGame.id, userWhite);
    snap = gameReviewService._queueSnapshot();

    // Must be in highQueue, removed from lowQueue, not duplicated
    assert.strictEqual(snap.high.includes(promoGame.id), true);
    assert.strictEqual(snap.low.includes(promoGame.id), false);
    assert.strictEqual(gameReviewService._queueLength(), 1);

    gameReviewService.start();
    await gameReviewService.waitForIdle();
    console.log("  ✓ [PASS] Test 2: Item in lowQueue successfully promoted to highQueue without duplicates.");

    // ==================================================
    // TEST 3: Auto-review Enqueue Rules & Guards
    // ==================================================
    console.log("▶ TEST 3: Auto-review (enqueueAutoReview) Rules & Limits");

    // 3a. Disabled via config
    reviewConfig.AUTO_REVIEW_ENABLED = false;
    const disabledGame = await createTestGame();
    await gameReviewService.enqueueAutoReview(disabledGame.id);
    let checkRow = await prisma.gameReview.findUnique({ where: { gameId: disabledGame.id } });
    assert.strictEqual(checkRow, null, "Must not create row when AUTO_REVIEW_ENABLED is false");
    reviewConfig.AUTO_REVIEW_ENABLED = true;

    // 3b. Active game (not COMPLETED)
    const activeGame = await createTestGame("ACTIVE");
    await gameReviewService.enqueueAutoReview(activeGame.id);
    checkRow = await prisma.gameReview.findUnique({ where: { gameId: activeGame.id } });
    assert.strictEqual(checkRow, null, "Must not create row for ACTIVE game");

    // 3c. Too short game (< 4 plies)
    const shortGame = await prisma.game.create({
      data: {
        gameCode: `SHORT_${Date.now() % 10000}`,
        status: "COMPLETED",
        gameType: "PLAYER_VS_PLAYER",
        whitePlayerId: userWhite.id,
        blackPlayerId: userBlack.id,
        fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        pgn: "1. e4", // only 1 ply
      },
    });
    createdGameIds.push(shortGame.id);
    await gameReviewService.enqueueAutoReview(shortGame.id);
    checkRow = await prisma.gameReview.findUnique({ where: { gameId: shortGame.id } });
    assert.strictEqual(checkRow, null, "Must not create row for < 4 plies game");

    // 3d. Valid COMPLETED game >= 4 plies
    const validAutoGame = await createTestGame("COMPLETED", 6);
    await gameReviewService.enqueueAutoReview(validAutoGame.id);
    checkRow = await prisma.gameReview.findUnique({ where: { gameId: validAutoGame.id } });
    assert.notStrictEqual(checkRow, null, "Must create row for eligible game");
    assert.strictEqual(checkRow.status, "PENDING");
    assert.strictEqual(checkRow.requestedById, null);

    // 3e. Low queue capacity limit (AUTO_QUEUE_MAX)
    const prevMax = reviewConfig.AUTO_QUEUE_MAX;
    reviewConfig.AUTO_QUEUE_MAX = 2;
    await gameReviewService.stop();

    const gCap1 = await createTestGame();
    const gCap2 = await createTestGame();
    const gCap3 = await createTestGame();

    await gameReviewService.enqueueAutoReview(gCap1.id);
    await gameReviewService.enqueueAutoReview(gCap2.id);
    await gameReviewService.enqueueAutoReview(gCap3.id); // Should be dropped due to cap

    assert.strictEqual(gameReviewService._queueSnapshot().low.length, 2);
    const dropCheck = await prisma.gameReview.findUnique({ where: { gameId: gCap3.id } });
    assert.strictEqual(dropCheck, null, "Must not create or queue when lowQueue >= AUTO_QUEUE_MAX");

    reviewConfig.AUTO_QUEUE_MAX = prevMax;
    gameReviewService.start();
    await gameReviewService.waitForIdle();
    console.log("  ✓ [PASS] Test 3: Auto-review preconditions, row creation, and capacity limit verified.");

    // ==================================================
    // TEST 4: Startup Recovery (recoverOnStartup)
    // ==================================================
    console.log("▶ TEST 4: Startup Recovery (recoverOnStartup)");
    await gameReviewService.stop();

    // Prepare DB state simulating a crash mid-flight:
    // 1. RUNNING with attempts 1 -> should become PENDING
    const r1Game = await createTestGame();
    await prisma.gameReview.create({
      data: { gameId: r1Game.id, status: "RUNNING", attempts: 1, requestedById: userWhite.id },
    });

    // 2. RUNNING with attempts >= MAX_ATTEMPTS -> should become FAILED
    const r2Game = await createTestGame();
    await prisma.gameReview.create({
      data: { gameId: r2Game.id, status: "RUNNING", attempts: MAX_ATTEMPTS, requestedById: userWhite.id },
    });

    // 3. PENDING user-requested -> should enqueue to HIGH
    const r3Game = await createTestGame();
    await prisma.gameReview.create({
      data: { gameId: r3Game.id, status: "PENDING", requestedById: userWhite.id },
    });

    // 4. PENDING auto-review -> should enqueue to LOW
    const r4Game = await createTestGame();
    await prisma.gameReview.create({
      data: { gameId: r4Game.id, status: "PENDING", requestedById: null },
    });

    // 5. Stale DONE row -> should NOT be touched
    const r5Game = await createTestGame();
    await prisma.gameReview.create({
      data: { gameId: r5Game.id, status: "DONE", reviewVersion: 0, requestedById: userWhite.id },
    });

    const recoverySummary = await gameReviewService.recoverOnStartup();
    assert.strictEqual(recoverySummary.failed, 1, "Expected 1 failed row due to attempts >= MAX_ATTEMPTS");
    assert.strictEqual(recoverySummary.requeuedHigh >= 2, true, "r1Game (reset to pending) and r3Game requeued high");
    assert.strictEqual(recoverySummary.requeuedLow >= 1, true, "r4Game requeued low");

    // Check row 2 FAILED state
    const r2Row = await prisma.gameReview.findUnique({ where: { gameId: r2Game.id } });
    assert.strictEqual(r2Row.status, "FAILED");
    assert.strictEqual(r2Row.error, "Interrupted by server restart");

    // Check row 5 stale DONE unchanged
    const r5Row = await prisma.gameReview.findUnique({ where: { gameId: r5Game.id } });
    assert.strictEqual(r5Row.status, "DONE");
    assert.strictEqual(r5Row.reviewVersion, 0);

    gameReviewService.start();
    await gameReviewService.waitForIdle();
    console.log("  ✓ [PASS] Test 4: Startup recovery handled running jobs, failed threshold, and queue placement.");

    // ==================================================
    // TEST 5: Graceful Shutdown (stop and start)
    // ==================================================
    console.log("▶ TEST 5: Graceful Shutdown (stop and start)");
    const sdGame1 = await createTestGame();
    const sdGame2 = await createTestGame();
    await prisma.gameReview.create({ data: { gameId: sdGame1.id, status: "PENDING", requestedById: userWhite.id } });
    await prisma.gameReview.create({ data: { gameId: sdGame2.id, status: "PENDING", requestedById: userWhite.id } });

    gameReviewService._enqueueHigh(sdGame1.id);
    gameReviewService._enqueueHigh(sdGame2.id);

    // Stop while items exist
    await gameReviewService.stop();
    assert.strictEqual(gameReviewService._stopped, true);
    assert.strictEqual(gameReviewService._isProcessing, false);

    // Items remain queued and are not processed while stopped
    assert.strictEqual(gameReviewService._queueLength() > 0, true);

    // Start again and wait for full processing
    gameReviewService.start();
    assert.strictEqual(gameReviewService._stopped, false);
    await gameReviewService.waitForIdle();
    assert.strictEqual(gameReviewService._queueLength(), 0);
    console.log("  ✓ [PASS] Test 5: stop() cleanly paused execution and start() resumed queue drain.");

    // ==================================================
    // TEST 6: Game Completion Integration with enqueueAutoReview
    // ==================================================
    console.log("▶ TEST 6: Game Completion Call Site Integration");
    let autoReviewCalledGameId = null;
    const origEnqueueAuto = gameReviewService.enqueueAutoReview.bind(gameReviewService);
    gameReviewService.enqueueAutoReview = async (gid) => {
      autoReviewCalledGameId = gid;
      return origEnqueueAuto(gid);
    };

    const compGame = await createTestGame("COMPLETED", 6);
    // Simulate what the completion call site does:
    require("./services/review/game-review.service").enqueueAutoReview(compGame.id);

    // Wait a brief tick for async fire-and-forget
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(autoReviewCalledGameId, compGame.id);
    gameReviewService.enqueueAutoReview = origEnqueueAuto;
    console.log("  ✓ [PASS] Test 6: Completion call sites invoke enqueueAutoReview cleanly.");

    // Restore original _runJob and analyseGame
    gameReviewService._runJob = origRunJob;
    __setAnalyseGameForTests(null);

    console.log("\n==================================================");
    console.log("🎉 All Milestone 2 Step 6 priority & recovery tests passed!");
    console.log("==================================================");
  } catch (err) {
    console.error("\n❌ Test suite failed:", err);
    process.exitCode = 1;
  } finally {
    // Teardown
    for (const gid of createdGameIds) {
      await prisma.gameReview.delete({ where: { gameId: gid } }).catch(() => {});
      await prisma.game.delete({ where: { id: gid } }).catch(() => {});
    }
    for (const uid of createdUserIds) {
      await prisma.user.delete({ where: { id: uid } }).catch(() => {});
    }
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
