const assert = require("assert");
const { io: ioClient } = require("socket.io-client");
const { server } = require("./server");
const prisma = require("./config/database");
const { emitToUser } = require("./config/socket");
const { generateToken } = require("./utils/jwt");
const gameReviewService = require("./services/review/game-review.service");
const { __setAnalyseGameForTests } = gameReviewService;
const analysisEngine = require("./services/analysis-engine.service");
const userStore = require("./store/user.store");

// In-memory store fallback used if remote PostgreSQL is unreachable/paused
let useMockStore = false;
const mockDb = {
  users: new Map(),
  games: new Map(),
  reviews: new Map(),
  nextId: 9200,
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
    },
  };
}

function waitEvent(socket, eventName, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout waiting for event "${eventName}"`));
    }, timeoutMs);
    socket.once(eventName, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runReviewSocketTests() {
  console.log("==================================================");
  console.log("🔌 Testing Game Review Real-Time Sockets");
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

  // 1. Start HTTP + Socket.IO server on a random free port (0)
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const serverUrl = `http://localhost:${port}`;
  console.log(`✓ Test server running on ${serverUrl}`);

  const createdUserIds = [];
  const createdGameIds = [];
  let clientWhite = null;
  let clientBlack = null;
  let clientOutsider = null;

  try {
    // 2. Create test users (White, Black, Outsider)
    const whiteUser = await prisma.user.create({
      data: {
        name: "Socket White",
        email: `white-socket-${Date.now()}@review-test.local`,
        role: "STUDENT",
        rating: 1500,
      },
    });
    createdUserIds.push(whiteUser.id);
    userStore.upsertUser(whiteUser);

    const blackUser = await prisma.user.create({
      data: {
        name: "Socket Black",
        email: `black-socket-${Date.now()}@review-test.local`,
        role: "STUDENT",
        rating: 1450,
      },
    });
    createdUserIds.push(blackUser.id);
    userStore.upsertUser(blackUser);

    const outsiderUser = await prisma.user.create({
      data: {
        name: "Socket Outsider",
        email: `outsider-socket-${Date.now()}@review-test.local`,
        role: "STUDENT",
        rating: 1200,
      },
    });
    createdUserIds.push(outsiderUser.id);
    userStore.upsertUser(outsiderUser);

    // Create completed Scholar's mate game
    const scholarsGame = await prisma.game.create({
      data: {
        gameCode: `SOC${Math.floor(1000 + Math.random() * 9000)}`,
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

    // 3. Connect Socket.IO clients for White, Black, and Outsider
    const whiteToken = generateToken(whiteUser);
    const blackToken = generateToken(blackUser);
    const outsiderToken = generateToken(outsiderUser);

    clientWhite = ioClient(serverUrl, {
      auth: { token: whiteToken },
      transports: ["websocket"],
      reconnection: false,
    });
    clientBlack = ioClient(serverUrl, {
      auth: { token: blackToken },
      transports: ["websocket"],
      reconnection: false,
    });
    clientOutsider = ioClient(serverUrl, {
      auth: { token: outsiderToken },
      transports: ["websocket"],
      reconnection: false,
    });

    await Promise.all([
      waitEvent(clientWhite, "connect"),
      waitEvent(clientBlack, "connect"),
      waitEvent(clientOutsider, "connect"),
    ]);
    console.log("✓ Sockets connected and authenticated for White, Black, and Outsider");

    // ==================================================
    // TEST 1: Real-time progress and done events
    // ==================================================
    console.log("▶ TEST 1: Real-time Progress & Done Event Delivery");
    const whiteProgress = [];
    const blackProgress = [];
    const outsiderProgress = [];
    const whiteDone = [];
    const blackDone = [];
    const outsiderDone = [];

    clientWhite.on("review:progress", (d) => whiteProgress.push(d));
    clientBlack.on("review:progress", (d) => blackProgress.push(d));
    clientOutsider.on("review:progress", (d) => outsiderProgress.push(d));

    clientWhite.on("review:done", (d) => whiteDone.push(d));
    clientBlack.on("review:done", (d) => blackDone.push(d));
    clientOutsider.on("review:done", (d) => outsiderDone.push(d));

    // Request review
    await gameReviewService.requestReview(scholarsGame.id, whiteUser);
    await gameReviewService.waitForIdle();
    await sleep(150); // Allow socket message queue to drain

    assert.ok(whiteProgress.length > 0, "White must receive progress events");
    assert.ok(blackProgress.length > 0, "Black must receive progress events");
    assert.strictEqual(outsiderProgress.length, 0, "Outsider must receive no progress events");

    // Progress values are increasing and end at 100
    assert.strictEqual(whiteProgress[whiteProgress.length - 1].progress, 100);
    assert.strictEqual(blackProgress[blackProgress.length - 1].progress, 100);

    for (let i = 1; i < whiteProgress.length; i++) {
      assert.ok(
        whiteProgress[i].progress >= whiteProgress[i - 1].progress,
        "White progress must be non-decreasing"
      );
    }

    // Exactly one done event for White and Black
    assert.strictEqual(whiteDone.length, 1, "White should receive exactly one review:done");
    assert.strictEqual(blackDone.length, 1, "Black should receive exactly one review:done");
    assert.strictEqual(outsiderDone.length, 0, "Outsider should receive no review:done");
    assert.strictEqual(whiteDone[0].gameId, scholarsGame.id);
    assert.strictEqual(blackDone[0].gameId, scholarsGame.id);
    console.log(`  ✓ White received ${whiteProgress.length} progress events and 1 done event`);
    console.log(`  ✓ Black received ${blackProgress.length} progress events and 1 done event`);
    console.log("  ✓ Outsider received 0 events (privacy verified)");
    console.log("  ✓ [PASS] Test 1: Real-time progress and done events verified.");

    // ==================================================
    // TEST 2: "review:status" from White
    // ==================================================
    console.log("▶ TEST 2: 'review:status' Handler for Authenticated Participant");
    const statusRes = await new Promise((resolve) => {
      clientWhite.emit("review:status", { gameId: scholarsGame.id }, (res) => resolve(res));
    });

    assert.strictEqual(statusRes.ok, true);
    assert.strictEqual(statusRes.status, "DONE");
    assert.strictEqual(statusRes.progress, 100);
    assert.strictEqual(statusRes.gameId, scholarsGame.id);
    assert.strictEqual(statusRes.review, undefined, "review payload must not be in socket response");
    assert.strictEqual(statusRes.moves, undefined, "moves must not be in socket response");
    console.log("  ✓ [PASS] Test 2: review:status returned concise status without heavy review data.");

    // ==================================================
    // TEST 3: "review:status" from Outsider (403 FORBIDDEN)
    // ==================================================
    console.log("▶ TEST 3: 'review:status' Access Control (Outsider Forbidden)");
    const outsiderStatusRes = await new Promise((resolve) => {
      clientOutsider.emit("review:status", { gameId: scholarsGame.id }, (res) => resolve(res));
    });

    assert.strictEqual(outsiderStatusRes.ok, false);
    assert.strictEqual(outsiderStatusRes.code, "FORBIDDEN");
    console.log("  ✓ [PASS] Test 3: Outsider denied with FORBIDDEN.");

    // ==================================================
    // TEST 4: "review:status" from Unauthenticated Socket
    // ==================================================
    console.log("▶ TEST 4: 'review:status' from Anonymous Socket");
    const clientAnon = ioClient(serverUrl, {
      transports: ["websocket"],
      reconnection: false,
    });
    await waitEvent(clientAnon, "connect");

    const anonRes = await new Promise((resolve) => {
      clientAnon.emit("review:status", { gameId: scholarsGame.id }, (res) => resolve(res));
    });

    assert.strictEqual(anonRes.ok, false);
    assert.strictEqual(anonRes.code, "UNAUTHORIZED");
    clientAnon.disconnect();
    console.log("  ✓ [PASS] Test 4: Anonymous socket rejected with UNAUTHORIZED.");

    // ==================================================
    // TEST 5: Failure path emits "review:failed"
    // ==================================================
    console.log("▶ TEST 5: Failure Path Real-time Delivery ('review:failed')");
    const failGame = await prisma.game.create({
      data: {
        gameCode: `ERR${Math.floor(1000 + Math.random() * 9000)}`,
        gameType: "PLAYER_VS_PLAYER",
        status: "COMPLETED",
        createdBy: whiteUser.id,
        whitePlayerId: whiteUser.id,
        blackPlayerId: blackUser.id,
        timeControl: "5+0",
        pgn: "1. e4 e5",
        fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
        finishedAt: new Date(),
      },
    });
    createdGameIds.push(failGame.id);

    const whiteFailed = [];
    const blackFailed = [];
    clientWhite.on("review:failed", (d) => {
      if (d.gameId === failGame.id) whiteFailed.push(d);
    });
    clientBlack.on("review:failed", (d) => {
      if (d.gameId === failGame.id) blackFailed.push(d);
    });

    // Make analysis throw
    __setAnalyseGameForTests(async () => {
      throw new Error("Simulated Stockfish review engine fault");
    });

    await gameReviewService.requestReview(failGame.id, whiteUser);
    await gameReviewService.waitForIdle();
    await sleep(150);

    // Restore real analysis function
    __setAnalyseGameForTests(null);

    assert.strictEqual(whiteFailed.length, 1, "White should receive exactly one review:failed");
    assert.strictEqual(blackFailed.length, 1, "Black should receive exactly one review:failed");
    assert.strictEqual(whiteFailed[0].gameId, failGame.id);
    assert.ok(whiteFailed[0].message, "Failed event must include message");
    console.log("  ✓ [PASS] Test 5: review:failed event delivered to both players exactly once.");

    // ==================================================
    // TEST 6: emitToUser Deduplication across Multiple Sockets
    // ==================================================
    console.log("▶ TEST 6: emitToUser Socket Deduplication");
    // Connect second socket for White
    const clientWhite2 = ioClient(serverUrl, {
      auth: { token: whiteToken },
      transports: ["websocket"],
      reconnection: false,
    });
    await waitEvent(clientWhite2, "connect");

    let white1Pings = 0;
    let white2Pings = 0;
    clientWhite.on("test:ping", () => white1Pings++);
    clientWhite2.on("test:ping", () => white2Pings++);

    emitToUser(whiteUser.id, "test:ping", { hello: "world" });
    await sleep(150);

    assert.strictEqual(white1Pings, 1, "Client White socket 1 must receive event exactly once");
    assert.strictEqual(white2Pings, 1, "Client White socket 2 must receive event exactly once");
    clientWhite2.disconnect();
    console.log("  ✓ [PASS] Test 6: emitToUser delivers to multiple sockets with 0 duplicates.");

    // ==================================================
    // TEST 7: Cleanup & Teardown
    // ==================================================
    console.log("▶ TEST 7: Teardown & Resource Cleanup");
    clientWhite.disconnect();
    clientBlack.disconnect();
    clientOutsider.disconnect();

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

    const { getIO } = require("./config/socket");
    const ioInstance = getIO();
    if (ioInstance && typeof ioInstance.close === "function") {
      await new Promise((res) => ioInstance.close(res));
    }

    await new Promise((resolve) => server.close(resolve));
    console.log("  ✓ [PASS] Test 7: Sockets, games, reviews, and test server closed.");

    console.log("\n==================================================");
    console.log("🎉 All review socket tests passed");
    console.log("==================================================");
  } catch (err) {
    console.error("\n❌ Test failed:", err);
    process.exitCode = 1;
  } finally {
    if (clientWhite) clientWhite.disconnect();
    if (clientBlack) clientBlack.disconnect();
    if (clientOutsider) clientOutsider.disconnect();
    for (const gid of createdGameIds) {
      await prisma.gameReview.delete({ where: { gameId: gid } }).catch(() => {});
      await prisma.game.delete({ where: { id: gid } }).catch(() => {});
    }
    for (const uid of createdUserIds) {
      await prisma.user.delete({ where: { id: uid } }).catch(() => {});
    }
    await prisma.$disconnect().catch(() => {});
    process.exit(process.exitCode || 0);
  }
}

if (require.main === module) {
  runReviewSocketTests();
}

module.exports = { runReviewSocketTests };
