const assert = require("assert");
const analysisEngine = require("./services/analysis-engine.service");

async function runTests() {
  console.log("==================================================");
  console.log("🔍 Testing Stockfish Analysis Engine Service");
  console.log("==================================================\n");

  let totalTests = 0;
  let passedTests = 0;

  function record(name, condition, detail = "") {
    totalTests++;
    if (condition) {
      passedTests++;
      console.log(`  ✅ [PASS] Test ${totalTests}: ${name} ${detail}`);
    } else {
      console.error(`  ❌ [FAIL] Test ${totalTests}: ${name} ${detail}`);
      throw new Error(`Test failed: ${name}`);
    }
  }

  try {
    // ----------------------------------------------------
    // TEST 1: Starting Position
    // ----------------------------------------------------
    console.log("▶ TEST 1: Starting Position (depth 14, multiPv 3)");
    const t0 = Date.now();
    const startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const res1 = await analysisEngine.analysePosition(startFen, { depth: 14, multiPv: 3 });
    const ms1 = Date.now() - t0;

    console.log(`   Time: ${ms1}ms | Lines returned: ${res1.lines.length}`);
    res1.lines.forEach((l) => {
      console.log(`   Rank ${l.rank}: ${l.san} (${l.uci}) cp=${l.cp} mate=${l.mate}`);
    });

    record(
      "Start position lines count === 3",
      res1.lines.length === 3,
      `(${res1.lines.length} lines)`
    );
    record(
      "Start position line 1 cp between -10 and 80",
      res1.lines[0].cp >= -10 && res1.lines[0].cp <= 80,
      `(cp=${res1.lines[0].cp})`
    );
    record(
      "Start position line 1 san in ['e4', 'd4', 'Nf3', 'c4']",
      ["e4", "d4", "Nf3", "c4"].includes(res1.lines[0].san),
      `(san=${res1.lines[0].san})`
    );

    // ----------------------------------------------------
    // TEST 2: Free Queen for White
    // ----------------------------------------------------
    console.log("\n▶ TEST 2: Free Queen for White");
    // Position where black queen on d4 is undefended and white knight on f3 can capture it (Nxd4)
    const freeQueenFen = "rnb1kbnr/pppp1ppp/8/4p3/3q4/5N2/PPPPPPPP/RNBQKB1R w KQkq - 0 1";
    const t2 = Date.now();
    const res2 = await analysisEngine.analysePosition(freeQueenFen, { depth: 14, multiPv: 3 });
    const ms2 = Date.now() - t2;

    console.log(`   Time: ${ms2}ms | Top line: ${res2.lines[0]?.san} cp=${res2.lines[0]?.cp}`);
    record(
      "White captures undefended black queen (Nxd4)",
      res2.lines[0].san === "Nxd4" || res2.lines[0].uci === "f3d4",
      `(played ${res2.lines[0].san})`
    );
    record(
      "Evaluation cp > 500 for capturing queen",
      res2.lines[0].cp > 500,
      `(cp=${res2.lines[0].cp})`
    );

    // ----------------------------------------------------
    // TEST 3: Mate in 1 for White
    // ----------------------------------------------------
    console.log("\n▶ TEST 3: Mate in 1 for White");
    const mateIn1WhiteFen = "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1";
    const t3 = Date.now();
    const res3 = await analysisEngine.analysePosition(mateIn1WhiteFen, { depth: 14, multiPv: 3 });
    const ms3 = Date.now() - t3;

    console.log(`   Time: ${ms3}ms | Top move: ${res3.lines[0]?.san} mate=${res3.lines[0]?.mate}`);
    record(
      "Top move is Rd8#",
      res3.lines[0].san === "Rd8#",
      `(san=${res3.lines[0].san})`
    );
    record(
      "White mates in 1 (mate === 1)",
      res3.lines[0].mate === 1,
      `(mate=${res3.lines[0].mate}, cp=${res3.lines[0].cp})`
    );

    // ----------------------------------------------------
    // TEST 4: Black to move in winning position (Negative cp verification)
    // ----------------------------------------------------
    console.log("\n▶ TEST 4: Black to move in winning position (White-perspective check)");
    const mateIn1BlackFen = "3r2k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1";
    const t4 = Date.now();
    const res4 = await analysisEngine.analysePosition(mateIn1BlackFen, { depth: 14, multiPv: 3 });
    const ms4 = Date.now() - t4;

    console.log(`   Time: ${ms4}ms | Top move: ${res4.lines[0]?.san} cp=${res4.lines[0]?.cp} mate=${res4.lines[0]?.mate}`);
    record(
      "Black winning position yields negative cp in White-perspective",
      res4.lines[0].cp < 0,
      `(cp=${res4.lines[0].cp})`
    );
    record(
      "Black mate in 1 yields mate === -1 in White-perspective",
      res4.lines[0].mate === -1,
      `(mate=${res4.lines[0].mate})`
    );

    // ----------------------------------------------------
    // TEST 5: Already Checkmated Position
    // ----------------------------------------------------
    console.log("\n▶ TEST 5: Already Checkmated Position");
    const checkmatedFen = "3R2k1/5ppp/8/8/8/8/5PPP/6K1 b - - 1 1";
    const t5 = Date.now();
    const res5 = await analysisEngine.analysePosition(checkmatedFen);
    const ms5 = Date.now() - t5;

    console.log(`   Time: ${ms5}ms | Lines returned: ${res5.lines.length}`);
    record(
      "Checkmated position returns empty lines array",
      Array.isArray(res5.lines) && res5.lines.length === 0,
      `(${res5.lines.length} lines)`
    );

    // ----------------------------------------------------
    // TEST 6: FIFO Queue / Parallel Requests (5 at once)
    // ----------------------------------------------------
    console.log("\n▶ TEST 6: 5 Parallel analysePosition requests (FIFO queue check)");
    const testFens = [
      startFen,
      freeQueenFen,
      mateIn1WhiteFen,
      mateIn1BlackFen,
      "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3",
    ];

    const t6 = Date.now();
    const parallelResults = await Promise.all(
      testFens.map((f, i) => analysisEngine.analysePosition(f, { depth: 14, multiPv: 2 }))
    );
    const ms6 = Date.now() - t6;

    console.log(`   5 parallel requests completed sequentially in: ${ms6}ms (avg ${(ms6 / 5).toFixed(0)}ms/pos)`);
    record(
      "All 5 parallel requests resolved with valid lines",
      parallelResults.length === 5 && parallelResults.every((r) => r.lines.length > 0),
      `(${parallelResults.map((r) => r.lines[0]?.san).join(", ")})`
    );

    // ----------------------------------------------------
    // BENCHMARK: Depth 14 vs Depth 16 Comparison
    // ----------------------------------------------------
    console.log("\n==================================================");
    console.log("⏱️  BENCHMARK: Depth 14 vs Depth 16 Comparison");
    console.log("==================================================");

    const benchmarkFens = [
      startFen,
      "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
      "r1bq1rk1/ppp2ppp/2n5/3pP3/1b1P4/2NB1N2/PP3PPP/R1BQK2R w KQ - 1 9",
    ];

    // Measure depth 14
    let totalD14 = 0;
    for (const fen of benchmarkFens) {
      const start = Date.now();
      await analysisEngine.analysePosition(fen, { depth: 14, multiPv: 3 });
      totalD14 += Date.now() - start;
    }
    const avgD14 = Math.round(totalD14 / benchmarkFens.length);

    // Measure depth 16
    let totalD16 = 0;
    for (const fen of benchmarkFens) {
      const start = Date.now();
      await analysisEngine.analysePosition(fen, { depth: 16, multiPv: 3 });
      totalD16 += Date.now() - start;
    }
    const avgD16 = Math.round(totalD16 / benchmarkFens.length);

    console.log(`Depth 14: total = ${totalD14}ms across ${benchmarkFens.length} positions -> Average: ${avgD14} ms/position`);
    console.log(`Depth 16: total = ${totalD16}ms across ${benchmarkFens.length} positions -> Average: ${avgD16} ms/position`);
    console.log(`Relative speed: Depth 14 is ${(totalD16 / totalD14).toFixed(1)}x faster than Depth 16\n`);

    console.log("==================================================");
    console.log(`🎉 ALL ${passedTests}/${totalTests} TESTS PASSED SUCCESSFULLY!`);
    console.log("==================================================");
  } finally {
    // Terminate engine cleanly so process exits
    await analysisEngine.terminate();
  }
}

runTests().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
