const prisma = require("../config/database");
const { verifyGoogleIdToken } = require("./google-auth.service");
const { generateToken } = require("../utils/jwt");
const { hashPassword, verifyPassword } = require("../utils/password");
const { AppError } = require("../middleware/error.middleware");
const userStore = require("../store/user.store");

// Private offline credential stores used only when Postgres is unreachable in dev
const offlineCredentials = new Map(); // normalizedEmail -> organizer record
const offlineGoogleUsers = new Map(); // normalizedEmail -> google student record
let nextOfflineUserId = 20000;
let nextOfflineGoogleId = 30000;

function isDbUnavailableError(err) {
  if (!err) return false;
  const msg = String(err.message || "");
  const driverMsg = String(err.meta?.driverAdapterError?.message || "");
  return (
    err.name === "PrismaClientInitializationError" ||
    err.code === "P1001" ||
    err.code === "P2022" ||
    err.code === "ECONNREFUSED" ||
    err.code === "ENOTFOUND" ||
    err.code === "ETIMEDOUT" ||
    err.code === "XX000" ||
    msg.includes("Can't reach database server") ||
    msg.includes("tenant/user") ||
    driverMsg.includes("tenant/user") ||
    driverMsg.includes("DatabaseNotReachable")
  );
}

function sanitizeAuthUser(user) {
  return {
    id: parseInt(user.id, 10),
    name: user.name,
    email: user.email,
    avatarUrl: user.avatarUrl || null,
    role: user.role || "STUDENT",
    rating: user.rating ?? 1200,
    gamesPlayed: user.gamesPlayed ?? 0,
    onboardingDone: user.onboardingDone ?? true,
  };
}

class AuthService {
  /**
   * Authenticate user with Google ID token
   * Finds existing user by googleId or email, or creates a new user.
   * Returns ChessOne JWT and normalized user profile.
   */
  async authenticateWithGoogle(idToken, clientProfile = {}) {
    // 1. Verify Google ID token cryptographically
    const googleUser = await verifyGoogleIdToken(idToken);
    const { googleId, email, name, avatarUrl } = googleUser;

    const effectiveName =
      clientProfile?.name && !clientProfile.name.startsWith("Player")
        ? clientProfile.name.trim()
        : name && !name.startsWith("Player")
        ? name.trim()
        : null;

    const effectiveAvatar = clientProfile?.avatarUrl || avatarUrl || null;

    // 2. Search User by googleId first or by email in database
    let user = null;
    try {
      if (googleId) {
        user = await prisma.user.findUnique({
          where: { googleId },
        });
      }

      if (!user && email) {
        user = await prisma.user.findUnique({
          where: { email },
        });
      }

      if (user) {
        // User found - update googleId if not linked, or update avatar/name
        const updateData = {};
        if (googleId && user.googleId !== googleId) {
          updateData.googleId = googleId;
        }
        if (effectiveAvatar && !user.avatarUrl) {
          updateData.avatarUrl = effectiveAvatar;
        }
        if (effectiveName && (!user.name || user.name.startsWith("Player ") || user.name.startsWith("Player #") || user.name === "Chess Player")) {
          updateData.name = effectiveName;
        }

        if (Object.keys(updateData).length > 0) {
          try {
            user = await prisma.user.update({
              where: { id: user.id },
              data: updateData,
            });
          } catch (updateErr) {
            console.warn("[Auth] Failed to update user profile in DB:", updateErr.message);
            user = { ...user, ...updateData };
          }
        }
      } else {
        // 3. User does not exist, create safely
        try {
          user = await prisma.user.create({
            data: {
              name: effectiveName || (email ? email.split("@")[0] : "Chess Player"),
              email,
              googleId,
              avatarUrl: effectiveAvatar,
            },
          });
        } catch (createErr) {
          // If a concurrent request created the user (P2002), retrieve the created user
          if (createErr.code === "P2002") {
            user = await prisma.user.findFirst({
              where: {
                OR: [
                  ...(googleId ? [{ googleId }] : []),
                  ...(email ? [{ email }] : []),
                ],
              },
            });
            if (!user) {
              throw createErr;
            }
          } else {
            throw createErr;
          }
        }
      }
    } catch (dbErr) {
      console.warn("[Auth] Database operation failed during Google authentication, falling back to session store:", dbErr.message);
      const normalizedEmail = email ? String(email).trim().toLowerCase() : null;
      let memUser = normalizedEmail ? offlineGoogleUsers.get(normalizedEmail) : null;
      if (!memUser) {
        memUser = {
          id: nextOfflineGoogleId++,
          name: effectiveName || (email ? email.split("@")[0] : "Chess Player"),
          email: normalizedEmail || email,
          googleId,
          avatarUrl: effectiveAvatar,
          role: "STUDENT",
          rating: 1200,
          onboardingDone: true,
        };
        if (normalizedEmail) {
          offlineGoogleUsers.set(normalizedEmail, memUser);
        }
      }
      user = memUser;
    }

    // Determine authoritative display name
    const resolvedName =
      effectiveName ||
      (user && user.name && !user.name.startsWith("Player") && user.name !== "Chess Player" ? user.name : null) ||
      (email ? email.split("@")[0] : `Player ${user?.id || 1}`);

    user.name = resolvedName;

    // Always ensure user profile is saved to userStore
    if (user) {
      userStore.upsertUser({
        id: user.id,
        name: resolvedName,
        email: user.email || email,
        avatarUrl: user.avatarUrl || effectiveAvatar,
        role: user.role || "STUDENT",
        rating: user.rating || 1200,
        onboardingDone: true,
      });
    }

    // 5. Generate ChessOne JWT
    const token = generateToken(user);

    return {
      token,
      user: {
        id: parseInt(user.id, 10),
        name: resolvedName,
        email: user.email,
        avatarUrl: user.avatarUrl,
        role: user.role,
        rating: user.rating,
        onboardingDone: user.onboardingDone ?? true,
      },
    };
  }

  /**
   * Get user profile by database ID
   */
  async getUserById(userId) {
    const numericId = parseInt(userId, 10);
    try {
      const user = await prisma.user.findUnique({
        where: { id: numericId },
        select: {
          id: true,
          name: true,
          email: true,
          avatarUrl: true,
          role: true,
          rating: true,
          onboardingDone: true,
          createdAt: true,
        },
      });

      if (user) {
        userStore.upsertUser(user);
        return {
          ...user,
          id: parseInt(user.id, 10),
        };
      }
    } catch (dbErr) {
      // DB failed, fallback to memory
    }

    const stored = userStore.getUser(numericId);
    if (stored) {
      return {
        ...stored,
        id: numericId,
      };
    }

    throw new AppError("USER_NOT_FOUND", "Authenticated user not found", 404);
  }

  /**
   * Register a new Organizer account with email and hashed password
   */
  async registerOrganizer({ name, email, password }) {
    const normalizedEmail = String(email || "").trim().toLowerCase();
    const cleanName = String(name || "").trim();
    const passwordHash = hashPassword(password);

    let user = null;
    try {
      const existing = await prisma.user.findUnique({
        where: { email: normalizedEmail },
      });
      if (existing) {
        throw new AppError(
          "EMAIL_ALREADY_EXISTS",
          "An account with this email already exists",
          409
        );
      }

      user = await prisma.user.create({
        data: {
          name: cleanName,
          email: normalizedEmail,
          passwordHash,
          role: "ORGANISER",
          onboardingDone: true,
        },
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (err.code === "P2002") {
        throw new AppError(
          "EMAIL_ALREADY_EXISTS",
          "An account with this email already exists",
          409
        );
      }
      if (!isDbUnavailableError(err)) {
        throw err;
      }

      if (offlineCredentials.has(normalizedEmail)) {
        throw new AppError(
          "EMAIL_ALREADY_EXISTS",
          "An account with this email already exists",
          409
        );
      }
      const newId = nextOfflineUserId++;
      user = {
        id: newId,
        name: cleanName,
        email: normalizedEmail,
        avatarUrl: null,
        role: "ORGANISER",
        rating: 1200,
        gamesPlayed: 0,
        onboardingDone: true,
        passwordHash,
      };
      offlineCredentials.set(normalizedEmail, user);
    }

    const safeUser = sanitizeAuthUser(user);
    userStore.upsertUser(safeUser);
    const token = generateToken(safeUser);

    return {
      token,
      user: safeUser,
    };
  }

  /**
   * Authenticate an existing account with email and password
   */
  async loginWithPassword({ email, password }) {
    const normalizedEmail = String(email || "").trim().toLowerCase();

    let user = null;
    try {
      user = await prisma.user.findUnique({
        where: { email: normalizedEmail },
      });
    } catch (err) {
      if (!isDbUnavailableError(err)) {
        throw err;
      }
      user = offlineCredentials.get(normalizedEmail) || null;
    }

    if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
      throw new AppError(
        "INVALID_CREDENTIALS",
        "Invalid email or password",
        401
      );
    }

    const safeUser = sanitizeAuthUser(user);
    userStore.upsertUser(safeUser);
    const token = generateToken(safeUser);

    return {
      token,
      user: safeUser,
    };
  }
}

module.exports = new AuthService();
