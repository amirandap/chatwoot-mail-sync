import Fastify from "fastify";
import pg from "pg";
import { config } from "./config.js";
import { assertRedisReachable, createQueues } from "./queues/index.js";
import { registerRawBodyCapture } from "./raw-body.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerMailboxRoutes } from "./routes/mailboxes.js";
import { registerGmailWebhookRoutes } from "./routes/webhooks/gmail.js";
import { registerChatwootWebhookRoutes } from "./routes/webhooks/chatwoot.js";

/**
 * HTTP-only entrypoint — webhooks in, jobs enqueued out. Job processing
 * lives in `worker.ts` as a separate process, matching how the Chatwoot
 * install this deploys alongside already separates its web dyno from
 * Sidekiq (see docs/development.md "Corriendo junto a Chatwoot"). Do NOT call
 * startWorkers here — running both in one process defeats that separation
 * and doubles up if the operator also runs a dedicated worker process.
 */
async function main(): Promise<void> {
  await assertRedisReachable();
  const db = new pg.Pool({ connectionString: config.databaseUrl() });
  const queues = createQueues({ forRequests: true });

  const app = Fastify({ logger: true });
  registerRawBodyCapture(app);

  registerHealthRoutes(app, db, queues);
  registerMailboxRoutes(app, db, queues);
  registerGmailWebhookRoutes(app, db, queues);
  registerChatwootWebhookRoutes(app, db, queues);

  const shutdown = async () => {
    app.log.info("shutting down");
    await app.close();
    await db.end();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  await app.listen({ port: config.port, host: config.host });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
