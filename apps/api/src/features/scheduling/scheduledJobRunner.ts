import { logger } from "../../lib/logger";

export interface RetryOptions {
  attempts?: number;
  initialDelayMs?: number;
  wait?: (delayMs: number) => Promise<void>;
}

const waitFor = (delayMs: number) => new Promise<void>(resolve => setTimeout(resolve, delayMs));

/**
 * Per-run batch caps for scheduled jobs. Several jobs previously selected
 * an unbounded set (every due post, every digest recipient, every
 * birthday) and looped over it in one run, so one poll could scan/notify
 * the whole table. Caps bound a single run's DB bandwidth; minute/hourly
 * jobs drain the remainder on later polls, and daily/weekly caps are
 * sized well above current volume as a safety valve.
 */
export const SCHEDULING_BATCH_LIMITS = {
  publishDuePosts: 100,
  sendWeeklyDigests: 500,
  sendBirthdayNotifications: 500,
  sendProfileViewNotifications: 500,
  updateUserTopicAffinity: 5_000,
} as const;

/**
 * In-flight runs by job name. The scheduler polls every 60s, so a job that
 * takes longer than a minute (large batch, slow DB) previously overlapped
 * with itself: duplicate scans, duplicate emails/notifications, and
 * multiplied DB bandwidth. A second call for a job already running now
 * coalesces onto the in-flight run and shares its result instead of
 * starting a parallel copy. Different job names still run concurrently.
 */
const inFlight = new Map<string, Promise<unknown>>();

export function isScheduledJobRunning(jobName: string): boolean {
  return inFlight.has(jobName);
}

export function runScheduledJob<T>(
  jobName: string,
  job: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const existing = inFlight.get(jobName);
  if (existing) {
    logger.warn({ name: jobName }, "Scheduled job already running; coalescing overlapping run");
    return existing as Promise<T>;
  }

  const attempts = Math.max(1, Math.floor(options.attempts ?? 3));
  const initialDelayMs = Math.max(0, options.initialDelayMs ?? 1_000);
  const wait = options.wait ?? waitFor;

  const run = (async (): Promise<T> => {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return await job();
      } catch (error) {
        if (attempt === attempts) {
          logger.error({ err: error, name: jobName, attempts }, "Scheduled job failed after retries");
          throw error;
        }

        const delayMs = initialDelayMs * 2 ** (attempt - 1);
        logger.warn({ err: error, name: jobName, attempt, nextAttempt: attempt + 1, delayMs }, "Scheduled job failed; retrying");
        await wait(delayMs);
      }
    }

    throw new Error(`Scheduled job ${jobName} exited without a result`);
  })();

  inFlight.set(jobName, run);
  // Clear only our own entry; a run started after this one finished must
  // not be evicted by a late finally from this run.
  const clear = () => {
    if (inFlight.get(jobName) === run) inFlight.delete(jobName);
  };
  run.then(clear, clear);
  return run;
}
