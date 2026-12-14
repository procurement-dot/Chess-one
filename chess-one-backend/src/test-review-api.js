const assert = require("assert");
const { server, io } = require("./server");
const prisma = require("./config/database");
const { generateToken } = require("./utils/jwt");
const gameReviewService = require("./services/review/game-review.service");
const analysisEngine = require("./services/analysis-engine.service");
const userStore = require("./store/user.store");

// In-memory store fallback used if remote PostgreSQL is unreachable/paused
let useMockStore = false;
const mockDb = {
  users: new Map(),
  games: new Map(),
  reviews: new Map(),
  nextId: 9300,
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
      const game = { id, moves: data.moves || [], ...data };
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
    count: async ({ where }) => {
      let count = 0;
      for (const r of mockDb.reviews.values()) {
        if (where.requestedById !== undefined && r.requestedById !== where.requestedById) continue;
        if (where.status?.in && !where.status.in.includes(r.status)) continue;
        count++;
      }
      return count;
    },
    findFirst: async ({ where }) => {
      for (const r of mockDb.reviews.values()) {
        if (where.gameId !== undefined && r.gameId !== where.gameId) continue;
        if (where.game?.gameCode !== undefined) {
          const g = mockDb.games.get(r.gameId);
          if (!g || g.gameCode !== where.gameCode) continue;
        }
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runReviewApiTests() {
  console.log("==================================================");
  console.log("🌐 Testing Game Review HTTP API Routes");
  console.log("==================================================\n");

  // Check DB connectivity
  try {
    await prisma.$connect();
    await prisma.user.findFirst();
    console.log("✓ Live PostgreSQL connection active");
  } catch (err) {
    console.log("⚠️  Live DB unavailable; enabling transparent in-memory test store.");
    useMockStore = true;
    setupMockPrismaIfNeeded();
  }

  // 1. Start HTTP server on port 0 (ephemeral)
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const baseUrl = `http://localhost:${port}`;
  console.log(`✓ Test server running on ${baseUrl}`);

  const createdUserIds = [];
  const createdGameIds = [];

  try {
    // 2. Create test users: White, Black, Outsider, Admin
    const whiteUser = await prisma.user.create({
      data: {
        name: "API White",
        email: `white-api-${Date.now()}@review-test.local`,
        role: "STUDENT",
        rating: 1500,
      },
    });
    createdUserIds.push(whiteUser.id);
    userStore.upsertUser(whiteUser);

    const blackUser = await prisma.user.create({
      data: {
        name: "API Black",
        email: `black-api-${Date.now()}@review-test.local`,
        role: "STUDENT",
        rating: 1450,
      },
    });
    createdUserIds.push(blackUser.id);
    userStore.upsertUser(blackUser);

    const outsiderUser = await prisma.user.create({
      data: {
        name: "API Outsider",
        email: `outsider-api-${Date.now()}@review-test.local`,
        role: "STUDENT",
        rating: 1200,
      },
    });
    createdUserIds.push(outsiderUser.id);
    userStore.upsertUser(outsiderUser);

    const adminUser = await prisma.user.create({
      data: {
        name: "API Admin",
        email: `admin-api-${Date.now()}@review-test.local`,
        role: "ADMIN",
        rating: 2000,
      },
    });
    createdUserIds.push(adminUser.id);
    userStore.upsertUser(adminUser);

    const whiteToken = generateToken(whiteUser);
    const blackToken = generateToken(blackUser);
    const outsiderToken = generateToken(outsiderUser);
    const adminToken = generateToken(adminUser);

    // 3. Create test games
    // Game A: COMPLETED PvP with Scholar's Mate (7 plies)
    const scholarsGame = await prisma.game.create({
      data: {
        gameCode: `SCH${Math.floor(1000 + Math.random() * 9000)}`,
        gameType: "PLAYER_VS_PLAYER",
        status: "COMPLETED",
        createdBy: whiteUser.id,
        whitePlayerId: whiteUser.id,
        blackPlayerId: blackUser.id,
        timeControl: "5+0",
        pgn: "1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7#",
        fen: "r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4",
        finishedAt: new Date(),
      },
    });
    createdGameIds.push(scholarsGame.id);

    // Game B: ACTIVE game (not completed)
    const activeGame = await prisma.game.create({
      data: {
        gameCode: `ACT${Math.floor(1000 + Math.random() * 9000)}`,
        gameType: "PLAYER_VS_PLAYER",
        status: "ACTIVE",
        createdBy: whiteUser.id,
        whitePlayerId: whiteUser.id,
        blackPlayerId: blackUser.id,
        timeControl: "5+0",
        pgn: "1. e4",
        fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
      },
    });
    createdGameIds.push(activeGame.id);

    // Game C: COMPLETED with only 1 ply (too short)
    const shortGame = await prisma.game.create({
      data: {
        gameCode: `SHT${Math.floor(1000 + Math.random() * 9000)}`,
        gameType: "PLAYER_VS_PLAYER",
        status: "COMPLETED",
        createdBy: whiteUser.id,
        whitePlayerId: whiteUser.id,
        blackPlayerId: blackUser.id,
        timeControl: "5+0",
        pgn: "1. e4",
        fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
        finishedAt: new Date(),
      },
    });
    createdGameIds.push(shortGame.id);

    // Game D: Body ignored test game (COMPLETED Scholar's Mate)
    const bodyIgnoredGame = await prisma.game.create({
      data: {
        gameCode: `BDY${Math.floor(1000 + Math.random() * 9000)}`,
        gameType: "PLAYER_VS_PLAYER",
        status: "COMPLETED",
        createdBy: whiteUser.id,
        whitePlayerId: whiteUser.id,
        blackPlayerId: blackUser.id,
        timeControl: "5+0",
        pgn: "1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7#",
        fen: "r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4",
        finishedAt: new Date(),
      },
    });
    createdGameIds.push(bodyIgnoredGame.id);

    // Extra games for rate limiting test (4 completed games)
    const rateGames = [];
    for (let i = 1; i <= 4; i++) {
      const g = await prisma.game.create({
        data: {
          gameCode: `RAT${i}${Math.floor(1000 + Math.random() * 9000)}`,
          gameType: "PLAYER_VS_PLAYER",
          status: "COMPLETED",
          createdBy: whiteUser.id,
          whitePlayerId: whiteUser.id,
          blackPlayerId: blackUser.id,
          timeControl: "5+0",
          pgn: "1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7#",
          fen: "r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4",
          finishedAt: new Date(),
        },
      });
      createdGameIds.push(g.id);
      rateGames.push(g);
    }

    console.log("✓ Test users, games, and tokens initialized.\n");

    // ==================================================
    // TEST 1: Unauthenticated Requests (401)
    // ==================================================
    console.log("▶ TEST 1: Authentication Requirement (401)");
    const noAuthPost = await fetch(`${baseUrl}/api/games/${scholarsGame.id}/review`, {
      method: "POST",
    });
    assert.strictEqual(noAuthPost.status, 401, "POST without auth should return 401");

    const noAuthGet = await fetch(`${baseUrl}/api/games/${scholarsGame.id}/review`, {
      method: "GET",
    });
    assert.strictEqual(noAuthGet.status, 401, "GET without auth should return 401");
    console.log("  ✓ [PASS] Test 1: Unauthenticated requests rejected with 401.");

    // ==================================================
    // TEST 2: GET before any review requested (404)
    // ==================================================
    console.log("▶ TEST 2: GET before Request (404 REVIEW_NOT_FOUND)");
    const getBeforeReq = await fetch(`${baseUrl}/api/games/${scholarsGame.id}/review`, {
      method: "GET",
      headers: { Authorization: `Bearer ${whiteToken}` },
    });
    assert.strictEqual(getBeforeReq.status, 404, "GET before request should return 404");
    const getBeforeBody = await getBeforeReq.json();
    assert.strictEqual(getBeforeBody.error?.code, "REVIEW_NOT_FOUND");
    console.log("  ✓ [PASS] Test 2: GET before request returns 404 REVIEW_NOT_FOUND.");

    // ==================================================
    // TEST 3: White POST (202 Accepted, idempotent duplicate)
    // ==================================================
    console.log("▶ TEST 3: POST Review Request (202 Accepted & Deduplication)");
    const postRes1 = await fetch(`${baseUrl}/api/games/${scholarsGame.id}/review`, {
      method: "POST",
      headers: { Authorization: `Bearer ${whiteToken}` },
    });
    assert.strictEqual(postRes1.status, 202, "Initial POST should return 202 Accepted");
    const postBody1 = await postRes1.json();
    const data1 = postBody1.data || postBody1;
    assert.ok(["PENDING", "RUNNING"].includes(data1.status), "Status must be PENDING or RUNNING");
    assert.strictEqual(data1.gameId, scholarsGame.id);

    // Second POST immediately
    const postRes2 = await fetch(`${baseUrl}/api/games/${scholarsGame.id}/review`, {
      method: "POST",
      headers: { Authorization: `Bearer ${whiteToken}` },
    });
    assert.strictEqual(postRes2.status, 202, "Second POST should also return 202");

    // Verify only ONE review row exists
    let reviewCount = 0;
    if (useMockStore) {
      for (const r of mockDb.reviews.values()) {
        if (r.gameId === scholarsGame.id) reviewCount++;
      }
    } else {
      reviewCount = await prisma.gameReview.count({ where: { gameId: scholarsGame.id } });
    }
    assert.strictEqual(reviewCount, 1, "Only 1 GameReview row should exist");
    console.log("  ✓ [PASS] Test 3: POST returns 202 and deduplicates without duplicate rows.");

    // ==================================================
    // TEST 4: Poll GET until status DONE
    // ==================================================
    console.log("▶ TEST 4: Polling GET until status DONE");
    let donePayload = null;
    let cacheControlHeader = null;
    const startTime = Date.now();
    const maxPollMs = 120000;

    while (Date.now() - startTime < maxPollMs) {
      const getRes = await fetch(`${baseUrl}/api/games/${scholarsGame.id}/review`, {
        method: "GET",
        headers: { Authorization: `Bearer ${whiteToken}` },
      });
      assert.strictEqual(getRes.status, 200, "Polling GET must return 200");
      const body = await getRes.json();
      const reviewData = body.data || body;
      cacheControlHeader = getRes.headers.get("cache-control");

      if (reviewData.status === "DONE") {
        donePayload = reviewData;
        break;
      }
      // While pending/running, Cache-Control should be no-store
      assert.ok(
        cacheControlHeader && cacheControlHeader.includes("no-store"),
        "Pending/running must have Cache-Control: no-store"
      );
      await sleep(1000);
    }

    assert.ok(donePayload, "Review should have completed within 120s");
    assert.strictEqual(donePayload.status, "DONE");
    assert.ok(donePayload.review, "Completed review must contain review object");
    assert.strictEqual(donePayload.review.moves.length, 7, "Scholar's mate must have 7 plies");

    // Move 6: Black played Nf6 (blunder allowing checkmate)
    const nf6Move = donePayload.review.moves.find((m) => m.san === "Nf6" && m.color === "b");
    assert.ok(nf6Move, "Nf6 move must exist in review");
    assert.strictEqual(nf6Move.label, "BLUNDER", "Nf6 allowing checkmate must be classified as BLUNDER");

    // White should have higher accuracy than Black
    assert.ok(
      donePayload.review.accuracyWhite > donePayload.review.accuracyBlack,
      `White accuracy (${donePayload.review.accuracyWhite}) should exceed Black (${donePayload.review.accuracyBlack})`
    );

    // Coach summary non-empty
    assert.ok(donePayload.review.coach?.summary, "coach.summary must be non-empty");

    // Cache-Control header contains private
    assert.ok(
      cacheControlHeader && cacheControlHeader.includes("private"),
      `Cache-Control header (${cacheControlHeader}) must contain 'private'`
    );
    console.log("  ✓ [PASS] Test 4: Full review completed (7 plies, Nf6 blunder, accurate stats, cache headers).");

    // ==================================================
    // TEST 5: POST again after DONE (200 with status DONE)
    // ==================================================
    console.log("▶ TEST 5: POST after DONE (Instant 200)");
    const postDoneRes = await fetch(`${baseUrl}/api/games/${scholarsGame.id}/review`, {
      method: "POST",
      headers: { Authorization: `Bearer ${whiteToken}` },
    });
    assert.strictEqual(postDoneRes.status, 200, "POST on completed review should return 200");
    const postDoneBody = await postDoneRes.json();
    const postDoneData = postDoneBody.data || postDoneBody;
    assert.strictEqual(postDoneData.status, "DONE");
    console.log("  ✓ [PASS] Test 5: Re-requesting completed review returns 200 DONE instantly.");

    // ==================================================
    // TEST 6: Authorization & Role Access
    // ==================================================
    console.log("▶ TEST 6: Authorization (Black, Outsider, Admin)");
    // Black (opponent) GET -> 200
    const blackGet = await fetch(`${baseUrl}/api/games/${scholarsGame.id}/review`, {
      method: "GET",
      headers: { Authorization: `Bearer ${blackToken}` },
    });
    assert.strictEqual(blackGet.status, 200, "Black player must be able to view review");

    // Outsider GET -> 403
    const outsiderGet = await fetch(`${baseUrl}/api/games/${scholarsGame.id}/review`, {
      method: "GET",
      headers: { Authorization: `Bearer ${outsiderToken}` },
    });
    assert.strictEqual(outsiderGet.status, 403, "Outsider GET should be 403");
    const outsiderGetBody = await outsiderGet.json();
    assert.strictEqual(outsiderGetBody.error?.code, "FORBIDDEN");

    // Outsider POST -> 403
    const outsiderPost = await fetch(`${baseUrl}/api/games/${scholarsGame.id}/review`, {
      method: "POST",
      headers: { Authorization: `Bearer ${outsiderToken}` },
    });
    assert.strictEqual(outsiderPost.status, 403, "Outsider POST should be 403");
    const outsiderPostBody = await outsiderPost.json();
    assert.strictEqual(outsiderPostBody.error?.code, "FORBIDDEN");

    // Admin GET -> 200
    const adminGet = await fetch(`${baseUrl}/api/games/${scholarsGame.id}/review`, {
      method: "GET",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(adminGet.status, 200, "Admin must be allowed to view any review");
    console.log("  ✓ [PASS] Test 6: Permissions verified: Black 200, Outsider 403, Admin 200.");

    // ==================================================
    // TEST 7: Game Status / Length / Code Routing (409, 404)
    // ==================================================
    console.log("▶ TEST 7: Status & Game Code Addressing");
    // Active game -> 409 GAME_NOT_FINISHED
    const activeRes = await fetch(`${baseUrl}/api/games/${activeGame.id}/review`, {
      method: "POST",
      headers: { Authorization: `Bearer ${whiteToken}` },
    });
    assert.strictEqual(activeRes.status, 409);
    const activeBody = await activeRes.json();
    assert.strictEqual(activeBody.error?.code, "GAME_NOT_FINISHED");

    // Short game -> 409 GAME_TOO_SHORT
    const shortRes = await fetch(`${baseUrl}/api/games/${shortGame.id}/review`, {
      method: "POST",
      headers: { Authorization: `Bearer ${whiteToken}` },
    });
    assert.strictEqual(shortRes.status, 409);
    const shortBody = await shortRes.json();
    assert.strictEqual(shortBody.error?.code, "GAME_TOO_SHORT");

    // Non-existent game -> 404 GAME_NOT_FOUND
    const notFoundRes = await fetch(`${baseUrl}/api/games/999999/review`, {
      method: "POST",
      headers: { Authorization: `Bearer ${whiteToken}` },
    });
    assert.strictEqual(notFoundRes.status, 404);
    const notFoundBody = await notFoundRes.json();
    assert.strictEqual(notFoundBody.error?.code, "GAME_NOT_FOUND");

    // Addressed by gameCode instead of id
    const codeGet = await fetch(`${baseUrl}/api/games/${scholarsGame.gameCode}/review`, {
      method: "GET",
      headers: { Authorization: `Bearer ${whiteToken}` },
    });
    assert.strictEqual(codeGet.status, 200);
    const codeGetData = (await codeGet.json()).data || (await codeGet.json());
    assert.strictEqual(codeGetData.gameId, scholarsGame.id);

    const codePost = await fetch(`${baseUrl}/api/games/${scholarsGame.gameCode}/review`, {
      method: "POST",
      headers: { Authorization: `Bearer ${whiteToken}` },
    });
    assert.strictEqual(codePost.status, 200);
    console.log("  ✓ [PASS] Test 7: Validation rules (409, 404) and gameCode addressing verified.");

    // ==================================================
    // TEST 8: Body Ignored (moves loaded strictly from DB)
    // ==================================================
    console.log("▶ TEST 8: Request Body Ignored");
    const fakeBodyPost = await fetch(`${baseUrl}/api/games/${bodyIgnoredGame.id}/review`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${whiteToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ moves: ["a4", "a5", "h4", "h5"] }),
    });
    assert.strictEqual(fakeBodyPost.status, 202);

    // Wait until bodyIgnoredGame finishes
    let bodyIgnoredReview = null;
    const bodyPollStart = Date.now();
    while (Date.now() - bodyPollStart < 60000) {
      const gRes = await fetch(`${baseUrl}/api/games/${bodyIgnoredGame.id}/review`, {
        method: "GET",
        headers: { Authorization: `Bearer ${whiteToken}` },
      });
      const gBody = await gRes.json();
      const d = gBody.data || gBody;
      if (d.status === "DONE") {
        bodyIgnoredReview = d;
        break;
      }
      await sleep(1000);
    }
    assert.ok(bodyIgnoredReview, "Body ignored review should complete");
    assert.strictEqual(bodyIgnoredReview.review.moves.length, 7);
    assert.strictEqual(bodyIgnoredReview.review.moves[0].san, "e4", "First move must be DB move e4, not a4");
    console.log("  ✓ [PASS] Test 8: Request body ignored; review accurately generated from database.");

    // ==================================================
    // TEST 9: Abuse Guard & Rate Limiting (429)
    // ==================================================
    console.log("▶ TEST 9: Abuse Guard Rate Limiting (429 TOO_MANY_REVIEWS)");
    // Rapidly request 3 games concurrently
    const [r1, r2, r3] = await Promise.all([
      fetch(`${baseUrl}/api/games/${rateGames[0].id}/review`, {
        method: "POST",
        headers: { Authorization: `Bearer ${whiteToken}` },
      }),
      fetch(`${baseUrl}/api/games/${rateGames[1].id}/review`, {
        method: "POST",
        headers: { Authorization: `Bearer ${whiteToken}` },
      }),
      fetch(`${baseUrl}/api/games/${rateGames[2].id}/review`, {
        method: "POST",
        headers: { Authorization: `Bearer ${whiteToken}` },
      }),
    ]);
    assert.strictEqual(r1.status, 202);
    assert.strictEqual(r2.status, 202);
    assert.strictEqual(r3.status, 202);

    // 4th request from same non-admin user must return 429
    const r4User = await fetch(`${baseUrl}/api/games/${rateGames[3].id}/review`, {
      method: "POST",
      headers: { Authorization: `Bearer ${whiteToken}` },
    });
    assert.strictEqual(r4User.status, 429, "4th active review request must return 429");
    const r4UserBody = await r4User.json();
    assert.strictEqual(r4UserBody.error?.code, "TOO_MANY_REVIEWS");

    // Same 4th request from ADMIN must succeed (202)
    const r4Admin = await fetch(`${baseUrl}/api/games/${rateGames[3].id}/review`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(r4Admin.status, 202, "Admin should be exempt from active review rate limit");
    console.log("  ✓ [PASS] Test 9: Abuse guard: 3 active allowed, 4th rejected with 429; admin exempt.");

    // ==================================================
    // TEST 10: Teardown & Resource Cleanup
    // ==================================================
    console.log("▶ TEST 10: Teardown & Resource Cleanup");
    await gameReviewService.waitForIdle();
    await analysisEngine.terminate();

    // Clean up created records
    for (const gid of createdGameIds) {
      try {
        await prisma.game.delete({ where: { id: gid } });
      } catch {}
    }
    for (const uid of createdUserIds) {
      try {
        await prisma.user.delete({ where: { id: uid } });
      } catch {}
    }

    if (io) io.close();
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
    console.log("  ✓ [PASS] Test 10: Queue idle, engine terminated, server closed, database disconnected.");

    console.log("\n==================================================");
    console.log("🎉 All review API tests passed");
    console.log("==================================================");

    // Save one sample DONE response for final submission
    const trimmedMovesDone = {
      ...donePayload,
      review: {
        ...donePayload.review,
        moves: donePayload.review.moves.slice(0, 2),
      },
    };
    console.log("\nSAMPLE_DONE_JSON_START");
    console.log(JSON.stringify(trimmedMovesDone, null, 2));
    console.log("SAMPLE_DONE_JSON_END\n");

    process.exit(0);
  } catch (err) {
    console.error("\n❌ Review API Test Failed:", err);
    try {
      await gameReviewService.waitForIdle();
      await analysisEngine.terminate();
      for (const gid of createdGameIds) {
        await prisma.gameReview.delete({ where: { gameId: gid } }).catch(() => {});
        await prisma.game.delete({ where: { id: gid } }).catch(() => {});
      }
      for (const uid of createdUserIds) {
        await prisma.user.delete({ where: { id: uid } }).catch(() => {});
      }
      if (io) io.close();
      await new Promise((resolve) => server.close(resolve));
      await prisma.$disconnect();
    } catch {}
    process.exit(1);
  }
}

runReviewApiTests();
