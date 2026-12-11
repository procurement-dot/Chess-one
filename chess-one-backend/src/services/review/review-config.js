module.exports = {
  REVIEW_VERSION: 1,                       // bump when classify logic changes
  REVIEW_DEPTH: parseInt(process.env.REVIEW_DEPTH || "14", 10),
  REVIEW_MULTIPV: 3,
  ENGINE_VERSION: "stockfish-lite-single",
  MIN_PLIES: 2,
  MAX_ATTEMPTS: 3,
  PROGRESS_STEP: 10,                       // persist/emit progress every 10%
  MAX_ACTIVE_REVIEWS_PER_USER: 3,          // max concurrent active reviews per non-admin
  AI_REVIEW_WAIT_MS: 110000,               // max time legacy endpoint waits for review (ms)
  AUTO_REVIEW_ENABLED: process.env.AUTO_REVIEW_ENABLED !== "false",   // default on
  AUTO_REVIEW_MIN_PLIES: 4,
  AUTO_QUEUE_MAX: 50,                      // max automatic jobs waiting in memory
};
