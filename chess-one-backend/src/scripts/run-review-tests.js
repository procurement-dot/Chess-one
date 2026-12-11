const path = require("path");
const assert = require("assert");
const { spawn } = require("child_process");
const prisma = require("../config/database");

const BACKEND_ROOT = path.resolve(__dirname, "..", "..");

const TEST_SCRIPTS = [
  "src/test-analysis-engine.js",
  "src/test-review-classify.js",
  "src/test-analyse-game.js",
  "src/test-game-review-model.js",
  "src/test-game-review-service.js",
  "src/test-review-socket.js",
  "src/test-review-api.js",
  "src/test-ai-review-integration.js",
  "src/test-review-recovery.js",
  "src/test-review-security.js",
  "src/test-review-e2e.js",
];

function runScript(scriptRelPath) {
  return new Promise((resolve) => {
    const start = Date.now();
    console.log(`\n============================================================`);
    console.log(`▶ RUNNING: ${scriptRelPath}`);
    console.log(`============================================================`);

    const child = spawn(process.execPath, [scriptRelPath], {
      cwd: BACKEND_ROOT,
      stdio: "inherit",
      env: process.env,
    });

    child.on("close", (code) => {
      const durationMs = Date.now() - start;
      resolve({
        script: scriptRelPath,
        passed: code === 0,
        exitCode: code,
        durationMs,
      });
    });

    child.on("error", (err) => {
      const durationMs = Date.now() - start;
      console.error(`Failed to launch ${scriptRelPath}:`, err);
      resolve({
        script: scriptRelPath,
        passed: false,
        exitCode: 1,
        durationMs,
      });
    });
  });
}

async function verifyNoTestDataLeft() {
  try {
    await prisma.$connect();
    await prisma.user.findFirst();
  } catch (err) {
    console.warn(
      `\n⚠️  DB cleanup check skipped (live DB unreachable: ${err.code || err.message})`
    );
    return { checked: false };
  }

  try {
    const lingeringReviews = await prisma.gameReview.findMany({
      where: {
        game: {
          OR: [
            { whitePlayer: { email: { endsWith: "@review-test.local" } } },
            { blackPlayer: { email: { endsWith: "@review-test.local" } } },
            { creator: { email: { endsWith: "@review-test.local" } } },
          ],
        },
      },
      select: { id: true, gameId: true },
    });

    assert.strictEqual(
      lingeringReviews.length,
      0,
      `Found ${lingeringReviews.length} leftover GameReview rows belonging to *@review-test.local users`
    );

    const lingeringUsers = await prisma.user.count({
      where: { email: { endsWith: "@review-test.local" } },
    });

    assert.strictEqual(
      lingeringUsers,
      0,
      `Found ${lingeringUsers} leftover *@review-test.local test users`
    );

    console.log("\n✓ Database hygiene check passed: 0 lingering @review-test.local reviews or users.");
    return { checked: true };
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

async function main() {
  const totalStart = Date.now();
  const results = [];

  for (const script of TEST_SCRIPTS) {
    const res = await runScript(script);
    results.push(res);
  }

  let cleanupFailed = false;
  try {
    await verifyNoTestDataLeft();
  } catch (err) {
    console.error(`\n❌ Cleanup assertion failed: ${err.message}`);
    cleanupFailed = true;
  }

  const totalSec = ((Date.now() - totalStart) / 1000).toFixed(2);

  console.log("\n============================================================");
  console.log("📊 GAME REVIEW TEST SUITE SUMMARY");
  console.log("============================================================");
  console.log(
    `${"Script".padEnd(36)} | ${"Status".padEnd(8)} | ${"Duration".padStart(10)}`
  );
  console.log(`${"-".repeat(36)}-+-${"-".repeat(8)}-+-${"-".repeat(10)}`);

  let failCount = 0;
  for (const r of results) {
    const status = r.passed ? "PASS" : "FAIL";
    if (!r.passed) failCount++;
    const durStr = `${(r.durationMs / 1000).toFixed(2)}s`;
    console.log(`${r.script.padEnd(36)} | ${status.padEnd(8)} | ${durStr.padStart(10)}`);
  }

  console.log(`${"-".repeat(36)}-+-${"-".repeat(8)}-+-${"-".repeat(10)}`);
  console.log(`Total: ${results.length} scripts | Passed: ${results.length - failCount} | Failed: ${failCount} | Total time: ${totalSec}s`);
  console.log("============================================================\n");

  if (failCount > 0 || cleanupFailed) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error("Runner fatal error:", err);
  process.exit(1);
});
