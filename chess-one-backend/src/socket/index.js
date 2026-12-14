const { Server } = require("socket.io");
const prisma = require("../config/database");
const { verifyToken } = require("../utils/jwt");
const {
  setIO,
  registerUserSocket,
  unregisterUserSocket,
  getOnlineUserIds,
  getOnlineUsersDetailed,
} = require("../config/socket");
const { registerGameHandlers } = require("./game.socket");
const { registerTournamentHandlers } = require("./tournament.socket");
const { registerReviewEventBridge, registerReviewHandlers } = require("./review.socket");
const userStore = require("../store/user.store");

function resolveOfflineSocketUser(decoded, userId) {
  if (process.env.NODE_ENV === "production") return null;
  let fallback = userStore.getUser(userId);
  if (!fallback && decoded?.email) {
    fallback = userStore.getUserByEmail(decoded.email);
  }
  if (!fallback) {
    fallback = {
      id: userId,
      name: decoded?.name || (decoded?.email ? decoded.email.split("@")[0] : `Player ${userId}`),
      email: decoded?.email || `player${userId}@chessone.local`,
      avatarUrl: decoded?.avatarUrl || null,
      role: decoded?.role || "STUDENT",
      rating: decoded?.rating || 1200,
    };
  }
  userStore.upsertUser(fallback);
  return fallback;
}

/**
 * Initialize Socket.IO with HTTP server
 */
function initializeSocket(httpServer) {
  const io = new Server(httpServer, {
    cors: {
      origin: "*", // Allows mobile emulator and dev clients
      methods: ["GET", "POST"],
      credentials: true,
    },
    transports: ["polling"],
    allowUpgrades: false,
    httpCompression: false,
    perMessageDeflate: false,
    pingInterval: 25000,
    pingTimeout: 20000,
  });

  // Prevent reverse proxies (e.g. cPanel nginx) from buffering Socket.IO polling responses
  io.engine.on("headers", (headers) => {
    headers["X-Accel-Buffering"] = "no";
  });

  // Store global IO reference for services
  setIO(io);

  // Register review event bridge to Socket.IO
  registerReviewEventBridge();

  // Socket authentication middleware using ChessOne JWT ONLY
  io.use(async (socket, next) => {
    try {
      const token =
        socket.handshake.auth?.token ||
        socket.handshake.headers?.authorization?.replace("Bearer ", "");

      if (token && typeof token === "string") {
        try {
          const decoded = verifyToken(token);
          const userId = parseInt(decoded.userId || decoded.id, 10);
          if (!isNaN(userId)) {
            let dbUser = null;
            try {
              dbUser = await prisma.user.findUnique({
                where: { id: userId },
                select: {
                  id: true,
                  name: true,
                  email: true,
                  role: true,
                  avatarUrl: true,
                  rating: true,
                },
              });
            } catch (err) {
              console.warn(`[Socket:auth] DB lookup error for userId=${userId}:`, err.message);
              dbUser = resolveOfflineSocketUser(decoded, userId);
            }

            if (dbUser) {
              socket.userId = dbUser.id;
              socket.data.user = {
                id: dbUser.id,
                name: dbUser.name,
                email: dbUser.email,
                role: dbUser.role,
                avatarUrl: dbUser.avatarUrl || null,
                rating: dbUser.rating,
              };
              userStore.upsertUser(socket.data.user);
            } else {
              console.warn(`[Socket:auth] User not found in DB for userId=${userId}, leaving socket anonymous`);
            }
          }
        } catch {
          // Token in handshake failed verification - leave socket as anonymous
        }
      }

      next();
    } catch (err) {
      next();
    }
  });

  io.on("connection", (socket) => {
    const transport = socket.conn?.transport?.name || "unknown";
    console.log(`[Socket:connect] id=${socket.id} transport=${transport} userId=${socket.userId || 'anon'}`);

    socket.conn?.on("upgrade", (upgradedTransport) => {
      console.log(`[Socket:upgrade] id=${socket.id} transport upgraded to ${upgradedTransport.name}`);
    });

    if (socket.userId) {
      registerUserSocket(socket.userId, socket.id);
      socket.join(`user:${socket.userId}`);
    }

    // Immediately send current online list with user details to connecting client
    socket.emit("users:online-update", {
      onlineUserIds: getOnlineUserIds(),
      onlineUsers: getOnlineUsersDetailed(),
    });

    // Allow dynamic authentication after socket connects
    socket.on("auth:authenticate", async (data) => {
      try {
        const token = data?.token || (typeof data === "string" ? data : null);
        if (!token) {
          return;
        }

        const decoded = verifyToken(token);
        const userId = parseInt(decoded.userId || decoded.id, 10);
        if (isNaN(userId)) {
          socket.emit("auth:error", { code: "INVALID_TOKEN", message: "Invalid user ID in token" });
          return;
        }

        let dbUser = null;
        try {
          dbUser = await prisma.user.findUnique({
            where: { id: userId },
            select: {
              id: true,
              name: true,
              email: true,
              role: true,
              avatarUrl: true,
              rating: true,
            },
          });
        } catch (err) {
          console.warn(`[Socket:auth:authenticate] DB lookup error for userId=${userId}:`, err.message);
          dbUser = resolveOfflineSocketUser(decoded, userId);
        }

        if (!dbUser) {
          console.warn(`[Socket:auth:authenticate] User not found in DB for userId=${userId}`);
          socket.emit("auth:error", { code: "USER_NOT_FOUND", message: "Authenticated user no longer exists" });
          return;
        }

        if (socket.userId && socket.userId !== dbUser.id) {
          unregisterUserSocket(socket.userId, socket.id);
          socket.leave(`user:${socket.userId}`);
        }

        socket.userId = dbUser.id;
        socket.data = socket.data || {};
        socket.data.user = {
          id: dbUser.id,
          name: dbUser.name,
          email: dbUser.email,
          role: dbUser.role,
          avatarUrl: dbUser.avatarUrl || null,
          rating: dbUser.rating,
        };
        userStore.upsertUser(socket.data.user);

        registerUserSocket(dbUser.id, socket.id);
        socket.join(`user:${dbUser.id}`);

        const currentTransport = socket.conn?.transport?.name || transport;
        console.log(`[Socket:auth] id=${socket.id} transport=${currentTransport} userId=${dbUser.id} name=${socket.data.user.name}`);

        socket.emit("auth:authenticated", { success: true, user: socket.data.user });
        broadcastOnlineUsers();
      } catch (err) {
        socket.emit("auth:error", { code: "INVALID_TOKEN", message: "Invalid or expired token" });
      }
    });

    // Client heartbeat: refreshes presence and replies with online IDs and details
    socket.on("presence:ping", () => {
      if (socket.userId) {
        registerUserSocket(socket.userId, socket.id);
      }
      socket.emit("presence:pong", {
        onlineUserIds: getOnlineUserIds(),
        onlineUsers: getOnlineUsersDetailed(),
        timestamp: Date.now(),
      });
    });

    socket.on("disconnect", (reason) => {
      const currentTransport = socket.conn?.transport?.name || "unknown";
      console.log(`[Socket:disconnect] id=${socket.id} transport=${currentTransport} userId=${socket.userId || 'anon'} reason=${reason}`);
      if (socket.userId) {
        unregisterUserSocket(socket.userId, socket.id);
      }
    });

    // Register live chess game room handlers
    registerGameHandlers(io, socket);

    // Register tournament room handlers
    registerTournamentHandlers(io, socket);

    // Register review handlers
    registerReviewHandlers(io, socket);
  });

  return io;
}

module.exports = {
  initializeSocket,
};
