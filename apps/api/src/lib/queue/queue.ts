import { Queue } from "bullmq";
import IORedis from "ioredis";
import { logger } from "../logger";

export type JobName =
  | "send_notification"
  | "process_image"
  | "ai_generate"
  | "update_trust_score"
  | "publish_scheduled_post"
  | "send_digest_email"
  | "lock_ab_winner"
  | "send_topic_notification"
  | "admin_notification_broadcast"
  | "expire_boosts"
  | "streak_break_check";

export interface JobPayloads {
  send_notification: {
    userId: number;
    type: string;
    actorId: number;
    postId?: number;
    message: string;
    notifId?: number;
  };
  process_image: {
    userId: number;
    imageUrl: string;
    type: "avatar" | "cover" | "gallery";
  };
  ai_generate: {
    userId: number;
    prompt: string;
    model?: string;
    requestId: string;
  };
  update_trust_score: {
    userId: number;
    reason?: string;
  };
  publish_scheduled_post: {
    postId: number;
  };
  send_digest_email: {
    userId: number;
  };
  lock_ab_winner: {
    postId: number;
  };
  send_topic_notification: {
    topicId: number;
    postId: number;
    authorId: number;
  };
  admin_notification_broadcast: {
    actorId: number;
    title: string;
    message: string;
    postId?: number;
  };
  expire_boosts: Record<string, never>;
  streak_break_check: Record<string, never>;
}

let jobQueue: Queue | null = null;
let queueDisabledWarned = false;

/**
 * BullMQ is opt-in via BULLMQ_REDIS_URL (a raw redis:// TCP URL; the
 * Upstash REST URL cannot be used). Without it the queue is disabled and
 * addJob is a no-op returning null, which every caller already handles.
 * Previously a missing env silently fell back to localhost:6379 and
 * ioredis reconnected to a non-existent server forever, spamming logs /
 * Sentry and buffering jobs that would never run.
 */
export function bullMqRedisUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const redisUrl = env.BULLMQ_REDIS_URL?.trim();
  if (!redisUrl) return null;
  if (!redisUrl.startsWith("redis://") && !redisUrl.startsWith("rediss://")) return null;
  return redisUrl;
}

export function isBullMqConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return bullMqRedisUrl(env) !== null;
}

/** Bounded reconnect: ~20 attempts with capped backoff, then give up. */
export function bullMqRetryStrategy(times: number): number | null {
  if (times > 20) return null;
  return Math.min(times * 1_000, 30_000);
}

export function createBullMQConnection(options: { enableOfflineQueue?: boolean } = {}): IORedis | null {
  const redisUrl = bullMqRedisUrl();
  if (!redisUrl) return null;
  const connection = new IORedis(redisUrl, {
    maxRetriesPerRequest: null,
    // The producer fails fast when disconnected instead of buffering jobs
    // in memory; the worker keeps the offline queue so its blocking
    // commands survive a reconnect.
    enableOfflineQueue: options.enableOfflineQueue ?? true,
    retryStrategy: bullMqRetryStrategy,
    tls: redisUrl.startsWith("rediss://")
      ? { rejectUnauthorized: false }
      : undefined,
  });
  // Without an error listener ioredis throws / logs per reconnect attempt.
  let lastErrorLogAt = 0;
  connection.on("error", (err) => {
    const now = Date.now();
    if (now - lastErrorLogAt < 60_000) return;
    lastErrorLogAt = now;
    logger.warn({ err }, "BullMQ Redis connection error");
  });
  return connection;
}

export function getQueue(): Queue | null {
  if (jobQueue) return jobQueue;

  // BullMQ requires a raw TCP Redis connection (ioredis).
  const connection = createBullMQConnection({ enableOfflineQueue: false });
  if (!connection) {
    if (!queueDisabledWarned) {
      queueDisabledWarned = true;
      logger.warn("BULLMQ_REDIS_URL not set or not a redis:// URL - job queue disabled (addJob is a no-op)");
    }
    return null;
  }
  try {
    jobQueue = new Queue("quillhive-jobs", {
      connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 50,
      },
    });
    logger.info("Job queue initialized");
    return jobQueue;
  } catch (err) {
    logger.error({ err }, "Failed to create job queue");
    return null;
  }
}

export async function addJob<N extends JobName>(
  name: N,
  data: JobPayloads[N]
): Promise<string | null> {
  const queue = getQueue();
  if (!queue) return null;

  try {
    const job = await queue.add(name, data);
    return job.id ?? null;
  } catch (err) {
    logger.error({ err, name }, "Failed to add job");
    return null;
  }
}
