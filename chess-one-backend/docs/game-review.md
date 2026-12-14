# Game Review System — Backend Architecture & Reference

## Architecture

```
POST /api/games/:id/review ─┐
POST /api/games/:id/ai-review (legacy adapter, waits up to AI_REVIEW_WAIT_MS)
game-end applyRating hooks ──┼─▶ GameReview row (PENDING)
recoverOnStartup() ─────────┘       │
                                    ▼
                        Two-Priority FIFO Queue (1 job at a time)
                        ├── highQueue (user requests + promotion)
                        └── lowQueue  (auto-review + auto recovery)
                                    │
                                    ▼
                        AnalysisEngineService (dedicated Stockfish lite-single)
                                    │
                                    ▼
                        classify.js (EP / Win% / Accuracy / Label)
                                    │
                                    ▼
                        coach-text.js (deterministic stats + optional OpenRouter)
                                    │
                                    ▼
                        Prisma GameReview (status=DONE) ──▶ reviewEvents ──▶ Socket.IO (user:<id>)
```

## HTTP API Reference

All endpoints require `Authorization: Bearer <JWT>`. Access is restricted to game participants (`whitePlayerId`, `blackPlayerId`, `createdBy`) or `ADMIN`. Client-supplied `moves` in request bodies are ignored.

### `POST /api/games/:gameId/review`
Requests or retrieves a review. Accepts numeric ID or `gameCode`.
- **202 Accepted** (`PENDING` or `RUNNING`), **200 OK** (`DONE` with matching `REVIEW_VERSION`, or terminal `FAILED` with `attempts >= MAX_ATTEMPTS`).

### `GET /api/games/:gameId/review`
Returns current review state. Sets `Cache-Control: private, max-age=60` when `DONE`, else `no-store`.

**Example `DONE` Response (`200 OK`):**
```json
{
  "success": true,
  "data": {
    "gameId": 1,
    "status": "DONE",
    "progress": 100,
    "depth": 14,
    "reviewVersion": 1,
    "error": null,
    "review": {
      "accuracyWhite": 90.6,
      "accuracyBlack": 42.5,
      "whiteRating": 1200,
      "blackRating": 1250,
      "counts": { "w": { "BEST": 2, "GOOD": 1, "INACCURACY": 1 }, "b": { "BEST": 1, "GOOD": 1, "BLUNDER": 1 } },
      "evalGraph": [39, 36, 44, 7, 29, -29, 1000, 1000],
      "keyMoments": [{ "ply": 6, "color": "b", "san": "Nf6", "label": "BLUNDER", "epLoss": 0.5285 }],
      "coach": { "summary": "...", "verdict": "...", "keyTakeaway": "...", "coachRating": "Beginner", "turningPoint": "..." },
      "moves": [
        { "ply": 1, "moveNumber": 1, "color": "w", "san": "e4", "uci": "e2e4", "label": "BEST", "epLoss": 0, "accuracy": 100 },
        { "ply": 2, "moveNumber": 1, "color": "b", "san": "e5", "uci": "e7e5", "label": "BEST", "epLoss": 0, "accuracy": 100 }
      ]
    },
    "createdAt": "2026-12-07T07:50:00.000Z",
    "finishedAt": "2026-12-07T07:50:04.000Z"
  }
}
```

### `POST /api/games/:gameId/ai-review` (Legacy)
Bridges `AiReviewModal` to the `GameReview` queue/cache; returns `{ success: true, data: { review: { summary, verdict, coachRating, accuracyWhite, accuracyBlack, bestMoves, worstMoves, turningPoint, keyTakeaway, moves, counts, evalGraph, depth, timingMs } } }` (and top-level `review`).

### Statuses & Error Codes
- **Statuses**: `PENDING`, `RUNNING`, `DONE`, `FAILED`
- **HTTP Errors**: `401 UNAUTHORIZED` / `TOKEN_EXPIRED`, `403 FORBIDDEN`, `404 GAME_NOT_FOUND` / `REVIEW_NOT_FOUND`, `409 GAME_NOT_FINISHED` / `GAME_TOO_SHORT`, `429 TOO_MANY_REVIEWS`, `503 REVIEW_FAILED` / `REVIEW_PENDING` (legacy wait timeout)

## Socket.IO Events

- Server -> Client (`user:<id>`):
  - `review:progress` — `{ gameId, progress }` (emitted in `PROGRESS_STEP` increments)
  - `review:done` — `{ gameId }` (client then fetches full payload via `GET /review`)
  - `review:failed` — `{ gameId, message }`
- Client -> Server (`review:status`):
  - Request: `socket.emit("review:status", { gameId }, ack)`
  - Response (success): `{ ok: true, gameId, status, progress, error }`
  - Response (error): `{ ok: false, code: "BAD_REQUEST" | "UNAUTHORIZED" | "FORBIDDEN" | "GAME_NOT_FOUND" | "REVIEW_NOT_FOUND", message }`

## Move Classification Rules

| Label | Condition (`classify.js`) |
| :--- | :--- |
| `FORCED` | `legalMoveCount === 1` (checked before EP thresholds) |
| `BEST` | `playedUci === bestUci` (`epLoss` forced to `0`) |
| `EXCELLENT` | `epLoss <= 0.02` |
| `GOOD` | `0.02 < epLoss <= 0.05` |
| `INACCURACY` | `0.05 < epLoss <= 0.10` |
| `MISTAKE` | `0.10 < epLoss <= 0.20` |
| `BLUNDER` | `epLoss > 0.20` |

> Note: `BOOK`, `BRILLIANT`, `GREAT`, and `MISS` exist in `LABELS` and `counts`, and are planned for Milestone 5.

## Configuration & Environment Variables (`review-config.js`)

| Constant | Default / Env Var | Meaning |
| :--- | :--- | :--- |
| `REVIEW_VERSION` | `1` | Schema/logic version; bump to recompute stale reviews on demand |
| `REVIEW_DEPTH` | `process.env.REVIEW_DEPTH \|\| "14"` | Stockfish search depth per position |
| `REVIEW_MULTIPV` | `3` | Top candidate lines returned per position |
| `ENGINE_VERSION` | `"stockfish-lite-single"` | Engine binary identifier stored on `GameReview` |
| `MIN_PLIES` | `2` | Minimum half-moves required to request a review |
| `MAX_ATTEMPTS` | `3` | Retry limit across failures and crash recovery |
| `PROGRESS_STEP` | `10` | Minimum percentage delta between DB writes / socket progress emits |
| `MAX_ACTIVE_REVIEWS_PER_USER` | `3` | Max concurrent `PENDING`/`RUNNING` reviews for non-admins |
| `AI_REVIEW_WAIT_MS` | `110000` | Legacy `/ai-review` max wait timeout (ms) before returning `503` |
| `AUTO_REVIEW_ENABLED` | `process.env.AUTO_REVIEW_ENABLED !== "false"` | Enables automatic background queueing when games end |
| `AUTO_REVIEW_MIN_PLIES` | `4` | Minimum plies required for automatic background review |
| `AUTO_QUEUE_MAX` | `50` | Max automatic jobs held in `lowQueue` in memory |

## Operations & Testing

- **Run all review tests**: `npm run test:review` (executes all unit, integration, API, socket, recovery, security, and E2E suites and checks DB hygiene).
- **Re-run reviews after changing classification**: Increment `REVIEW_VERSION` in `src/services/review/review-config.js`. Existing `DONE` rows with an older `reviewVersion` will automatically reset to `PENDING` and re-run on the next `POST /review` request.
