const express = require("express");
const router = express.Router();
const authController = require("../controllers/auth.controller");
const { requireAuth } = require("../middleware/auth.middleware");
const {
  googleAuthSchema,
  registerOrganizerSchema,
  loginPasswordSchema,
  validate,
} = require("../validators/auth.validator");

/**
 * Public route to authenticate with Google ID token
 * POST /api/auth/google
 * Body: { idToken: "..." }
 */
router.post("/google", validate(googleAuthSchema), authController.googleAuth);

/**
 * Public route to register a new Organizer account
 * POST /api/auth/organizer/register
 * Body: { name, email, password }
 */
router.post(
  "/organizer/register",
  validate(registerOrganizerSchema),
  authController.registerOrganizer
);

/**
 * Public route to sign in with email and password
 * POST /api/auth/login
 * Body: { email, password }
 */
router.post("/login", validate(loginPasswordSchema), authController.login);

/**
 * Protected route to get authenticated user profile
 * GET /api/auth/me
 * Header: Authorization: Bearer <ChessOne JWT>
 */
router.get("/me", requireAuth, authController.getMe);

module.exports = router;
