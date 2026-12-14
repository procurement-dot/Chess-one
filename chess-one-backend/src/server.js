const http = require("http");
const app = require("./app");
const config = require("./config/env");
const { initializeSocket } = require("./socket");

const server = http.createServer(app);
const io = initializeSocket(server);

// Only listen if executed directly (e.g., node src/server.js)
if (require.main === module) {
  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(
        `Port ${config.PORT} is already in use. Stop the existing server or set PORT to a free port.`
      );
      process.exitCode = 1;
      return;
    }

    throw err;
  });

  server.listen(config.PORT, () => {
    console.log(`🚀 ChessOne Live Match Server listening on port ${config.PORT}`);
    console.log(`   Health: http://localhost:${config.PORT}/health`);
    console.log(`   Environment: ${config.NODE_ENV}`);

    const gameReviewService = require("./services/review/game-review.service");
    gameReviewService.recoverOnStartup().catch((err) => {
      console.error("[GameReview] Startup recovery failed:", err);
    });
  });

  const shutdown = async (signal) => {
    console.log(`Received ${signal}. Starting graceful shutdown...`);
    const forceTimer = setTimeout(() => {
      console.error("Graceful shutdown timed out (5s), forcing exit.");
      process.exit(0);
    }, 5000);
    forceTimer.unref();

    try {
      const gameReviewService = require("./services/review/game-review.service");
      await gameReviewService.stop();
    } catch (err) {
      console.error("[GameReview] Error stopping review service:", err);
    }

    server.close(() => {
      clearTimeout(forceTimer);
      console.log("HTTP server closed. Exiting process.");
      process.exit(0);
    });
  };

  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
}

module.exports = {
  server,
  app,
  io,
};
