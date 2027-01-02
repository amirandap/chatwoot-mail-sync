import { intEnv } from "@chatwoot-mail-sync/core";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

const HOUR_MS = 60 * 60 * 1000;

export const config = {
  port: intEnv("PORT", 8080),
  host: process.env.HOST ?? "0.0.0.0",

  databaseUrl: () => requireEnv("DATABASE_URL"),
  redisUrl: () => requireEnv("REDIS_URL"),
  // This process shares Redis with Chatwoot's own Sidekiq (spec assumption
  // revised: deploys alongside an existing Chatwoot instance, not its own
  // infra). BullMQ namespaces every key under this prefix so `bull:*`-style
  // keys never collide with Sidekiq's `queue:*`/`cron_jobs`/etc — see
  // docs/development.md "Corriendo junto a Chatwoot".
  redisPrefix: () => process.env.REDIS_PREFIX ?? "chatwoot_mail_sync",
  redisCommandTimeoutMs: intEnv("REDIS_COMMAND_TIMEOUT_MS", 5000),

  jobs: {
    attempts: intEnv("JOB_ATTEMPTS", 5),
    backoffMs: intEnv("JOB_BACKOFF_MS", 1000),
    keepCompletedSeconds: intEnv("JOB_KEEP_COMPLETED_SECONDS", 24 * 60 * 60),
    keepCompletedCount: intEnv("JOB_KEEP_COMPLETED_COUNT", 1000),
    chatwootConcurrency: intEnv("CHATWOOT_CONCURRENCY", 5),
    recoveryConcurrency: intEnv("RECOVERY_CONCURRENCY", 2),
  },

  gmail: {
    quota: { waitMs: intEnv("GMAIL_QUOTA_WAIT_MS", 60_000), maxRetries: intEnv("GMAIL_QUOTA_MAX_RETRIES", 10) },
    recoveryMaxMessages: intEnv("GMAIL_RECOVERY_MAX_MESSAGES", 25),
    watchCheckMs: intEnv("WATCH_CHECK_HOURS", 6) * HOUR_MS,
    watchRenewWithinMs: intEnv("WATCH_RENEW_WITHIN_HOURS", 24) * HOUR_MS,
  },

  threadFallbackWindowMs: intEnv("THREAD_FALLBACK_DAYS", 14) * 24 * HOUR_MS,

  tokenEncryptionKey: () => requireEnv("TOKEN_ENCRYPTION_KEY"),

  google: {
    clientId: () => requireEnv("GOOGLE_CLIENT_ID"),
    clientSecret: () => requireEnv("GOOGLE_CLIENT_SECRET"),
    redirectUri: () => requireEnv("GOOGLE_REDIRECT_URI"),
    pubsubTopic: () => requireEnv("GOOGLE_PUBSUB_TOPIC"),
  },

  chatwoot: {
    baseUrl: () => requireEnv("CHATWOOT_BASE_URL"),
    accountId: () => Number(requireEnv("CHATWOOT_ACCOUNT_ID")),
    apiAccessToken: () => requireEnv("CHATWOOT_API_TOKEN"),
    webhookSecret: () => requireEnv("CHATWOOT_WEBHOOK_SECRET"),
  },
} as const;
