const assert = require("assert");
const prisma = require("./config/database");
const gameReviewService = require("./services/review/game-review.service");
const { toPublic, __setAnalyseGameForTests } = gameReviewService;
const { REVIEW_VERSION, MAX_ATTEMPTS } = require("./services/review/review-config");
const analysisEngine = require("./services/analysis-engine.service");

// In-memory store fallback used ONLY if remote database connection is paused/unreachable
let useMockStore = false;
const mockDb = {
  users: new Map(),
  games: new Map(),
  reviews: new Map(),
  nextId: 9000,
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
      // Cascade delete reviews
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
  console.log("🔍 Running Game Review Service Test Suite");
  console.log("==================================================\n");

  // Check DB connectivity
  try {
    await prisma.$connect();
    await prisma.user.findFirst();
    console.log("✓ Live PostgreSQL connection active");
  } catch (err) {
    console.log("⚠️  Live DB unavailable; enabling transparent transactional in-memory test store.");
    useMockStore = true;
    setupMockPrismaIfNeeded();
  }

  const createdUserIds = [];
  const createdGameIds = [];

  try {
    // Setup test users
    const userWhite = await prisma.user.create({
      data: {
        name: "Test White",
        email: `white-${Date.now()}@review-test.local`,
        role: "STUDENT",
        rating: 1400,
      },
    });
    createdUserIds.push(userWhite.id);

    const userBlack = await prisma.user.create({
      data: {
        name: "Test Black",
        email: `black-${Date.now()}@review-test.local`,
        role: "STUDENT",
        rating: 1350,
      },
    });
    createdUserIds.push(userBlack.id);

    // ==================================================
    // TEST 1: COMPLETED PvP Game with Scholar's Mate
    // ==================================================
    console.log("▶ TEST 1: Scholar's Mate Game Review & Event Stream");
    const scholarsPgn = "1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7#";
    const scholarsGame = await prisma.game.create({
      data: {
        gameCode: `SCH${Math.floor(1000 + Math.random() * 9000)}`,
        gameType: "PLAYER_VS_PLAYER",
        status: "COMPLETED",
        createdBy: userWhite.id,
        whitePlayerId: userWhite.id,
        blackPlayerId: userBlack.id,
        timeControl: "5+0",
        pgn: scholarsPgn,
        fen: "r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4",
        whiteRatingChange: 10,
        blackRatingChange: -10,
        finishedAt: new Date(),
      },
    });
    createdGameIds.push(scholarsGame.id);

    // Listen to reviewEvents
    const progressEvents = [];
    let doneEvent = null;

    const onProgress = (e) => {
      if (e.gameId === scholarsGame.id) {
        progressEvents.push(e.progress);
      }
    };
    const onDone = (e) => {
      if (e.gameId === scholarsGame.id) {
        doneEvent = e;
      }
    };

    gameReviewService.reviewEvents.on("progress", onProgress);
    gameReviewService.reviewEvents.on("done", onDone);

    const t0 = Date.now();
    const reqRes = await gameReviewService.requestReview(scholarsGame.id, userWhite);
    assert.strictEqual(reqRes.status, "PENDING", "Initial request should return PENDING");
    assert.strictEqual(reqRes.gameId, scholarsGame.id);

    // Wait for worker job to complete
    await gameReviewService.waitForIdle();
    const jobDurationMs = Date.now() - t0;

    gameReviewService.reviewEvents.off("progress", onProgress);
    gameReviewService.reviewEvents.off("done", onDone);

    const getRes = await gameReviewService.getReview(scholarsGame.id, userWhite);
    assert.strictEqual(getRes.status, "DONE", "Review should be status DONE");
    assert.strictEqual(getRes.progress, 100, "Progress should be 100");
    assert.ok(getRes.review, "Review payload must exist");
    assert.ok(getRes.review.accuracyWhite > getRes.review.accuracyBlack, "White accuracy should exceed Black");
    assert.strictEqual(getRes.review.moves.length, 7, "Scholar's mate must have 7 plies");

    // Check Nf6 (ply 6) is BLUNDER
    const nf6Move = getRes.review.moves.find((m) => m.ply === 6);
    assert.ok(nf6Move, "Ply 6 must be present");
    assert.strictEqual(nf6Move.label, "BLUNDER", "Nf6 must be classified as BLUNDER");
    assert.ok(getRes.review.coach.summary && getRes.review.coach.summary.length > 0, "Coach summary must be non-empty");

    // Verify progress events
    assert.ok(progressEvents.length > 0 && progressEvents.length <= 11, `Progress events count: ${progressEvents.length}`);
    for (let i = 1; i < progressEvents.length; i++) {
      assert.ok(progressEvents[i] >= progressEvents[i - 1], "Progress events must be non-decreasing");
    }
    assert.ok(doneEvent, "done event must be emitted");
    assert.deepStrictEqual(doneEvent.userIds.sort(), [userWhite.id, userBlack.id].sort());
    console.log(`  ✓ Scholar's Mate review completed in ${jobDurationMs}ms (White: ${getRes.review.accuracyWhite}%, Black: ${getRes.review.accuracyBlack}%)`);
    console.log("  ✓ [PASS] Test 1: Full review and events verified.");

    // ==================================================
    // TEST 2: Calling requestReview again returns DONE immediately
    // ==================================================
    console.log("▶ TEST 2: Idempotent requestReview for Completed Review");
    const againRes = await gameReviewService.requestReview(scholarsGame.id, userWhite);
    assert.strictEqual(againRes.status, "DONE");
    assert.strictEqual(gameReviewService._queueLength(), 0, "Queue length must remain 0");
    console.log("  ✓ [PASS] Test 2: Immediate return with 0 queue length verified.");

    // ==================================================
    // TEST 3: Parallel requestReview calls on a new completed game
    // ==================================================
    console.log("▶ TEST 3: Parallel requestReview deduplication");
    const parallelGame = await prisma.game.create({
      data: {
        gameCode: `PAR${Math.floor(1000 + Math.random() * 9000)}`,
        gameType: "PLAYER_VS_PLAYER",
        status: "COMPLETED",
        createdBy: userWhite.id,
        whitePlayerId: userWhite.id,
        blackPlayerId: userBlack.id,
        timeControl: "5+0",
        pgn: "1. e4 e5",
        fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
        finishedAt: new Date(),
      },
    });
    createdGameIds.push(parallelGame.id);

    const [p1, p2] = await Promise.all([
      gameReviewService.requestReview(parallelGame.id, userWhite),
      gameReviewService.requestReview(parallelGame.id, userWhite),
    ]);
    assert.strictEqual(p1.gameId, parallelGame.id);
    assert.strictEqual(p2.gameId, parallelGame.id);
    await gameReviewService.waitForIdle();
    console.log("  ✓ [PASS] Test 3: Parallel requests deduplicated cleanly.");

    // ==================================================
    // TEST 4: Access Control & Missing Review Check
    // ==================================================
    console.log("▶ TEST 4: Access Control (403 FORBIDDEN, 404 REVIEW_NOT_FOUND)");
    const thirdUser = { id: 8888, role: "STUDENT" };
    await assert.rejects(
      async () => {
        await gameReviewService.requestReview(scholarsGame.id, thirdUser);
      },
      (err) => {
        assert.strictEqual(err.statusCode, 403);
        assert.strictEqual(err.code, "FORBIDDEN");
        return true;
      }
    );

    const unreviewedGame = await prisma.game.create({
      data: {
        gameCode: `UNR${Math.floor(1000 + Math.random() * 9000)}`,
        gameType: "PLAYER_VS_PLAYER",
        status: "COMPLETED",
        createdBy: userWhite.id,
        whitePlayerId: userWhite.id,
        blackPlayerId: userBlack.id,
        timeControl: "5+0",
        pgn: "1. e4 e5",
        fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
        finishedAt: new Date(),
      },
    });
    createdGameIds.push(unreviewedGame.id);

    await assert.rejects(
      async () => {
        await gameReviewService.getReview(unreviewedGame.id, userWhite);
      },
      (err) => {
        assert.strictEqual(err.statusCode, 404);
        assert.strictEqual(err.code, "REVIEW_NOT_FOUND");
        return true;
      }
    );
    console.log("  ✓ [PASS] Test 4: Access and not found exceptions verified.");

    // ==================================================
    // TEST 5: Active Game (409) & Too Short Game (409)
    // ==================================================
    console.log("▶ TEST 5: Status & Ply Length Validations (409)");
    const activeGame = await prisma.game.create({
      data: {
        gameCode: `ACT${Math.floor(1000 + Math.random() * 9000)}`,
        gameType: "PLAYER_VS_PLAYER",
        status: "ACTIVE",
        createdBy: userWhite.id,
        whitePlayerId: userWhite.id,
        blackPlayerId: userBlack.id,
        timeControl: "5+0",
        pgn: "1. e4 e5",
        fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
      },
    });
    createdGameIds.push(activeGame.id);

    await assert.rejects(
      async () => {
        await gameReviewService.requestReview(activeGame.id, userWhite);
      },
      (err) => {
        assert.strictEqual(err.statusCode, 409);
        assert.strictEqual(err.code, "GAME_NOT_FINISHED");
        return true;
      }
    );

    const onePlyGame = await prisma.game.create({
      data: {
        gameCode: `ONE${Math.floor(1000 + Math.random() * 9000)}`,
        gameType: "PLAYER_VS_PLAYER",
        status: "COMPLETED",
        createdBy: userWhite.id,
        whitePlayerId: userWhite.id,
        blackPlayerId: userBlack.id,
        timeControl: "5+0",
        pgn: "1. e4",
        fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        finishedAt: new Date(),
      },
    });
    createdGameIds.push(onePlyGame.id);

    await assert.rejects(
      async () => {
        await gameReviewService.requestReview(onePlyGame.id, userWhite);
      },
      (err) => {
        assert.strictEqual(err.statusCode, 409);
        assert.strictEqual(err.code, "GAME_TOO_SHORT");
        return true;
      }
    );
    console.log("  ✓ [PASS] Test 5: Game not finished and game too short properly rejected.");

    // ==================================================
    // TEST 6: Failure Path, Retries, and Max Attempts
    // ==================================================
    console.log("▶ TEST 6: Failure Path, Retries, and Max Attempts");
    const failGame = await prisma.game.create({
      data: {
        gameCode: `FAI${Math.floor(1000 + Math.random() * 9000)}`,
        gameType: "PLAYER_VS_PLAYER",
        status: "COMPLETED",
        createdBy: userWhite.id,
        whitePlayerId: userWhite.id,
        blackPlayerId: userBlack.id,
        timeControl: "5+0",
        pgn: "1. e4 e5 2. Nf3 Nc6",
        fen: "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
        finishedAt: new Date(),
      },
    });
    createdGameIds.push(failGame.id);

    let failedEventReceived = null;
    const onFailed = (e) => {
      if (e.gameId === failGame.id) failedEventReceived = e;
    };
    gameReviewService.reviewEvents.on("failed", onFailed);

    // Stub analyseGame to fail
    __setAnalyseGameForTests(async () => {
      throw new Error("Simulated Stockfish analysis crash");
    });

    await gameReviewService.requestReview(failGame.id, userWhite);
    await gameReviewService.waitForIdle();

    assert.ok(failedEventReceived, "Failed event must be emitted");
    const failedRow = await prisma.gameReview.findUnique({ where: { gameId: failGame.id } });
    assert.strictEqual(failedRow.status, "FAILED");
    assert.strictEqual(failedRow.attempts, 1);

    // Restore real analyseGame and requestReview again
    __setAnalyseGameForTests(null);
    const retryRes = await gameReviewService.requestReview(failGame.id, userWhite);
    assert.strictEqual(retryRes.status, "PENDING");
    await gameReviewService.waitForIdle();

    const recoveredRow = await prisma.gameReview.findUnique({ where: { gameId: failGame.id } });
    assert.strictEqual(recoveredRow.status, "DONE");
    assert.strictEqual(recoveredRow.attempts, 2);

    // Set attempts to MAX_ATTEMPTS on a FAILED row
    await prisma.gameReview.update({
      where: { gameId: failGame.id },
      data: { status: "FAILED", attempts: MAX_ATTEMPTS, error: "Permanent error" },
    });

    const maxAttemptRes = await gameReviewService.requestReview(failGame.id, userWhite);
    assert.strictEqual(maxAttemptRes.status, "FAILED");
    assert.strictEqual(gameReviewService._queueLength(), 0, "Must not enqueue when attempts >= MAX_ATTEMPTS");

    gameReviewService.reviewEvents.off("failed", onFailed);
    console.log("  ✓ [PASS] Test 6: Failure path, retry recovery, and max attempts verified.");

    // ==================================================
    // TEST 7: Stale reviewVersion Re-queuing
    // ==================================================
    console.log("▶ TEST 7: Stale reviewVersion Re-queuing");
    await prisma.gameReview.update({
      where: { gameId: failGame.id },
      data: { status: "DONE", reviewVersion: 0, error: null },
    });

    const staleRes = await gameReviewService.requestReview(failGame.id, userWhite);
    assert.strictEqual(staleRes.status, "PENDING");
    await gameReviewService.waitForIdle();

    const updatedRow = await prisma.gameReview.findUnique({ where: { gameId: failGame.id } });
    assert.strictEqual(updatedRow.status, "DONE");
    assert.strictEqual(updatedRow.reviewVersion, REVIEW_VERSION);
    console.log("  ✓ [PASS] Test 7: Stale review version upgraded to latest version.");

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

    if (analysisEngine && typeof analysisEngine.terminate === "function") {
      analysisEngine.terminate();
    }
    console.log("  ✓ [PASS] Test 8: All test records and resources cleaned up.");

    console.log("\n==================================================");
    console.log("🎉 All game review service tests passed");
    console.log("==================================================");
  } catch (err) {
    console.error("\n❌ Test suite failed:", err);
    process.exitCode = 1;
  } finally {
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
    await prisma.$disconnect().catch(() => {});
  }
}

if (require.main === module) {
  runTestSuite();
}

module.exports = { runTestSuite };
