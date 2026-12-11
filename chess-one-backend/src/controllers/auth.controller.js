const authService = require("../services/auth.service");

class AuthController {
  /**
   * POST /api/auth/google
   * Public endpoint to authenticate with Google ID Token
   */
  async googleAuth(req, res, next) {
    try {
      const { idToken, name, avatarUrl } = req.validatedBody || req.body;
      const result = await authService.authenticateWithGoogle(idToken, { name, avatarUrl });

      return res.status(200).json({
        success: true,
        token: result.token,
        user: result.user,
        data: {
          token: result.token,
          user: result.user,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/auth/organizer/register
   * Public endpoint to create a new Organizer account with email and password
   */
  async registerOrganizer(req, res, next) {
    try {
      const { name, email, password } = req.validatedBody || req.body;
      const result = await authService.registerOrganizer({ name, email, password });

      return res.status(201).json({
        success: true,
        token: result.token,
        user: result.user,
        data: {
          token: result.token,
          user: result.user,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/auth/login
   * Public endpoint to sign in with email and password
   */
  async login(req, res, next) {
    try {
      const { email, password } = req.validatedBody || req.body;
      const result = await authService.loginWithPassword({ email, password });

      return res.status(200).json({
        success: true,
        token: result.token,
        user: result.user,
        data: {
          token: result.token,
          user: result.user,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/auth/me
   * Protected endpoint to get current authenticated user profile
   */
  async getMe(req, res, next) {
    try {
      const user = await authService.getUserById(req.user.id);

      return res.status(200).json({
        success: true,
        data: {
          user,
        },
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new AuthController();
