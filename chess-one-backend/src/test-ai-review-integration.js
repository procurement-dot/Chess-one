/**
 * @file test-ai-review-integration.js
 * End-to-end integration test suite for legacy AI Review endpoint backed by GameReview queue.
 */

const assert = require("assert");
const { server, io } = require("./server");
const prisma = require("./config/database");
const { generateToken } = require("./utils/jwt");
const gameReviewService = require("./services/review/game-review.service");
const analysisEngine = require("./services/analysis-engine.service");
const userStore = require("./store/user.store");

let useMockStore = false;
const mockDb = {
  users: new Map(),
  games: new Map(),
  reviews: new Map(),
  nextId: 9800,
};

function setupMockPrismaIfNeeded() {
  if (!useMockStore) return;

  prisma.user = {
    create: async ({ data }) => {
      const id = mockDb.nextId++;
      const user = { id, rating: 1200, ...data };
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
    },
  };
}

async function runTests() {
  console.log("==================================================");
  console.log("🎯 Testing Legacy AI Review Endpoint Integration");
  console.log("==================================================\n");

  const initialDoneCount = gameReviewService.reviewEvents.listenerCount("done");
  const initialFailedCount = gameReviewService.reviewEvents.listenerCount("failed");

  try {
    await prisma.$connect();
    await prisma.user.findFirst();
    console.log("✓ Live database connected");
  } catch {
    console.log("⚠️ Live database unavailable; using in-memory store for integration test");
    useMockStore = true;
    setupMockPrismaIfNeeded();
  }

  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const baseUrl = `http://localhost:${port}`;
  console.log(`✓ Test server running on ${baseUrl}`);

  const createdUserIds = [];
  const createdGameIds = [];

  try {
    // Set up users
    const whiteUser = await prisma.user.create({
      data: {
        name: "Legacy White",
        email: `legacy-white-${Date.now()}@review-test.local`,
        role: "STUDENT",
        rating: 1500,
      },
    });
    createdUserIds.push(whiteUser.id);
    userStore.upsertUser(whiteUser);

    const blackUser = await prisma.user.create({
      data: {
        name: "Legacy Black",
        email: `legacy-black-${Date.now()}@review-test.local`,
        role: "STUDENT",
        rating: 1400,
      },
    });
    createdUserIds.push(blackUser.id);
    userStore.upsertUser(blackUser);

    const outsiderUser = await prisma.user.create({
      data: {
        name: "Legacy Outsider",
        email: `legacy-outsider-${Date.now()}@review-test.local`,
        role: "STUDENT",
        rating: 1200,
      },
    });
    createdUserIds.push(outsiderUser.id);
    userStore.upsertUser(outsiderUser);

    const whiteToken = generateToken(whiteUser);
    const outsiderToken = generateToken(outsiderUser);

    // Completed Scholar's Mate PvP game
    const completedGame = await prisma.game.create({
      data: {
        gameCode: `COMPL-${Math.floor(1000 + Math.random() * 9000)}`,
        status: "COMPLETED",
        gameType: "PLAYER_VS_PLAYER",
        whitePlayerId: whiteUser.id,
        blackPlayerId: blackUser.id,
        createdBy: whiteUser.id,
        pgn: "1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7#",
        fen: "r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4",
        moves: {
          create: [
            { moveNumber: 1, color: "WHITE", from: "e2", to: "e4", san: "e4", fenAfter: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1" },
            { moveNumber: 1, color: "BLACK", from: "e7", to: "e5", san: "e5", fenAfter: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2" },
            { moveNumber: 2, color: "WHITE", from: "f1", to: "c4", san: "Bc4", fenAfter: "rnbqkbnr/pppp1ppp/8/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR b KQkq - 1 2" },
            { moveNumber: 2, color: "BLACK", from: "b8", to: "c6", san: "Nc6", fenAfter: "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 2 3" },
            { moveNumber: 3, color: "WHITE", from: "d1", to: "h5", san: "Qh5", fenAfter: "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3" },
            { moveNumber: 3, color: "BLACK", from: "g8", to: "f6", san: "Nf6", fenAfter: "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4" },
            { moveNumber: 4, color: "WHITE", from: "h5", to: "f7", san: "Qxf7#", fenAfter: "r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4" },
          ],
        },
        finishedAt: new Date(),
      },
    });
    createdGameIds.push(completedGame.id);

    // Active Game
    const activeGame = await prisma.game.create({
      data: {
        gameCode: `ACTV-${Math.floor(1000 + Math.random() * 9000)}`,
        status: "ACTIVE",
        gameType: "PLAYER_VS_PLAYER",
        whitePlayerId: whiteUser.id,
        blackPlayerId: blackUser.id,
        createdBy: whiteUser.id,
        timeControl: "5+0",
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      },
    });
    createdGameIds.push(activeGame.id);

    // -------------------------------------------------------------------------
    // Test 1: No token POST -> 401; GET -> 404 (route is POST-only)
    // -------------------------------------------------------------------------
    console.log("▶ Test 1: Route auth & method constraints");
    const noAuthRes = await fetch(`${baseUrl}/api/games/${completedGame.id}/ai-review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.strictEqual(noAuthRes.status, 401, "Expected 401 Unauthorized without token");

    const getRes = await fetch(`${baseUrl}/api/games/${completedGame.id}/ai-review`, {
      method: "GET",
      headers: { Authorization: `Bearer ${whiteToken}` },
    });
    assert.strictEqual(getRes.status, 404, "Expected 404 Not Found for GET on POST-only route");
    console.log("  ✓ Test 1 passed: 401 without token, 404 on GET");

    // -------------------------------------------------------------------------
    // Test 2: White POST -> 200 within timeout; verify legacy payload fields
    // -------------------------------------------------------------------------
    console.log("▶ Test 2: White POST -> 200 with complete legacy shape");
    const t0 = Date.now();
    const reviewRes = await fetch(`${baseUrl}/api/games/${completedGame.id}/ai-review`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${whiteToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    assert.strictEqual(reviewRes.status, 200, `Expected 200 OK, got ${reviewRes.status}`);
    const data = await reviewRes.json();
    assert.strictEqual(data.success, true);
    const body = data.review || data.data?.review || data.data;

    const requiredFields = [
      "summary",
      "verdict",
      "coachRating",
      "accuracyWhite",
      "accuracyBlack",
      "bestMoves",
      "worstMoves",
      "turningPoint",
      "keyTakeaway",
      "moves",
      "counts",
      "evalGraph",
    ];
    for (const f of requiredFields) {
      assert(body[f] !== undefined, `Missing expected legacy field: ${f}`);
    }

    assert(body.accuracyWhite > body.accuracyBlack, "accuracyWhite should be > accuracyBlack");
    const blunder = body.worstMoves.find((m) => m.san === "Nf6");
    assert(blunder, "worstMoves should contain 'Nf6'");
    assert.strictEqual(blunder.title, "Blunder");
    assert(blunder.betterMove, "Nf6 blunder should have betterMove");

    const mate = body.bestMoves.find((m) => m.san === "Qxf7#");
    assert(mate, "bestMoves should contain 'Qxf7#'");
    assert.strictEqual(mate.title, "Decisive Checkmate");
    console.log(`  ✓ Test 2 passed: 200 OK (${Date.now() - t0}ms), all legacy fields verified`);

    // -------------------------------------------------------------------------
    // Test 3: Exactly 1 GameReview row exists, status DONE
    // -------------------------------------------------------------------------
    console.log("▶ Test 3: Exactly 1 GameReview row in database with status DONE");
    const row = await prisma.gameReview.findUnique({ where: { gameId: completedGame.id } });
    assert(row, "GameReview row should exist in DB");
    assert.strictEqual(row.status, "DONE");
    assert(row.accuracyWhite > 0);
    console.log("  ✓ Test 3 passed: GameReview row exists with status DONE");

    // -------------------------------------------------------------------------
    // Test 4: Second POST -> 200 fast (<1s) and identical accuracies from DB
    // -------------------------------------------------------------------------
    console.log("▶ Test 4: Cached second POST -> 200 fast (<1s) with identical data");
    const tFast = Date.now();
    const fastRes = await fetch(`${baseUrl}/api/games/${completedGame.id}/ai-review`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${whiteToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    const fastElapsed = Date.now() - tFast;
    assert.strictEqual(fastRes.status, 200);
    assert(fastElapsed < 1000, `Expected cached response < 1s, got ${fastElapsed}ms`);
    const fastJson = await fastRes.json();
    const fastData = fastJson.review || fastJson.data?.review || fastJson.data;
    assert.strictEqual(fastData.accuracyWhite, body.accuracyWhite);
    assert.strictEqual(fastData.accuracyBlack, body.accuracyBlack);
    console.log(`  ✓ Test 4 passed: Instant cached review in ${fastElapsed}ms`);

    // -------------------------------------------------------------------------
    // Test 5: POST with body { moves: ["a4", "a5"] } -> ignored; matches DB
    // -------------------------------------------------------------------------
    console.log("▶ Test 5: req.body moves ignored; DB authoritative data used");
    const ignoreRes = await fetch(`${baseUrl}/api/games/${completedGame.id}/ai-review`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${whiteToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ moves: ["a4", "a5"] }),
    });
    assert.strictEqual(ignoreRes.status, 200);
    const ignoreJson = await ignoreRes.json();
    const ignoreData = ignoreJson.review || ignoreJson.data?.review || ignoreJson.data;
    assert.strictEqual(ignoreData.accuracyWhite, body.accuracyWhite);
    console.log("  ✓ Test 5 passed: Client-supplied moves ignored");

    // -------------------------------------------------------------------------
    // Test 6: GET /api/games/:id/review returns same accuracies as legacy endpoint
    // -------------------------------------------------------------------------
    console.log("▶ Test 6: GET /api/games/:id/review returns identical accuracies");
    const newApiRes = await fetch(`${baseUrl}/api/games/${completedGame.id}/review`, {
      method: "GET",
      headers: { Authorization: `Bearer ${whiteToken}` },
    });
    assert.strictEqual(newApiRes.status, 200);
    const newApiJson = await newApiRes.json();
    const newReview = newApiJson.review || newApiJson.data?.review;
    assert.strictEqual(newReview.accuracyWhite, body.accuracyWhite);
    assert.strictEqual(newReview.accuracyBlack, body.accuracyBlack);
    console.log("  ✓ Test 6 passed: New and legacy endpoints match accuracies");

    // -------------------------------------------------------------------------
    // Test 7: Outsider -> 403 FORBIDDEN; ACTIVE game -> 409 GAME_NOT_FINISHED
    // -------------------------------------------------------------------------
    console.log("▶ Test 7: Forbidden outsider (403) and active game (409)");
    const outsiderRes = await fetch(`${baseUrl}/api/games/${completedGame.id}/ai-review`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${outsiderToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    assert.strictEqual(outsiderRes.status, 403);

    const activeRes = await fetch(`${baseUrl}/api/games/${activeGame.id}/ai-review`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${whiteToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    assert.strictEqual(activeRes.status, 409);
    console.log("  ✓ Test 7 passed: 403 on outsider, 409 on ACTIVE game");

    // -------------------------------------------------------------------------
    // Test 8: Failure hook on fresh game returns 503 REVIEW_FAILED
    // -------------------------------------------------------------------------
    console.log("▶ Test 8: Failure hook returns 503 REVIEW_FAILED");
    const failGame = await prisma.game.create({
      data: {
        gameCode: `FAIL-${Math.floor(1000 + Math.random() * 9000)}`,
        status: "COMPLETED",
        gameType: "PLAYER_VS_PLAYER",
        whitePlayerId: whiteUser.id,
        blackPlayerId: blackUser.id,
        createdBy: whiteUser.id,
        moves: completedGame.moves,
        finishedAt: new Date(),
      },
    });
    createdGameIds.push(failGame.id);

    gameReviewService.__setAnalyseGameForTests(() => {
      throw new Error("Engine exploded");
    });

    try {
      const failRes = await fetch(`${baseUrl}/api/games/${failGame.id}/ai-review`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${whiteToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      assert.strictEqual(failRes.status, 503);
      const failBody = await failRes.json();
      assert.strictEqual(failBody.error?.code, "REVIEW_FAILED");
    } finally {
      gameReviewService.__setAnalyseGameForTests(null);
    }
    console.log("  ✓ Test 8 passed: 503 REVIEW_FAILED properly surfaced");

    // -------------------------------------------------------------------------
    // Test 9: Listener leak check
    // -------------------------------------------------------------------------
    console.log("▶ Test 9: Listener leak verification");
    const finalDoneCount = gameReviewService.reviewEvents.listenerCount("done");
    const finalFailedCount = gameReviewService.reviewEvents.listenerCount("failed");
    assert.strictEqual(
      finalDoneCount,
      initialDoneCount,
      `Expected ${initialDoneCount} 'done' listeners, found ${finalDoneCount}`
    );
    assert.strictEqual(
      finalFailedCount,
      initialFailedCount,
      `Expected ${initialFailedCount} 'failed' listeners, found ${finalFailedCount}`
    );
    console.log("  ✓ Test 9 passed: Zero listener leaks on reviewEvents");

    console.log("\n==================================================");
    console.log("🎉 All legacy AI review tests passed");
    console.log("==================================================");
  } finally {
    // -------------------------------------------------------------------------
    // Test 10: Teardown
    // -------------------------------------------------------------------------
    await gameReviewService.waitForIdle();
    await analysisEngine.terminate();
    await new Promise((resolve) => server.close(resolve));
    try {
      for (const id of createdGameIds) {
        await prisma.gameReview.delete({ where: { gameId: id } }).catch(() => {});
        await prisma.game.delete({ where: { id } }).catch(() => {});
      }
      for (const id of createdUserIds) {
        await prisma.user.delete({ where: { id } }).catch(() => {});
      }
      await prisma.$disconnect();
    } catch {}
  }
}

runTests().catch((err) => {
  console.error("\n❌ Legacy AI review test failure:", err);
  process.exit(1);
});
