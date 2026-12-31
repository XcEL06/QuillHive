import { createServer } from "http";
import { logger } from "./lib/logger";
import { setupSocket } from "./lib/socket";
import { runSeed } from "./scripts/seed";
import { startWorker, stopWorker } from "./lib/queue/worker";
import { startScheduling, stopScheduling } from "./features/scheduling/scheduling.service";
import { captureError, flushSentry, initSentry } from "./lib/sentry";
import { markShuttingDown } from "./lib/resilience";
import { startDailyDigest, startAnomalyMonitor } from "./lib/alertEngine";
import { seedFeatureFlags } from "./lib/featureFlags";
import { pool, testConnectionWithRetry } from "@workspace/db";
import { logAiConfiguration } from "./routes/ai";

// Idle-client pool errors (e.g. DB restart) must not crash the process.
pool.on("error", (err) => {
  logger.error({ err }, "Idle database pool client error");
});

process.on("unhandledRejection", (reason) => {
  logger.error({ err: reason, sentry: false }, "Unhandled promise rejection");
  captureError(reason instanceof Error ? reason : new Error(String(reason)), {
    tags: { source: "unhandledRejection" },
  });
});

process.on("uncaughtException", (err) => {
  logger.fatal({ err, sentry: false }, "Uncaught exception - exiting for a clean restart");
  captureError(err, { tags: { source: "uncaughtException" } });
  // Best-effort flush so the fatal event reaches Sentry, bounded so a
  // dead network cannot keep a broken process alive.
  void flushSentry(2_000).finally(() => process.exit(1));
  setTimeout(() => process.exit(1), 2_500).unref();
});

const rawPort = process.env["PORT"];

await initSentry();

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const { default: app } = await import("./app");

const dbReady = await testConnectionWithRetry();
if (!dbReady) {
  logger.error("Database connection failed on startup - exiting");
  process.exit(1);
}
logger.info("Database connection verified");
logAiConfiguration();

// Validate JWT_SECRET early
const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret || jwtSecret.length < 32) {
  if (process.env.NODE_ENV === "production") {
    logger.error("JWT_SECRET must be set to at least 32 characters in production - exiting");
    process.exit(1);
  }
  logger.warn("JWT_SECRET not properly configured; using development default");
}
logger.info("JWT configuration verified");

await seedFeatureFlags();
logger.info("Feature flags seeded");

const httpServer = createServer(app);
const io = setupSocket(httpServer);

startWorker();
startScheduling();
startDailyDigest();
startAnomalyMonitor();

// Optional plugins: a .mjs file in ./plugins that exports start() is loaded at boot.
// Deleting a plugin file is always safe: the app simply starts without it.
try {
  const pluginName = "aiNetwork";
  const plugin = await import(`./plugins/${pluginName}.mjs`);
  await plugin.start?.({ httpServer });
} catch (err) {
  if (process.env.AI_NETWORK_ENABLED === "true") {
    // Enabled but unloadable (e.g. missing from the prod bundle) must be
    // loud, not a silent no-op: fail startup so the deploy is noticed.
    logger.error({ err }, "AI_NETWORK_ENABLED=true but aiNetwork plugin failed to load - exiting");
    process.exit(1);
  }
  logger.warn({ err }, "optional plugin not loaded");
}

// Graceful shutdown: hosts send SIGTERM on every deploy/restart. Stop
// accepting new work (health probe reports "draining"), let in-flight
// HTTP/Socket.io/job work finish, then close the DB pool. Bounded at
// 25s so a stuck connection cannot block the host killing us anyway.
let shutdownStarted = false;
async function shutdown(signal: string): Promise<void> {
  if (shutdownStarted) return;
  shutdownStarted = true;
  markShuttingDown();
  logger.info({ signal }, "Shutting down gracefully");
  const force = setTimeout(() => {
    logger.error("Graceful shutdown timed out - forcing exit");
    process.exit(1);
  }, 25_000);
  force.unref();
  try {
    stopScheduling();
    // Socket.io first (disconnects realtime clients), then HTTP drain.
    await Promise.allSettled([
      new Promise<void>((resolve) => io.close(() => resolve())),
      stopWorker(),
    ]);
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await pool.end();
    await flushSentry(2_000);
    logger.info("Shutdown complete");
    process.exit(0);
  } catch (err) {
    logger.error({ err }, "Error during shutdown");
    process.exit(1);
  }
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

httpServer.listen(port, (err?: Error) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");

  runSeed().catch((e) => logger.error({ err: e }, "Platform seed failed"));
});
