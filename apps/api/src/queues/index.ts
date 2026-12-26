import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { config } from "../config.js";

let connection: Redis | undefined;
let producerConnection: Redis | undefined;

// ioredis retries forever and only emits 'error' events; with no listener a wrong password or an unreachable Redis is
// invisible. Log each distinct message at most once a minute.
function logRedisErrors(client: Redis, role: string): Redis {
  const lastLogged = new Map<string, number>();
  client.on("error", (err) => {
    const now = Date.now();
    if (now - (lastLogged.get(err.message) ?? 0) < 60_000) return;
    lastLogged.set(err.message, now);
    console.error(JSON.stringify({ event: "redis_error", role, error: err.message }));
  });
  return client;
}

/** Shared by BullMQ workers: they need maxRetriesPerRequest null so blocking commands can wait forever. */
export function getRedisConnection(): Redis {
  if (!connection) {
    connection = logRedisErrors(new Redis(config.redisUrl(), { maxRetriesPerRequest: null }), "worker");
  }
  return connection;
}

/** For request handlers enqueueing jobs: a command that gets no answer in time fails (HTTP 500) instead of hanging the request. */
function getProducerConnection(): Redis {
  if (!producerConnection) {
    producerConnection = logRedisErrors(
      new Redis(config.redisUrl(), { maxRetriesPerRequest: null, commandTimeout: config.redisCommandTimeoutMs }),
      "producer",
    );
  }
  return producerConnection;
}

/** Startup check so a bad REDIS_URL (NOAUTH, wrong host) kills the process with a clear log line instead of failing silently. */
export async function assertRedisReachable(timeoutMs = 5000): Promise<void> {
  const probe = new Redis(config.redisUrl(), { maxRetriesPerRequest: 1, lazyConnect: true, retryStrategy: () => null });
  let lastError = "";
  probe.on("error", (err) => {
    lastError = err.message;
  });
  try {
    await Promise.race([
      probe.connect().then(() => probe.ping()),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`no response in ${timeoutMs}ms`)), timeoutMs)),
    ]);
  } catch (err) {
    throw new Error(`Redis unreachable or rejected credentials (${lastError || (err as Error).message}) — check REDIS_URL`);
  } finally {
    probe.disconnect();
  }
}

const defaultJobOptions = {
  attempts: config.jobs.attempts,
  backoff: { type: "exponential" as const, delay: config.jobs.backoffMs }, // spec §48 shape
  removeOnComplete: { age: config.jobs.keepCompletedSeconds, count: config.jobs.keepCompletedCount },
  removeOnFail: false, // failed jobs feed the DLQ inspection (spec §32)
};

/**
 * This Redis instance is shared with Chatwoot's own Sidekiq (this service
 * deploys alongside an existing Chatwoot install, not its own Redis) —
 * every BullMQ key gets namespaced under `config.redisPrefix()` so it can
 * never collide with Sidekiq's own `queue:*`/`cron_jobs`/etc keys.
 */
const queuePrefix = () => config.redisPrefix();

// Spec §16 — job queues. One queue per concern so a Gmail API slowdown
// doesn't back up Chatwoot webhook processing or vice versa.
export type QueueName = "gmail-events" | "chatwoot-events" | "outbound-email" | "sync-recovery";

export type GmailHistoryJob = {
  mailboxId: string;
};

export type ChatwootMessageJob = {
  // Mailbox is resolved inside the worker from payload.conversation.inbox_id
  // (a Chatwoot inbox maps to exactly one mailbox) — not duplicated here.
  payload: unknown; // ChatwootMessageCreatedPayload, kept as unknown to avoid a cross-package type import cycle in job data
};

export type SyncRecoveryJob = {
  mailboxId: string;
  reason: "history_too_old" | "manual_resync";
};

export function createQueues(options: { forRequests?: boolean } = {}) {
  const connection = options.forRequests ? getProducerConnection() : getRedisConnection();
  const prefix = queuePrefix();
  return {
    gmailEvents: new Queue<GmailHistoryJob>("gmail-events", { connection, prefix, defaultJobOptions }),
    chatwootEvents: new Queue<ChatwootMessageJob>("chatwoot-events", {
      connection,
      prefix,
      defaultJobOptions,
    }),
    syncRecovery: new Queue<SyncRecoveryJob>("sync-recovery", { connection, prefix, defaultJobOptions }),
  };
}

export type Queues = ReturnType<typeof createQueues>;
