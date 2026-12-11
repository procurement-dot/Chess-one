const express = require("express");
const router = express.Router();
const gameController = require("../controllers/game.controller");
const invitationController = require("../controllers/invitation.controller");
const { requireAuth, optionalAuth } = require("../middleware/auth.middleware");
const {
  createGameSchema,
  makeMoveSchema,
  aiMoveSchema,
  validate: validateGame,
} = require("../validators/game.validator");
const {
  createInvitationSchema,
  validate: validateInvitation,
} = require("../validators/invitation.validator");

// Game creation & listing
router.post("/", requireAuth, validateGame(createGameSchema), gameController.createGame);
router.get("/my-games", requireAuth, gameController.getMyGames);

// Game state & details (allow optionalAuth so game board view never fails with 401)
router.get("/:gameId", optionalAuth, gameController.getGame);
router.get("/:gameId/state", optionalAuth, gameController.getGameState);
router.post("/:gameId/join", requireAuth, gameController.joinGame);
router.post("/:gameId/cancel", requireAuth, gameController.cancelGame);

// Invitation initiation via game endpoint
router.post(
  "/:gameId/invite",
  requireAuth,
  validateInvitation(createInvitationSchema),
  invitationController.createInvitation
);

// Moves & gameplay
router.post("/:gameId/moves", requireAuth, validateGame(makeMoveSchema), gameController.makeMove);
router.post("/:gameId/ai-move", optionalAuth, validateGame(aiMoveSchema), gameController.getAiMove);
router.get("/:gameId/moves", optionalAuth, gameController.getGameMoves);
router.get("/:gameId/pgn", optionalAuth, gameController.getGamePgn);
router.get("/:gameId/result", optionalAuth, gameController.getGameResult);
router.post("/:gameId/finish-ai", optionalAuth, gameController.finishAiGame);
// Legacy endpoint used by AiReviewModal. New clients should use POST/GET /:gameId/review.
router.post("/:gameId/ai-review", requireAuth, gameController.getAiReview);

/**
 * Game Review API (Milestone 2):
 *
 * @route   POST /api/games/:gameId/review
 * @desc    Request asynchronous full game review analysis
 * @access  Private (Authenticated game participants or Admin)
 *
 * @route   GET /api/games/:gameId/review
 * @desc    Get review status or completed review payload
 * @access  Private (Authenticated game participants or Admin)
 *
 * Success Response (200 OK / 202 Accepted):
 * {
 *   "success": true,
 *   "data": {
 *     "gameId": 123,
 *     "status": "PENDING" | "RUNNING" | "DONE" | "FAILED",
 *     "progress": 0-100,
 *     "depth": 14,
 *     "reviewVersion": 1,
 *     "error": null | "message",
 *     "review": null | {
 *       "accuracyWhite": 92.5,
 *       "accuracyBlack": 41.2,
 *       "whiteRating": 1200,
 *       "blackRating": 1200,
 *       "openingName": "King's Pawn Game",
 *       "openingEco": "C20",
 *       "counts": { "w": { ... }, "b": { ... } },
 *       "evalGraph": [ ... ],
 *       "keyMoments": [ ... ],
 *       "coach": {
 *         "summary": "...",
 *         "verdict": "...",
 *         "keyTakeaway": "...",
 *         "coachRating": 1200,
 *         "turningPoint": { ... }
 *       },
 *       "moves": [
 *         {
 *           "ply": 1,
 *           "moveNumber": 1,
 *           "color": "w",
 *           "san": "e4",
 *           "uci": "e2e4",
 *           "fenBefore": "...",
 *           "fenAfter": "...",
 *           "evalBefore": 0.2,
 *           "evalAfter": 0.25,
 *           "bestMove": { "san": "e4", "uci": "e2e4", "pv": "e2e4 e7e5" },
 *           "alternatives": [ ... ],
 *           "label": "BEST",
 *           "epBefore": 0.52,
 *           "epAfter": 0.53,
 *           "epLoss": 0.0,
 *           "winBefore": 52,
 *           "winAfter": 53,
 *           "accuracy": 100
 *         }
 *       ]
 *     },
 *     "createdAt": "2026-11-28T12:00:00.000Z",
 *     "finishedAt": "2026-11-28T12:00:04.000Z"
 *   }
 * }
 *
 * Error Response (401 / 403 / 404 / 409 / 429):
 * {
 *   "success": false,
 *   "error": {
 *     "code": "UNAUTHORIZED" | "FORBIDDEN" | "GAME_NOT_FOUND" | "REVIEW_NOT_FOUND" | "GAME_NOT_FINISHED" | "GAME_TOO_SHORT" | "TOO_MANY_REVIEWS",
 *     "message": "Human readable error description"
 *   }
 * }
 */
router.post("/:gameId/review", requireAuth, gameController.requestReview);
router.get("/:gameId/review", requireAuth, gameController.getReview);

// End game actions: resign, abort & draws
router.post("/:gameId/abort", requireAuth, gameController.abortGame);
router.post("/:gameId/resign", requireAuth, gameController.resign);
router.post("/:gameId/draw-offer", requireAuth, gameController.offerDraw);
router.post("/:gameId/draw-accept", requireAuth, gameController.acceptDraw);
router.post("/:gameId/draw-reject", requireAuth, gameController.rejectDraw);

module.exports = router;
