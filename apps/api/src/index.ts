import { createServer } from "http";
import { logger } from "./lib/logger";
import { setupSocket } from "./lib/socket";
import { runSeed } from "./scripts/seed";
import { startWorker } from "./lib/queue/worker";
import { startScheduling } from "./features/scheduling/scheduling.service";
import { captureError, initSentry } from "./lib/sentry";
import { startDailyDigest, startAnomalyMonitor } from "./lib/alertEngine";
import { seedFeatureFlags } from "./lib/featureFlags";
import { pool, testConnection } from "@workspace/db";
import { logAiConfiguration } from "./routes/ai";

// Idle-client pool errors (e.g. DB restart) must not crash the process.
pool.on("error", (err) => {
  logger.error({ err }, "Idle database pool client error");
});

process.on("unhandledRejection", (reason) => {
  logger.error({ err: reason }, "Unhandled promise rejection");
  captureError(reason instanceof Error ? reason : new Error(String(reason)), {
    tags: { source: "unhandledRejection" },
  });
});

process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "Uncaught exception - exiting for a clean restart");
  captureError(err, { tags: { source: "uncaughtException" } });
  process.exit(1);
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

const dbReady = await testConnection();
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
setupSocket(httpServer);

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

httpServer.listen(port, (err?: Error) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");

  runSeed().catch((e) => logger.error({ err: e }, "Platform seed failed"));
});
