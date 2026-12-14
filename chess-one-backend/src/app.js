const fs = require("fs");
const path = require("path");
const express = require("express");
const cors = require("cors");
const gameRoutes = require("./routes/game.routes");
const invitationRoutes = require("./routes/invitation.routes");
const authRoutes = require("./routes/auth.routes");
const userRoutes = require("./routes/user.routes");
const tournamentRoutes = require("./routes/tournament.routes");
const puzzleRoutes = require("./routes/puzzle.routes");
const { errorHandler } = require("./middleware/error.middleware");

const app = express();

// Global middleware
app.use(cors());
app.use(express.json());

// Health check endpoint (Section 37)
app.get("/health", (req, res) => {
  return res.status(200).json({
    success: true,
    message: "ChessOne backend is running",
  });
});

// API Routes
app.use("/api/auth", authRoutes);
app.use("/api/games", gameRoutes);
app.use("/api/invitations", invitationRoutes);
app.use("/api/users", userRoutes);
app.use("/api/tournaments", tournamentRoutes);
app.use("/api/puzzles", puzzleRoutes);
app.use("/puzzles", puzzleRoutes);

// Dev-only routes
if (process.env.NODE_ENV !== "production") {
  const rbacTestRoutes = require("./routes/rbac-test.routes");
  app.use("/api/rbac-test", rbacTestRoutes);
}

// Serve built Expo web frontend when bundled in public-web/ (single-domain cPanel hosting)
const webBuildDir = path.join(__dirname, "../public-web");
const webIndexHtml = path.join(webBuildDir, "index.html");
if (fs.existsSync(webIndexHtml)) {
  app.use(express.static(webBuildDir));
  app.use((req, res, next) => {
    if (
      req.method === "GET" &&
      !req.path.startsWith("/api/") &&
      req.path !== "/api" &&
      !req.path.startsWith("/puzzles") &&
      !req.path.startsWith("/health") &&
      !req.path.startsWith("/socket.io")
    ) {
      return res.sendFile(webIndexHtml);
    }
    return next();
  });
}

// 404 handler for unknown routes
app.use((req, res) => {
  return res.status(404).json({
    success: false,
    error: {
      code: "ROUTE_NOT_FOUND",
      message: `Cannot ${req.method} ${req.originalUrl}`,
    },
  });
});

// Centralized error handler
app.use(errorHandler);

module.exports = app;
