/**
 * @file test-analyse-game.js
 * Verification test suite and benchmark for move-by-move game analysis.
 */

const assert = require("assert");
const { analyseGame, analyseGameFromPgn } = require("./services/review/analyse-game");
const analysisEngineService = require("./services/analysis-engine.service");
const { LABELS } = require("./services/review/classify");

// Opera Game PGN (Morphy vs Duke Karl / Count Isouard, Paris 1858)
const OPERA_GAME_PGN = `1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0`;

async function runTests() {
  console.log("==================================================");
  console.log("🔍 Running Game Analysis Verification Tests");
  console.log("==================================================\n");

  // TEST 1: Scholar's mate
  console.log("▶ TEST 1: Scholar's Mate");
  {
    const scholarsMateMoves = ["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"];
    const progressList = [];

    const res = await analyseGame(
      {
        moves: scholarsMateMoves,
        whiteRating: 1000,
        blackRating: 1000,
      },
      {
        depth: 14,
        multiPv: 3,
        onProgress: (pct) => progressList.push(pct),
      }
    );

    // Assertions
    const ply6 = res.moves[5];
    const ply7 = res.moves[6];

    assert.strictEqual(ply6.san, "Nf6", "Ply 6 should be Nf6");
    assert.strictEqual(ply6.label, "BLUNDER", `Expected ply 6 to be BLUNDER, got ${ply6.label}`);

    assert.strictEqual(ply7.san, "Qxf7#", "Ply 7 should be Qxf7#");
    assert.strictEqual(ply7.label, "BEST", `Expected ply 7 to be BEST, got ${ply7.label}`);

    assert(
      res.accuracyBlack < res.accuracyWhite,
      `Expected Black accuracy (${res.accuracyBlack}%) < White accuracy (${res.accuracyWhite}%)`
    );

    assert.strictEqual(res.evalGraph.length, 8, `evalGraph length should be 8, got ${res.evalGraph.length}`);
    assert.strictEqual(
      res.evalGraph[7],
      1000,
      `Final eval in evalGraph should be +1000 (clamped), got ${res.evalGraph[7]}`
    );

    console.log("  ✓ Nf6 (ply 6) is BLUNDER");
    console.log("  ✓ Qxf7# (ply 7) is BEST");
    console.log(`  ✓ White Accuracy: ${res.accuracyWhite}%, Black Accuracy: ${res.accuracyBlack}%`);
    console.log(`  ✓ evalGraph length: ${res.evalGraph.length}, last value: ${res.evalGraph[7]}`);
    console.log("  ✓ [PASS] Test 1: Scholar's Mate analysis verified successfully.\n");
  }

  // TEST 2: Zero moves
  console.log("▶ TEST 2: Zero moves");
  {
    const res = await analyseGame({ moves: [] }, { depth: 14 });
    assert.strictEqual(res.totalPlies, 0, "totalPlies must be 0");
    assert.strictEqual(res.accuracyWhite, null, "accuracyWhite must be null");
    assert.strictEqual(res.accuracyBlack, null, "accuracyBlack must be null");
    assert.deepStrictEqual(res.evalGraph, [], "evalGraph must be empty");
    assert.deepStrictEqual(res.moves, [], "moves array must be empty");
    assert.deepStrictEqual(res.keyMoments, [], "keyMoments must be empty");
    assert.strictEqual(res.counts.w.BEST, 0, "Counts should be present and initialized to 0");
    console.log("  ✓ [PASS] Test 2: Zero moves returns empty structure with null accuracies.\n");
  }

  // TEST 3: Illegal move list throws ILLEGAL_MOVE
  console.log("▶ TEST 3: Illegal move list");
  {
    let threw = false;
    try {
      await analyseGame({ moves: ["e4", "e4"] });
    } catch (err) {
      threw = true;
      assert(
        err.message.includes("ILLEGAL_MOVE"),
        `Error message must include ILLEGAL_MOVE, got: ${err.message}`
      );
      console.log(`  ✓ Caught expected error: ${err.message}`);
    }
    assert(threw, "Expected illegal moves list to throw an error");
    console.log("  ✓ [PASS] Test 3: Illegal moves properly throw ILLEGAL_MOVE.\n");
  }

  // TEST 4: Forced move
  console.log("▶ TEST 4: Forced move detection");
  {
    // 1. e3 f6 2. Qh5+ g6 (only legal move for Black after Qh5+ is g6)
    const forcedLine = ["e3", "f6", "Qh5+", "g6"];
    const res = await analyseGame({ moves: forcedLine }, { depth: 14 });

    const forcedMove = res.moves[3]; // ply 4: "g6"
    assert.strictEqual(forcedMove.san, "g6", "Ply 4 should be g6");
    assert.strictEqual(
      forcedMove.label,
      "FORCED",
      `Expected label 'FORCED' for g6, got '${forcedMove.label}'`
    );
    console.log(`  ✓ Ply 4 (${forcedMove.san}) correctly classified as '${forcedMove.label}'`);
    console.log("  ✓ [PASS] Test 4: Single legal move identified as FORCED.\n");
  }

  // TEST 5 & TEST 6: Opera Game analysis & onProgress verification
  console.log("▶ TEST 5 & 6: Full Game Benchmark (Opera Game, 1858) & onProgress Check");
  {
    const progressLog = [];
    const onProgress = (pct) => {
      progressLog.push(pct);
    };

    console.log("  Analysing Opera Game (33 plies / 34 positions at depth 14)...");
    const gameResult = await analyseGameFromPgn(OPERA_GAME_PGN, {
      depth: 14,
      multiPv: 3,
      onProgress,
    });

    // Test 6: onProgress checks
    assert(progressLog.length > 0, "onProgress must be called at least once");
    assert.strictEqual(
      progressLog[progressLog.length - 1],
      100,
      `onProgress should end at 100, got ${progressLog[progressLog.length - 1]}`
    );
    for (let i = 1; i < progressLog.length; i++) {
      assert(
        progressLog[i] >= progressLog[i - 1],
        `Progress values must be non-decreasing (${progressLog[i - 1]} -> ${progressLog[i]})`
      );
    }
    console.log("  ✓ [PASS] Test 6: onProgress delivered non-decreasing values ending at 100%.");

    // Test 5 assertions:
    assert.strictEqual(gameResult.totalPlies, 33, `Expected 33 plies, got ${gameResult.totalPlies}`);
    assert.strictEqual(gameResult.moves.length, 33, `Expected 33 analyzed moves`);

    let whiteCountSum = 0;
    for (const label of LABELS) {
      whiteCountSum += gameResult.counts.w[label];
    }
    let blackCountSum = 0;
    for (const label of LABELS) {
      blackCountSum += gameResult.counts.b[label];
    }

    assert.strictEqual(whiteCountSum, 17, `White moves sum in counts should be 17, got ${whiteCountSum}`);
    assert.strictEqual(blackCountSum, 16, `Black moves sum in counts should be 16, got ${blackCountSum}`);

    for (const m of gameResult.moves) {
      assert(LABELS.includes(m.label), `Move ply ${m.ply} has invalid label: ${m.label}`);
      assert(
        Number.isFinite(m.accuracy) && m.accuracy >= 0 && m.accuracy <= 100,
        `Move ply ${m.ply} accuracy invalid: ${m.accuracy}`
      );
    }

    const totalPositions = gameResult.totalPlies + 1;
    const avgMsPerPos = (gameResult.timingMs / totalPositions).toFixed(1);

    console.log("\n--------------------------------------------------------------------------------------------------");
    console.log("📋 OPERA GAME MOVE-BY-MOVE REVIEW TABLE");
    console.log("--------------------------------------------------------------------------------------------------");
    console.log(
      "Ply".padStart(4) + " | " +
      "Move".padStart(4) + " | " +
      "Col".padStart(3) + " | " +
      "SAN".padEnd(8) + " | " +
      "UCI".padEnd(6) + " | " +
      "Label".padEnd(12) + " | " +
      "epLoss".padStart(7) + " | " +
      "Acc".padStart(6) + " | " +
      "Best Move".padEnd(10)
    );
    console.log("-----+------+-----+----------+--------+--------------+---------+--------+-----------");

    for (const m of gameResult.moves) {
      console.log(
        String(m.ply).padStart(4) + " | " +
        String(m.moveNumber).padStart(4) + " | " +
        m.color.padStart(3) + " | " +
        m.san.padEnd(8) + " | " +
        m.uci.padEnd(6) + " | " +
        m.label.padEnd(12) + " | " +
        m.epLoss.toFixed(4).padStart(7) + " | " +
        (m.accuracy.toFixed(1) + "%").padStart(6) + " | " +
        (m.bestMove.san + " (" + m.bestMove.uci + ")").padEnd(10)
      );
    }
    console.log("--------------------------------------------------------------------------------------------------");

    console.log("\n📊 GAME TOTALS & BENCHMARK SUMMARY:");
    console.log(`  • White Accuracy (Paul Morphy): ${gameResult.accuracyWhite}%`);
    console.log(`  • Black Accuracy (Duke & Count): ${gameResult.accuracyBlack}%`);
    console.log(`  • Total Plies: ${gameResult.totalPlies} (${whiteCountSum} White, ${blackCountSum} Black)`);
    console.log(`  • Total Analysis Time: ${gameResult.timingMs} ms (${(gameResult.timingMs / 1000).toFixed(2)}s)`);
    console.log(`  • Average Time per Position: ${avgMsPerPos} ms/position across ${totalPositions} positions`);

    console.log("\n🏷️ LABEL COUNTS:");
    console.log("  White:", JSON.stringify(gameResult.counts.w));
    console.log("  Black:", JSON.stringify(gameResult.counts.b));

    console.log("\n⭐ KEY MOMENTS (Sorted by epLoss desc):");
    for (const km of gameResult.keyMoments) {
      console.log(`  - Ply ${km.ply} (${km.color}): ${km.san} -> ${km.label} (epLoss: ${km.epLoss})`);
    }

    console.log("\n  ✓ [PASS] Test 5: Opera Game analysis and benchmark passed successfully.\n");
  }

  console.log("==================================================");
  console.log("🎉 ALL 6/6 GAME ANALYSIS TESTS PASSED SUCCESSFULLY");
  console.log("==================================================");
}

runTests()
  .catch((err) => {
    console.error("\n❌ Test failed with error:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await analysisEngineService.terminate();
    } catch {}
  });
