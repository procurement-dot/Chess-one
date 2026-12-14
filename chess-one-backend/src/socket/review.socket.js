const { emitToUser } = require("../config/socket");
const gameReviewService = require("../services/review/game-review.service");
const { AppError } = require("../middleware/error.middleware");

let bridgeRegistered = false;

/**
 * Register global event bridge from gameReviewService to Socket.IO.
 * Called once at server start.
 */
function registerReviewEventBridge() {
  if (bridgeRegistered) return;
  bridgeRegistered = true;

  gameReviewService.reviewEvents.on("progress", ({ gameId, userIds, progress }) => {
    try {
      if (Array.isArray(userIds)) {
        for (const id of userIds) {
          if (id !== null && id !== undefined) {
            emitToUser(id, "review:progress", { gameId, progress });
          }
        }
      }
    } catch (err) {
      console.warn("[ReviewSocket] Error broadcasting progress event:", err.message);
    }
  });

  gameReviewService.reviewEvents.on("done", ({ gameId, userIds }) => {
    try {
      if (Array.isArray(userIds)) {
        for (const id of userIds) {
          if (id !== null && id !== undefined) {
            emitToUser(id, "review:done", { gameId });
          }
        }
      }
    } catch (err) {
      console.warn("[ReviewSocket] Error broadcasting done event:", err.message);
    }
  });

  gameReviewService.reviewEvents.on("failed", ({ gameId, userIds, message }) => {
    try {
      if (Array.isArray(userIds)) {
        for (const id of userIds) {
          if (id !== null && id !== undefined) {
            emitToUser(id, "review:failed", { gameId, message: message || "Review analysis failed" });
          }
        }
      }
    } catch (err) {
      console.warn("[ReviewSocket] Error broadcasting failed event:", err.message);
    }
  });
}

/**
 * Register per-connection Socket.IO review handlers.
 * Allows clients to query live review status upon (re)connection.
 */
function registerReviewHandlers(io, socket) {
  socket.on("review:status", async (payload = {}, callback) => {
    const reply = (result) => {
      if (typeof callback === "function") {
        callback(result);
      } else {
        socket.emit("review:status", result);
      }
    };

    try {
      if (!payload || payload.gameId === undefined || payload.gameId === null || payload.gameId === "") {
        return reply({ ok: false, code: "BAD_REQUEST", message: "gameId is required" });
      }

      if (!socket.userId) {
        return reply({ ok: false, code: "UNAUTHORIZED" });
      }

      const role = socket.data?.user?.role || "STUDENT";
      const user = { id: socket.userId, role };

      const review = await gameReviewService.getReview(payload.gameId, user);

      // Return concise status information only — never send the heavy review data over sockets
      return reply({
        ok: true,
        gameId: review.gameId,
        status: review.status,
        progress: review.progress,
        error: review.error || null,
      });
    } catch (err) {
      if (err instanceof AppError || (err.statusCode && err.code)) {
        return reply({ ok: false, code: err.code, message: err.message });
      }
      console.error("[ReviewSocket] review:status error:", err);
      return reply({ ok: false, code: "INTERNAL_ERROR" });
    }
  });
}

module.exports = {
  registerReviewEventBridge,
  registerReviewHandlers,
};
