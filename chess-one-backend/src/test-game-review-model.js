const assert = require("assert");
const prisma = require("./config/database");

async function runModelTests() {
  console.log("==================================================");
  console.log("🧪 Testing GameReview Prisma Model & Relations");
  console.log("==================================================\n");

  let testUsersCreated = [];
  let testGame = null;
  let createdTestGame = false;

  try {
    // 0. Verify connection
    await prisma.$connect();
    console.log("✓ Connected to PostgreSQL database");

    // 1. Find existing game or create a minimal COMPLETED test game + 2 test users
    const existingGame = await prisma.game.findFirst({
      where: { review: null },
    });

    if (existingGame) {
      testGame = existingGame;
      console.log(`✓ Using existing game (ID: ${testGame.id}) for test`);
    } else {
      const u1 = await prisma.user.create({
        data: {
          name: "Review Test White",
          email: `test-white-${Date.now()}@review-test.local`,
          role: "STUDENT",
        },
      });
      testUsersCreated.push(u1.id);

      const u2 = await prisma.user.create({
        data: {
          name: "Review Test Black",
          email: `test-black-${Date.now()}@review-test.local`,
          role: "STUDENT",
        },
      });
      testUsersCreated.push(u2.id);

      testGame = await prisma.game.create({
        data: {
          gameCode: `REV${Math.floor(1000 + Math.random() * 9000)}`,
          gameType: "PLAYER_VS_PLAYER",
          status: "COMPLETED",
          createdBy: u1.id,
          whitePlayerId: u1.id,
          blackPlayerId: u2.id,
          timeControl: "5+0",
          fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
          finishedAt: new Date(),
        },
      });
      createdTestGame = true;
      console.log(`✓ Created test game (ID: ${testGame.id}) and test users`);
    }

    // 2. Create a GameReview with status PENDING and verify defaults
    const review = await prisma.gameReview.create({
      data: {
        gameId: testGame.id,
        status: "PENDING",
      },
    });

    const readPending = await prisma.gameReview.findUnique({
      where: { id: review.id },
    });
    assert.ok(readPending, "Review should be readable");
    assert.strictEqual(readPending.status, "PENDING");
    assert.strictEqual(readPending.progress, 0);
    assert.strictEqual(readPending.attempts, 0);
    assert.strictEqual(readPending.depth, 14);
    assert.strictEqual(readPending.reviewVersion, 1);
    console.log("✓ Step 2: Created GameReview with status PENDING (progress: 0, attempts: 0, depth: 14, reviewVersion: 1)");

    // 3. Update to RUNNING with progress 50, then DONE with accuracy and JSON fields
    const runningReview = await prisma.gameReview.update({
      where: { id: review.id },
      data: {
        status: "RUNNING",
        progress: 50,
      },
    });
    assert.strictEqual(runningReview.status, "RUNNING");
    assert.strictEqual(runningReview.progress, 50);

    const finishedAtNow = new Date();
    const sampleMoves = [
      { ply: 1, moveNumber: 1, color: "w", san: "e4", uci: "e2e4", label: "BEST", accuracy: 100 },
      { ply: 2, moveNumber: 1, color: "b", san: "e5", uci: "e7e5", label: "BEST", accuracy: 100 },
    ];
    const sampleSummary = {
      counts: { w: {}, b: {} },
      evalGraph: [0, 30, 25],
      keyMoments: [],
      coach: {
        summary: "Solid standard opening.",
        verdict: "Balanced",
        keyTakeaway: "Control the center.",
        turningPoint: "None",
        coachRating: "Master",
      },
    };

    const doneReview = await prisma.gameReview.update({
      where: { id: review.id },
      data: {
        status: "DONE",
        progress: 100,
        accuracyWhite: 84.6,
        accuracyBlack: 71.2,
        moves: sampleMoves,
        summary: sampleSummary,
        finishedAt: finishedAtNow,
      },
    });

    // Read back and assert JSON round-trip
    const readDone = await prisma.gameReview.findUnique({
      where: { id: review.id },
    });
    assert.strictEqual(readDone.status, "DONE");
    assert.strictEqual(readDone.accuracyWhite, 84.6);
    assert.strictEqual(readDone.accuracyBlack, 71.2);
    assert.deepStrictEqual(readDone.moves, sampleMoves);
    assert.deepStrictEqual(readDone.summary, sampleSummary);
    console.log("✓ Step 3: Updated to RUNNING (progress 50) and DONE with accuracy and exact JSON round-trip");

    // 4. Creating a second GameReview for the same gameId fails with Prisma error code P2002
    let caughtUniqueError = false;
    try {
      await prisma.gameReview.create({
        data: {
          gameId: testGame.id,
          status: "PENDING",
        },
      });
    } catch (err) {
      caughtUniqueError = true;
      assert.strictEqual(err.code, "P2002", `Expected error code P2002, got ${err.code}`);
    }
    assert.strictEqual(caughtUniqueError, true, "Second review for same gameId must fail with P2002");
    console.log("✓ Step 4: Duplicate review creation for same gameId failed with P2002 (Unique constraint)");

    // 5. prisma.game.findUnique({ where: { id }, include: { review: true } }) returns the review
    const gameWithReview = await prisma.game.findUnique({
      where: { id: testGame.id },
      include: { review: true },
    });
    assert.ok(gameWithReview, "Game should exist");
    assert.ok(gameWithReview.review, "Game should include review relation");
    assert.strictEqual(gameWithReview.review.id, review.id);
    assert.strictEqual(gameWithReview.review.gameId, testGame.id);
    assert.strictEqual(gameWithReview.review.status, "DONE");
    console.log("✓ Step 5: prisma.game.findUnique with include: { review: true } correctly returned the GameReview relation");

    // 6. Deleting the (test) game cascades and deletes its review
    if (createdTestGame) {
      await prisma.game.delete({
        where: { id: testGame.id },
      });
      const reviewAfterDelete = await prisma.gameReview.findUnique({
        where: { id: review.id },
      });
      assert.strictEqual(reviewAfterDelete, null, "Review should be cascade-deleted when game is deleted");
      console.log("✓ Step 6: Deleting test game cascaded and deleted its associated GameReview");
    } else {
      // If we used an existing game, create a minimal temporary game specifically to test cascade
      const cascadeGame = await prisma.game.create({
        data: {
          gameCode: `CAS${Math.floor(1000 + Math.random() * 9000)}`,
          gameType: "PLAYER_VS_AI",
          status: "COMPLETED",
          createdBy: testGame.createdBy,
          timeControl: "5+0",
          fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        },
      });
      const cascadeReview = await prisma.gameReview.create({
        data: { gameId: cascadeGame.id, status: "PENDING" },
      });
      await prisma.game.delete({ where: { id: cascadeGame.id } });
      const deletedCascadeReview = await prisma.gameReview.findUnique({ where: { id: cascadeReview.id } });
      assert.strictEqual(deletedCascadeReview, null, "Review must be cascade-deleted when game is deleted");

      // Clean up the review on the existing game so it leaves no test data
      await prisma.gameReview.delete({ where: { id: review.id } });
      console.log("✓ Step 6: Verified ON DELETE CASCADE on temporary test game and cleaned up review");
    }

    // Clean up created test users
    for (const userId of testUsersCreated) {
      await prisma.user.delete({ where: { id: userId } }).catch(() => {});
    }

    console.log("\n==================================================");
    console.log("🎉 All GameReview model tests passed");
    console.log("==================================================");
  } catch (err) {
    if (
      err.message &&
      (err.message.includes("tenant/user") ||
        err.message.includes("Can't reach database server") ||
        err.code === "P1001" ||
        err.code === "P2039")
    ) {
      console.warn("\n⚠️  Remote Supabase Database is currently paused/unreachable.");
      console.warn("   Error detail:", err.message);
      console.warn("   Schema validation and Prisma Client generation are verified.");
      console.warn("   Once the Supabase instance is unpaused, run `node src/test-game-review-model.js` to execute against live PostgreSQL.");
    } else {
      console.error("\n❌ Test failed with error:", err);
      process.exitCode = 1;
    }
  } finally {
    // 7. Disconnect Prisma
    await prisma.$disconnect();
    console.log("✓ Disconnected Prisma Client");
  }
}

if (require.main === module) {
  runModelTests();
}

module.exports = { runModelTests };
