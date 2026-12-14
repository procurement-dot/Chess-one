/**
 * @file test-review-security.js
 * Security & authorization checklist verification for both /review and legacy /ai-review routes,
 * plus Socket.IO privacy and error-leakage checks.
 */

const assert = require("assert");
const { io: ioClient } = require("socket.io-client");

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
  nextId: 9400,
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
        if (where?.requestedById !== undefined && r.requestedById !== where.requestedById) continue;
        if (where?.status?.in && !where.status.in.includes(r.status)) continue;
        count++;
      }
      return count;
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

function assertNoSensitiveLeak(bodyText, contextLabel) {
  const lower = String(bodyText || "");
  const forbiddenPatterns = [
    /\bat\s+[\w.<>]+\s+\(/i, // stack frame "at Fn ("
    /Error:\s+/i,
    /\.js:\d+:\d+/i,
    /\bSELECT\s+.*\s+FROM\b/i,
    /\bINSERT\s+INTO\b/i,
    /\bUPDATE\s+.*\s+SET\b/i,
    /\bDELETE\s+FROM\b/i,
    /prisma\./i,
    /PrismaClient/i,
  ];
  for (const pat of forbiddenPatterns) {
    assert.strictEqual(
      pat.test(lower),
      false,
      `Sensitive info (${pat}) leaked in ${contextLabel}: ${lower.slice(0, 300)}`
    );
  }
}

async function runSecurityTests() {
  console.log("==================================================");
  console.log("🔒 Running Game Review Security Checklist Tests");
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
  console.log(`✓ Security test server listening on ${baseUrl}`);

  const createdUserIds = [];
  const createdGameIds = [];
  const socketsToClose = [];

  try {
    // 1. Create users across all roles + a user that will be deleted
    const mkUser = async (name, prefix, role) => {
      const u = await prisma.user.create({
        data: {
          name,
          email: `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1000)}@review-test.local`,
          role,
          rating: 1300,
        },
      });
      createdUserIds.push(u.id);
      userStore.upsertUser(u);
      return u;
    };

    const whitePlayer = await mkUser("Sec White", "sec-white", "STUDENT");
    const blackPlayer = await mkUser("Sec Black", "sec-black", "STUDENT");
    const outsiderStudent = await mkUser("Sec Student", "sec-student", "STUDENT");
    const outsiderCoach = await mkUser("Sec Coach", "sec-coach", "COACH");
    const outsiderOrganiser = await mkUser("Sec Organiser", "sec-organiser", "ORGANISER");
    const adminUser = await mkUser("Sec Admin", "sec-admin", "ADMIN");
    const ghostUser = await mkUser("Sec Deleted", "sec-deleted", "STUDENT");

    const whiteToken = generateToken(whitePlayer);
    const outsiderStudentToken = generateToken(outsiderStudent);
    const outsiderCoachToken = generateToken(outsiderCoach);
    const outsiderOrganiserToken = generateToken(outsiderOrganiser);
    const adminToken = generateToken(adminUser);
    const deletedUserToken = generateToken(ghostUser);

    // Delete ghostUser immediately so token refers to deleted user
    await prisma.user.delete({ where: { id: ghostUser.id } });
    userStore.removeUser?.(ghostUser.id);

    // 2. Create completed Scholar's Mate game owned by whitePlayer & blackPlayer
    const game = await prisma.game.create({
      data: {
        gameCode: `SEC_${Date.now() % 10000}`,
        gameType: "PLAYER_VS_PLAYER",
        status: "COMPLETED",
        createdBy: whitePlayer.id,
        whitePlayerId: whitePlayer.id,
        blackPlayerId: blackPlayer.id,
        timeControl: "5+0",
        result: "WHITE_WON",
        winnerId: whitePlayer.id,
        pgn: "1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7#",
        fen: "r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4",
        finishedAt: new Date(),
      },
    });
    createdGameIds.push(game.id);

    const endpoints = [
      { method: "POST", url: `${baseUrl}/api/games/${game.id}/review`, name: "POST /review" },
      { method: "GET", url: `${baseUrl}/api/games/${game.id}/review`, name: "GET /review" },
      { method: "POST", url: `${baseUrl}/api/games/${game.id}/ai-review`, name: "POST /ai-review" },
    ];

    // -----------------------------------------------------------------
    // CHECK 1: 401 with no token, malformed token, and deleted user token
    // -----------------------------------------------------------------
    console.log("▶ CHECK 1: Authentication (401 on missing / malformed / deleted user tokens)");
    for (const ep of endpoints) {
      // No token
      const r1 = await fetch(ep.url, { method: ep.method });
      const b1 = await r1.text();
      assert.strictEqual(r1.status, 401, `${ep.name} no token expected 401, got ${r1.status}`);
      assertNoSensitiveLeak(b1, `${ep.name} no token`);

      // Malformed token
      const r2 = await fetch(ep.url, {
        method: ep.method,
        headers: { Authorization: "Bearer malformed.jwt.token" },
      });
      const b2 = await r2.text();
      assert.strictEqual(r2.status, 401, `${ep.name} malformed token expected 401, got ${r2.status}`);
      assertNoSensitiveLeak(b2, `${ep.name} malformed token`);

      // Deleted user token
      const r3 = await fetch(ep.url, {
        method: ep.method,
        headers: { Authorization: `Bearer ${deletedUserToken}` },
      });
      const b3 = await r3.text();
      assert.strictEqual(r3.status, 401, `${ep.name} deleted user token expected 401, got ${r3.status}`);
      assertNoSensitiveLeak(b3, `${ep.name} deleted user token`);
    }
    console.log("  ✓ [PASS] Check 1: All 3 endpoints return 401 without leaks for missing/malformed/deleted tokens.");

    // -----------------------------------------------------------------
    // CHECK 2: 403 for non-players (STUDENT, COACH, ORGANISER) & header spoofing x-user-role: ADMIN
    // -----------------------------------------------------------------
    console.log("▶ CHECK 2: Authorization (403 for STUDENT/COACH/ORGANISER + header spoofing defense)");
    const nonPlayers = [
      { label: "STUDENT", token: outsiderStudentToken },
      { label: "COACH", token: outsiderCoachToken },
      { label: "ORGANISER", token: outsiderOrganiserToken },
    ];

    for (const ep of endpoints) {
      for (const np of nonPlayers) {
        const res = await fetch(ep.url, {
          method: ep.method,
          headers: { Authorization: `Bearer ${np.token}` },
        });
        const body = await res.text();
        assert.strictEqual(
          res.status,
          403,
          `${ep.name} as ${np.label} outsider expected 403, got ${res.status}`
        );
        assertNoSensitiveLeak(body, `${ep.name} ${np.label} 403`);

        // Spoof x-user-role: ADMIN header
        const spoofRes = await fetch(ep.url, {
          method: ep.method,
          headers: {
            Authorization: `Bearer ${np.token}`,
            "x-user-role": "ADMIN",
          },
        });
        const spoofBody = await spoofRes.text();
        assert.strictEqual(
          spoofRes.status,
          403,
          `${ep.name} with x-user-role: ADMIN as ${np.label} MUST remain 403, got ${spoofRes.status}`
        );
        assertNoSensitiveLeak(spoofBody, `${ep.name} spoofed ADMIN header`);
      }
    }
    console.log("  ✓ [PASS] Check 2: Non-players across STUDENT/COACH/ORGANISER denied (403), x-user-role spoof blocked.");

    // -----------------------------------------------------------------
    // CHECK 3: Socket privacy & 'review:status' access control
    // -----------------------------------------------------------------
    console.log("▶ CHECK 3: Socket privacy & review:status authorization");
    const outsiderSock = ioClient(baseUrl, {
      auth: { token: outsiderCoachToken },
      transports: ["websocket"],
    });
    socketsToClose.push(outsiderSock);
    await new Promise((resolve, reject) => {
      outsiderSock.on("connect", resolve);
      outsiderSock.on("connect_error", reject);
      setTimeout(() => reject(new Error("Outsider socket connect timeout")), 5000);
    });

    let leakedSocketEvents = 0;
    outsiderSock.on("review:progress", () => leakedSocketEvents++);
    outsiderSock.on("review:done", () => leakedSocketEvents++);
    outsiderSock.on("review:failed", () => leakedSocketEvents++);

    // Trigger review with spoofed moves in request body (Check 4 + socket leak watch)
    console.log("▶ CHECK 4: Client-supplied { moves: [...] } ignored on POST /review & POST /ai-review");
    const spoofedMovesBody = JSON.stringify({
      moves: ["a4", "a5", "b4", "b5"],
    });

    const whitePostRes = await fetch(`${baseUrl}/api/games/${game.id}/review`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${whiteToken}`,
        "Content-Type": "application/json",
      },
      body: spoofedMovesBody,
    });
    assert.strictEqual(whitePostRes.status, 202);

    await gameReviewService.waitForIdle();

    // Verify zero socket leaks to outsider coach
    assert.strictEqual(leakedSocketEvents, 0, "Non-player must receive 0 review:progress/done socket events");

    // Verify socket 'review:status' denied with FORBIDDEN for outsider
    const statusAck = await new Promise((resolve) => {
      outsiderSock.emit("review:status", { gameId: game.id }, resolve);
    });
    assert.strictEqual(statusAck.ok, false);
    assert.strictEqual(statusAck.code, "FORBIDDEN");
    assertNoSensitiveLeak(JSON.stringify(statusAck), "socket review:status FORBIDDEN");

    // Verify GET /review contains Scholar's Mate moves (NOT spoofed a4/a5/b4/b5)
    const getDoneRes = await fetch(`${baseUrl}/api/games/${game.id}/review`, {
      headers: { Authorization: `Bearer ${whiteToken}` },
    });
    assert.strictEqual(getDoneRes.status, 200);
    const getDoneJson = await getDoneRes.json();
    assert.strictEqual(getDoneJson.data.status, "DONE");
    assert.strictEqual(getDoneJson.data.review.moves[0].san, "e4");
    assert.strictEqual(getDoneJson.data.review.moves[5].san, "Nf6");
    assert.strictEqual(getDoneJson.data.review.moves[5].label, "BLUNDER");

    // Also POST /ai-review with spoofed body -> ignored & returns 200 Scholar's Mate
    const aiRevRes = await fetch(`${baseUrl}/api/games/${game.id}/ai-review`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${whiteToken}`,
        "Content-Type": "application/json",
      },
      body: spoofedMovesBody,
    });
    assert.strictEqual(aiRevRes.status, 200);
    const aiRevJson = await aiRevRes.json();
    const legacyRev = aiRevJson.review || aiRevJson.data?.review;
    assert.strictEqual(legacyRev.moves[0].san, "e4");
    console.log("  ✓ [PASS] Check 3 & 4: Socket events private, review:status FORBIDDEN for outsiders, client moves ignored.");

    // -----------------------------------------------------------------
    // CHECK 5: ADMIN has full 200 access on all 3 endpoints
    // -----------------------------------------------------------------
    console.log("▶ CHECK 5: ADMIN authorization (200 on POST/GET /review and POST /ai-review)");
    for (const ep of endpoints) {
      const admRes = await fetch(ep.url, {
        method: ep.method,
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.strictEqual(admRes.status, 200, `${ep.name} as ADMIN expected 200, got ${admRes.status}`);
    }
    console.log("  ✓ [PASS] Check 5: ADMIN granted 200 across POST/GET /review and POST /ai-review.");

    // -----------------------------------------------------------------
    // CHECK 6: Malformed/SQL-like gameId error responses contain no stack/SQL
    // -----------------------------------------------------------------
    console.log("▶ CHECK 6: Error response sanitization (no stack traces or SQL)");
    const badIds = ["' OR 1=1 --", "NONEXISTENT_CODE", "9999999999999"];
    for (const badId of badIds) {
      const encoded = encodeURIComponent(badId);
      const rGet = await fetch(`${baseUrl}/api/games/${encoded}/review`, {
        headers: { Authorization: `Bearer ${whiteToken}` },
      });
      const tGet = await rGet.text();
      assert.ok([400, 404].includes(rGet.status), `Expected 400/404 for ${badId}, got ${rGet.status}`);
      assertNoSensitiveLeak(tGet, `GET /review badId=${badId}`);
    }
    console.log("  ✓ [PASS] Check 6: Zero stack traces or SQL fragments in error responses.");

    console.log("\n==================================================");
    console.log("🎉 All review security checklist tests passed!");
    console.log("==================================================");
  } catch (err) {
    console.error("\n❌ Security test failed:", err);
    process.exitCode = 1;
  } finally {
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
    if (io) io.close();
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect().catch(() => {});
    process.exit(process.exitCode || 0);
  }
}

if (require.main === module) {
  runSecurityTests();
}

module.exports = { runSecurityTests };
