/**
 * @file test-review-classify.js
 * Verification test suite for game review classification functions.
 */

const assert = require("assert");
const {
  REVIEW_CONFIG,
  LABELS,
  toPlayerCp,
  expectedPoints,
  winPercent,
  moveAccuracy,
  gameAccuracy,
  basicLabel,
  classifyMove,
} = require("./services/review/classify");

function runTests() {
  console.log("==================================================");
  console.log("🔍 Running Review Classification Unit Tests");
  console.log("==================================================");

  // Test 1: expectedPoints at 0 cp is 0.5 (±0.001) for both White and Black
  {
    const epW = expectedPoints(0, "w", 1200);
    const epB = expectedPoints(0, "b", 1200);
    assert(Math.abs(epW - 0.5) <= 0.001, `epW at 0 cp was ${epW}, expected ≈ 0.5`);
    assert(Math.abs(epB - 0.5) <= 0.001, `epB at 0 cp was ${epB}, expected ≈ 0.5`);
    console.log("✓ Test 1: expectedPoints(0, 'w', 1200) ≈ 0.5 (±0.001); same for 'b'");
  }

  // Test 2: +300 cp -> White > 0.5, Black < 0.5, and they sum to ≈ 1
  {
    const epW = expectedPoints(300, "w", 1200);
    const epB = expectedPoints(300, "b", 1200);
    assert(epW > 0.5, `epW (${epW}) should be > 0.5`);
    assert(epB < 0.5, `epB (${epB}) should be < 0.5`);
    assert(Math.abs((epW + epB) - 1.0) <= 0.001, `Sum of epW and epB (${epW + epB}) should be ≈ 1.0`);
    console.log("✓ Test 2: expectedPoints(+300) White > 0.5, Black < 0.5, sum ≈ 1");
  }

  // Test 3: Rating effect: expectedPoints(+200, "w", 2500) > expectedPoints(+200, "w", 800)
  {
    const epHigh = expectedPoints(200, "w", 2500);
    const epLow = expectedPoints(200, "w", 800);
    assert(epHigh > epLow, `Expected rating 2500 (${epHigh}) to have higher winning chance than rating 800 (${epLow})`);
    console.log("✓ Test 3: Rating effect: expectedPoints(+200, 'w', 2500) > expectedPoints(+200, 'w', 800)");
  }

  // Test 4: Mate-range cp (+10000) -> expectedPoints ≈ 1 (> 0.999); (-10000) ≈ 0 (< 0.001)
  {
    const epMatePlus = expectedPoints(10000, "w", 1200);
    const epMateMinus = expectedPoints(-10000, "w", 1200);
    assert(epMatePlus > 0.999, `epMatePlus was ${epMatePlus}, expected > 0.999`);
    assert(epMateMinus < 0.001, `epMateMinus was ${epMateMinus}, expected < 0.001`);
    console.log("✓ Test 4: Mate-range cp (+10000) → expectedPoints ≈ 1 (> 0.999); (-10000) ≈ 0");
  }

  // Test 5: moveAccuracy(60, 60) ≈ 100 (≥ 99.9); moveAccuracy(80, 20) < 20; never below 0 or above 100
  {
    const accPerfect = moveAccuracy(60, 60);
    assert(accPerfect >= 99.9 && accPerfect <= 100, `accPerfect was ${accPerfect}, expected ≥ 99.9 and ≤ 100`);

    const accDrop = moveAccuracy(80, 20);
    assert(accDrop < 20 && accDrop >= 0, `accDrop was ${accDrop}, expected < 20 and ≥ 0`);

    const accMin = moveAccuracy(100, 0);
    assert(accMin >= 0 && accMin <= 100, `accMin was ${accMin}, expected in [0, 100]`);

    const accInverse = moveAccuracy(20, 80);
    assert(accInverse >= 99.9 && accInverse <= 100, `accInverse was ${accInverse}, expected in [99.9, 100]`);

    console.log("✓ Test 5: moveAccuracy(60, 60) ≈ 100; moveAccuracy(80, 20) < 20; bounded in [0, 100]");
  }

  // Test 6: gameAccuracy([]) === null; gameAccuracy([100,100,100]) ≈ 100; gameAccuracy([100,100,10]) < plain mean
  {
    assert.strictEqual(gameAccuracy([]), null, "Empty array must return null");
    assert.strictEqual(gameAccuracy(null), null, "Null array must return null");

    const perfectGame = gameAccuracy([100, 100, 100]);
    assert(Math.abs(perfectGame - 100) < 0.1, `perfectGame was ${perfectGame}, expected ≈ 100`);

    const mixed = [100, 100, 10];
    const plainMean = (100 + 100 + 10) / 3;
    const mixedGame = gameAccuracy(mixed);
    assert(mixedGame < plainMean, `mixedGame (${mixedGame}) should be lower than plain mean (${plainMean})`);

    console.log("✓ Test 6: gameAccuracy empty=null, [100,100,100] ≈ 100, [100,100,10] < plain mean");
  }

  // Test 7: basicLabel boundaries
  {
    assert.strictEqual(basicLabel(0, true), "BEST");
    assert.strictEqual(basicLabel(0.01, false), "EXCELLENT");
    assert.strictEqual(basicLabel(0.02, false), "EXCELLENT");
    assert.strictEqual(basicLabel(0.03, false), "GOOD");
    assert.strictEqual(basicLabel(0.07, false), "INACCURACY");
    assert.strictEqual(basicLabel(0.15, false), "MISTAKE");
    assert.strictEqual(basicLabel(0.25, false), "BLUNDER");
    assert.strictEqual(basicLabel(-0.01, false), "EXCELLENT");
    console.log("✓ Test 7: basicLabel boundaries verified (BEST, EXCELLENT, GOOD, INACCURACY, MISTAKE, BLUNDER)");
  }

  // Test 8: classifyMove FORCED: legalMoveCount 1 → "FORCED" regardless of evals
  {
    const resForced = classifyMove({
      color: "w",
      rating: 1200,
      bestCpWhite: 0,
      playedCpWhite: -500,
      playedUci: "e2e4",
      bestUci: "d2d4",
      legalMoveCount: 1,
    });
    assert.strictEqual(resForced.label, "FORCED");
    console.log("✓ Test 8: classifyMove FORCED: legalMoveCount 1 → 'FORCED' regardless of evals");
  }

  // Test 9: classifyMove best move: playedUci === bestUci with slightly different cps → "BEST" and epLoss === 0
  {
    const resBest = classifyMove({
      color: "w",
      rating: 1200,
      bestCpWhite: 50,
      playedCpWhite: 30,
      playedUci: "e2e4",
      bestUci: "e2e4",
      legalMoveCount: 20,
    });
    assert.strictEqual(resBest.label, "BEST");
    assert.strictEqual(resBest.epLoss, 0, `epLoss must be 0 for best move, got ${resBest.epLoss}`);
    console.log("✓ Test 9: classifyMove best move: playedUci === bestUci → 'BEST' and epLoss === 0");
  }

  // Test 10: Equal position blunder: White, rating 1200, bestCpWhite +20, playedCpWhite -600 → "BLUNDER"
  let res10;
  {
    res10 = classifyMove({
      color: "w",
      rating: 1200,
      bestCpWhite: 20,
      playedCpWhite: -600,
      playedUci: "e2e4",
      bestUci: "d2d4",
      legalMoveCount: 20,
    });
    assert.strictEqual(res10.label, "BLUNDER", `Expected BLUNDER but got ${res10.label}`);
    console.log("✓ Test 10: Equal position blunder: White +20 -> -600 yields 'BLUNDER'");
    console.log(`   [Test 10 values] epBefore: ${res10.epBefore}, epAfter: ${res10.epAfter}, epLoss: ${res10.epLoss}, label: "${res10.label}"`);
  }

  // Test 11: Already winning, same cp drop is milder: White, rating 1200, bestCpWhite +1500, playedCpWhite +900 → label is NOT "BLUNDER"
  let res11;
  {
    res11 = classifyMove({
      color: "w",
      rating: 1200,
      bestCpWhite: 1500,
      playedCpWhite: 900,
      playedUci: "e2e4",
      bestUci: "d2d4",
      legalMoveCount: 20,
    });
    assert.notStrictEqual(res11.label, "BLUNDER", `Expected NOT BLUNDER but got ${res11.label}`);
    console.log(`✓ Test 11: Already winning milder drop (+1500 -> +900): label '${res11.label}' is NOT 'BLUNDER'`);
    console.log(`   [Test 11 values] epBefore: ${res11.epBefore}, epAfter: ${res11.epAfter}, epLoss: ${res11.epLoss}, label: "${res11.label}"`);
  }

  // Test 12: Black perspective: Black, rating 1200, bestCpWhite -20 (equal-ish), playedCpWhite +600 (good for White) → "BLUNDER"
  let res12;
  {
    res12 = classifyMove({
      color: "b",
      rating: 1200,
      bestCpWhite: -20,
      playedCpWhite: 600,
      playedUci: "e7e5",
      bestUci: "c7c5",
      legalMoveCount: 20,
    });
    assert.strictEqual(res12.label, "BLUNDER", `Expected BLUNDER for Black but got ${res12.label}`);
    console.log("✓ Test 12: Black perspective: Black -20 -> +600 yields 'BLUNDER'");
    console.log(`   [Test 12 values] epBefore: ${res12.epBefore}, epAfter: ${res12.epAfter}, epLoss: ${res12.epLoss}, label: "${res12.label}"`);
  }

  // Test 13: Small loss: White, rating 1500, bestCpWhite +40, playedCpWhite +20 → "EXCELLENT" or "GOOD" (not worse)
  let res13;
  {
    res13 = classifyMove({
      color: "w",
      rating: 1500,
      bestCpWhite: 40,
      playedCpWhite: 20,
      playedUci: "g1f3",
      bestUci: "e2e4",
      legalMoveCount: 20,
    });
    assert(["EXCELLENT", "GOOD"].includes(res13.label), `Expected EXCELLENT or GOOD, got ${res13.label}`);
    console.log(`✓ Test 13: Small loss (+40 -> +20, rating 1500) yields '${res13.label}' (not worse)`);
    console.log(`   [Test 13 values] epBefore: ${res13.epBefore}, epAfter: ${res13.epAfter}, epLoss: ${res13.epLoss}, label: "${res13.label}"`);
  }

  // Test 14: Returned numbers are finite and in range: epBefore/epAfter in [0,1], accuracy in [0,100]
  {
    const sampleTests = [
      res10, res11, res12, res13,
      classifyMove({ color: "w", rating: 400, bestCpWhite: 10000, playedCpWhite: -10000, playedUci: "a2a3", bestUci: "e2e4", legalMoveCount: 5 }),
      classifyMove({ color: "b", rating: 2800, bestCpWhite: -5000, playedCpWhite: 0, playedUci: "a7a6", bestUci: "e7e5", legalMoveCount: 15 }),
      classifyMove({ color: "w", rating: null, bestCpWhite: 0, playedCpWhite: 0, playedUci: "e2e4", bestUci: "e2e4", legalMoveCount: 20 }),
    ];

    for (const r of sampleTests) {
      assert(Number.isFinite(r.epBefore) && r.epBefore >= 0 && r.epBefore <= 1, `Invalid epBefore: ${r.epBefore}`);
      assert(Number.isFinite(r.epAfter) && r.epAfter >= 0 && r.epAfter <= 1, `Invalid epAfter: ${r.epAfter}`);
      assert(Number.isFinite(r.epLoss) && r.epLoss >= 0 && r.epLoss <= 1, `Invalid epLoss: ${r.epLoss}`);
      assert(Number.isFinite(r.winBefore) && r.winBefore >= 0 && r.winBefore <= 100, `Invalid winBefore: ${r.winBefore}`);
      assert(Number.isFinite(r.winAfter) && r.winAfter >= 0 && r.winAfter <= 100, `Invalid winAfter: ${r.winAfter}`);
      assert(Number.isFinite(r.accuracy) && r.accuracy >= 0 && r.accuracy <= 100, `Invalid accuracy: ${r.accuracy}`);
    }
    console.log("✓ Test 14: Returned numbers are finite and in valid ranges: ep in [0,1], accuracy in [0,100]");
  }

  console.log("==================================================");
  console.log("All classify tests passed");
  console.log("==================================================");
}

try {
  runTests();
  process.exit(0);
} catch (err) {
  console.error("❌ Test failed:", err.message);
  process.exit(1);
}
