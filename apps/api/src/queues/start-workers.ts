import { Worker } from "bullmq";
import type { Pool } from "pg";
import { ChatwootClient } from "@chatwoot-mail-sync/chatwoot";
import { getRedisConnection, type GmailHistoryJob, type ChatwootMessageJob, type SyncRecoveryJob, type Queues } from "./index.js";
import { processGmailHistory, recoverMailboxCursor } from "./workers/process-gmail-history.js";
import { processChatwootMessage } from "./workers/process-chatwoot-message.js";
import { config } from "../config.js";

/**
 * Starts the 3 BullMQ workers (spec §16). Concurrency is kept low —
 * Gmail/Chatwoot API rate limits (spec §48) matter more than throughput at
 * this scale, and each job already does several sequential API calls.
 */
export function startWorkers(db: Pool, queues: Queues) {
  const connection = getRedisConnection();
  // Must match the `prefix` the Queues were created with (createQueues in
  // ./index.ts) — a Worker on a different prefix silently listens on a
  // different Redis keyspace and never sees a single job.
  const prefix = config.redisPrefix();
  const chatwoot = new ChatwootClient({
    baseUrl: config.chatwoot.baseUrl(),
    accountId: config.chatwoot.accountId(),
    apiAccessToken: config.chatwoot.apiAccessToken(),
  });

  const gmailWorker = new Worker<GmailHistoryJob>(
    "gmail-events",
    async (job) => processGmailHistory(db, chatwoot, queues, job.data),
    // One at a time: parallel jobs would replay the same cursor, burning quota and racing on new threads.
    { connection, prefix, concurrency: 1 },
  );

  const chatwootWorker = new Worker<ChatwootMessageJob>(
    "chatwoot-events",
    async (job) => processChatwootMessage(db, job.data),
    { connection, prefix, concurrency: config.jobs.chatwootConcurrency },
  );

  const recoveryWorker = new Worker<SyncRecoveryJob>(
    "sync-recovery",
    async (job) => recoverMailboxCursor(db, chatwoot, job.data.mailboxId),
    { connection, prefix, concurrency: config.jobs.recoveryConcurrency },
  );

  for (const worker of [gmailWorker, chatwootWorker, recoveryWorker]) {
    worker.on("failed", (job, err) => {
      console.error(JSON.stringify({ event: "job_failed", queue: worker.name, jobId: job?.id, error: err.message }));
    });
  }

  return { gmailWorker, chatwootWorker, recoveryWorker };
}
