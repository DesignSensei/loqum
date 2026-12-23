// server.js

const { performance } = require("node:perf_hooks");
const startupStartedAt = performance.now();

const path = require("path");
require("dotenv").config();

const express = require("express");
const session = require("express-session");
const MongoStore = require("connect-mongo").default;
const methodOverride = require("method-override");
const expressLayouts = require("express-ejs-layouts");
const csrf = require("@dr.pogodin/csurf");
const cookieParser = require("cookie-parser");
const passport = require("passport");
const mongoose = require("mongoose");

// Configure Mongoose before importing jobs, routes and models.
const connectDB = require("./config/db");

const socialMetadata = require("./config/socialMetadata");

const { startBackgroundJobs, stopBackgroundJobs } = require("./jobs");

const attachViewLocals = require("./middleware/viewLocalsMiddleware");
const { attachNotificationLocals } = require("./middleware/notificationMiddleware");

const { notFoundHandler, errorHandler } = require("./middleware/errorHandler");

const logger = require("./utils/logger");

const authRoutes = require("./routes/authRoutes");
const adminRoutes = require("./routes/adminRoutes");
const onboardingRoutes = require("./routes/onboardingRoutes");
const professionalRoutes = require("./routes/professionalRoutes");
const employerRoutes = require("./routes/employerRoutes");
const accountRoutes = require("./routes/accountRoutes");
const notificationRoutes = require("./routes/notificationRoutes");
const paymentRoutes = require("./routes/paymentRoutes");
const jobRoutes = require("./routes/jobRoutes");
const webhookRoutes = require("./routes/webhookRoutes");

function logStartupTiming(label, startedAt) {
  logger.info(label + " (" + Math.round(performance.now() - startedAt) + "ms)");
}

logStartupTiming("Application dependencies loaded", startupStartedAt);

// ───────────────────── APPLICATION ─────────────────────

const app = express();

app.set("trust proxy", "loopback");
app.disable("x-powered-by");

const PORT = process.env.PORT || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === "production";
const HOST = IS_PRODUCTION ? "127.0.0.1" : undefined;

const BACKGROUND_JOBS_ENABLED = IS_PRODUCTION && process.env.BACKGROUND_JOBS_ENABLED === "true";

let server = null;
let isShuttingDown = false;
let backgroundJobsStarted = false;

// ───────────────────── WEBHOOKS ─────────────────────

// Webhooks run before JSON parsing and CSRF middleware.
// Each webhook route must validate the provider signature.

app.use("/webhooks", webhookRoutes);

// ───────────────────── REQUEST PARSERS ─────────────────────

app.use(cookieParser());

app.use(
  express.urlencoded({
    extended: true,
  })
);

app.use(express.json());

app.use(methodOverride("_method"));

// ───────────────────── STATIC FILES ─────────────────────

app.use(express.static(path.join(__dirname, "public")));

// ───────────────────── VIEW ENGINE ─────────────────────

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

// Application-wide view configuration.
app.locals.socialMetadata = socialMetadata;

app.use(expressLayouts);

async function configureSessionAndRoutes() {
  const startedAt = performance.now();

  const sessionStore = MongoStore.create({
    client: mongoose.connection.getClient(),
    dbName: mongoose.connection.name,
    collectionName: "sessions",
    autoRemove: "disabled",
  });

  // Session TTL index is managed by scripts/infrastructure/prepare-session-store.cjs.
  // Verify it before deployment; await collection initialization here.

  await sessionStore.collectionP;

  logStartupTiming("Session store initialized", startedAt);

  // ───────────────────── SESSION ─────────────────────

  app.use(
    session({
      secret: process.env.SESSION_SECRET,
      name: "connect.sid",

      resave: false,
      saveUninitialized: false,

      store: sessionStore,

      cookie: {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.SESSION_COOKIE_SECURE !== "false" && IS_PRODUCTION,
        maxAge: 1000 * 60 * 60 * 24 * 7,
      },
    })
  );

  // ───────────────────── PASSPORT ─────────────────────

  require("./config/passport")(passport);

  app.use(passport.initialize());
  app.use(passport.session());

  // ───────────────────── REQUEST LOGGING ─────────────────────

  app.use((req, res, next) => {
    res.on("finish", () => {
      // Log the path without query-string parameters.
      const message = `${req.method} ${req.path} ${res.statusCode}`;

      const meta = {
        user: req.user?.email || "Guest",
        timestamp: new Date().toISOString(),
      };

      logger.info(message, meta);
    });

    next();
  });

  // ───────────────────── CSRF PROTECTION ─────────────────────

  // CSRF protection accepts tokens supplied through request headers.
  // Multipart checkout uploads remain subject to CSRF validation.

  const csrfProtection = csrf({
    cookie: {
      key: "_csrf",
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: IS_PRODUCTION,
    },
  });

  app.use(csrfProtection);

  // ───────────────────── VIEW LOCALS ─────────────────────

  app.use(attachNotificationLocals);
  app.use(attachViewLocals);

  // ───────────────────── ROUTES ─────────────────────

  app.use(authRoutes);
  app.use(accountRoutes);

  app.use("/jobs", jobRoutes);
  app.use("/payments", paymentRoutes);
  app.use("/notifications", notificationRoutes);

  app.use("/onboarding", onboardingRoutes);
  app.use("/admin", adminRoutes);
  app.use("/professional", professionalRoutes);
  app.use("/employer", employerRoutes);

  // ───────────────────── NOT FOUND ─────────────────────

  app.use(notFoundHandler);

  // ───────────────────── GLOBAL ERROR HANDLING ─────────────────────

  app.use(errorHandler);
}

// ───────────────────── GRACEFUL SHUTDOWN ─────────────────────

async function shutdown(signal) {
  if (isShuttingDown) {
    return;
  }

  isShuttingDown = true;

  logger.info(`${signal} received. Shutting down gracefully.`);

  if (backgroundJobsStarted) {
    stopBackgroundJobs();
  }

  const closeDatabase = async () => {
    try {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
        logger.info("MongoDB connection closed.");
      }

      logger.info("Graceful shutdown completed.");
      process.exit(0);
    } catch (error) {
      logger.error("Graceful shutdown failed:", error);
      process.exit(1);
    }
  };

  if (!server || !server.listening) {
    server = null;
    await closeDatabase();
    return;
  }

  server.close(async (error) => {
    if (error && error.code !== "ERR_SERVER_NOT_RUNNING") {
      logger.error("HTTP server shutdown failed:", error);
      process.exit(1);
    }

    server = null;

    logger.info(error ? "HTTP server was already closed." : "HTTP server closed.");

    await closeDatabase();
  });
}

// ───────────────────── SHUTDOWN SIGNALS ─────────────────────

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

// ───────────────────── SERVER STARTUP ─────────────────────

(async () => {
  try {
    const databaseStartedAt = performance.now();

    await connectDB();

    logStartupTiming("MongoDB connection established", databaseStartedAt);

    if (isShuttingDown) return;

    await configureSessionAndRoutes();

    if (isShuttingDown) return;

    const httpStartedAt = performance.now();

    server = app.listen(PORT, HOST, async () => {
      if (isShuttingDown) return;

      logStartupTiming("HTTP server started", httpStartedAt);
      logger.info(`Server running on http://${HOST || "localhost"}:${PORT}`);

      if (!BACKGROUND_JOBS_ENABLED) {
        logger.info("Background jobs disabled.");

        logStartupTiming("Application ready", startupStartedAt);

        return;
      }

      try {
        const jobsStartedAt = performance.now();

        await startBackgroundJobs();

        backgroundJobsStarted = true;

        logger.info("Background jobs enabled.");

        logStartupTiming("Background jobs initialized", jobsStartedAt);

        logStartupTiming("Application ready", startupStartedAt);
      } catch (error) {
        logger.error("Background job startup failed:", error);

        await shutdown("BACKGROUND_JOB_STARTUP_FAILED");
      }
    });
  } catch (error) {
    logger.error("Startup failed:", error);

    if (backgroundJobsStarted) {
      stopBackgroundJobs();
    }

    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }

    process.exit(1);
  }
})();
