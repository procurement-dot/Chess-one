const prisma = require("../config/database");
const { verifyToken, generateToken } = require("../utils/jwt");
const { touchRestPresence } = require("../config/socket");

function resolveOfflineDevUser(decoded, userStore) {
  if (process.env.NODE_ENV === "production") return null;
  const parsedId = parseInt(decoded?.userId || decoded?.id, 10);
  if (isNaN(parsedId)) return null;

  let fallback = userStore.getUser(parsedId);
  if (!fallback && decoded.email) {
    fallback = userStore.getUserByEmail(decoded.email);
  }
  if (!fallback) {
    fallback = {
      id: parsedId,
      name: decoded.name || (decoded.email ? decoded.email.split("@")[0] : `Player ${parsedId}`),
      email: decoded.email || `player${parsedId}@chessone.local`,
      avatarUrl: decoded.avatarUrl || null,
      role: decoded.role || "STUDENT",
      rating: decoded.rating || 1200,
    };
  }
  userStore.upsertUser(fallback);
  return fallback;
}

/**
 * Authoritative user authentication middleware
 * Requires a valid ChessOne JWT in the Authorization header:
 * Authorization: Bearer <ChessOne JWT>
 */
async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      return res.status(401).json({
        success: false,
        error: {
          code: "UNAUTHORIZED",
          message: "Authentication required: Missing Authorization header",
        },
      });
    }

    if (!authHeader.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        error: {
          code: "UNAUTHORIZED",
          message: "Authentication required: Malformed Authorization header. Expected 'Bearer <token>'",
        },
      });
    }

    const token = authHeader.split(" ")[1]?.trim();
    if (!token) {
      return res.status(401).json({
        success: false,
        error: {
          code: "UNAUTHORIZED",
          message: "Authentication required: Token is empty",
        },
      });
    }

    let decoded;
    try {
      decoded = verifyToken(token);
    } catch (err) {
      const isExpired = err.name === "TokenExpiredError";
      return res.status(401).json({
        success: false,
        error: {
          code: isExpired ? "TOKEN_EXPIRED" : "UNAUTHORIZED",
          message: isExpired
            ? "Authentication token has expired"
            : "Invalid authentication token",
        },
      });
    }

    const userId = decoded.userId || decoded.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        error: {
          code: "UNAUTHORIZED",
          message: "Invalid token payload: missing user ID",
        },
      });
    }

    // Verify user exists in database
    let user = null;
    const userStore = require("../store/user.store");

    try {
      user = await prisma.user.findUnique({
        where: { id: parseInt(userId, 10) },
        select: {
          id: true,
          name: true,
          email: true,
          avatarUrl: true,
          role: true,
          rating: true,
        },
      });
    } catch (dbErr) {
      console.warn("[AuthMiddleware] Database query failed:", dbErr.message);
      user = resolveOfflineDevUser(decoded, userStore);
      if (!user) {
        return res.status(503).json({
          success: false,
          error: {
            code: "SERVICE_UNAVAILABLE",
            message: "Database unavailable",
          },
        });
      }
    }

    if (!user) {
      return res.status(401).json({
        success: false,
        error: {
          code: "UNAUTHORIZED",
          message: "Authenticated user no longer exists",
        },
      });
    }

    userStore.upsertUser(user);
    touchRestPresence(user.id);

    // Attach verified user to request with integer id
    req.user = {
      ...user,
      role: user.role,
      id: parseInt(user.id, 10),
    };

    next();
  } catch (error) {
    next(error);
  }
}

/**
 * Optional authentication middleware:
 * Populates req.user if a valid token is present, but allows guest requests through.
 */
async function optionalAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      req.user = null;
      return next();
    }

    const token = authHeader.split(" ")[1]?.trim();
    if (!token) {
      req.user = null;
      return next();
    }

    let decoded;
    try {
      decoded = verifyToken(token);
    } catch {
      req.user = null;
      return next();
    }

    const userId = decoded.userId || decoded.id;
    if (!userId) {
      req.user = null;
      return next();
    }

    let user = null;
    const userStore = require("../store/user.store");

    try {
      user = await prisma.user.findUnique({
        where: { id: parseInt(userId, 10) },
        select: {
          id: true,
          name: true,
          email: true,
          avatarUrl: true,
          role: true,
          rating: true,
        },
      });
    } catch (dbErr) {
      user = resolveOfflineDevUser(decoded, userStore);
    }

    if (!user) {
      req.user = null;
      return next();
    }

    userStore.upsertUser(user);
    touchRestPresence(user.id);

    req.user = {
      ...user,
      role: user.role,
      id: parseInt(user.id, 10),
    };

    next();
  } catch (error) {
    req.user = null;
    next();
  }
}

const { forbidden, unauthorized } = require("./rbac.middleware");

/**
 * Reusable RBAC guard middleware
 */
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return unauthorized(res);
    }
    if (!roles.includes(req.user.role)) {
      return forbidden(res);
    }
    next();
  };
}

module.exports = {
  requireAuth,
  optionalAuth,
  authenticate: requireAuth, // Backward-compatibility
  generateToken, // Backward-compatibility
  requireRole,
};
