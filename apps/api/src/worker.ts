import pg from "pg";
import { config } from "./config.js";
import { assertRedisReachable, createQueues } from "./queues/index.js";
import { startWorkers } from "./queues/start-workers.js";
import { startWatchRenewal } from "./queues/renew-watches.js";

/**
 * Worker-only entrypoint (spec §16 jobs). Separate process from server.ts —
 * see that file's header comment for why. Run as its own service/systemd
 * unit/pm2 process/container next to Chatwoot's Sidekiq worker, not inside
 * the Fastify process.
 */
async function main(): Promise<void> {
  await assertRedisReachable();
  const db = new pg.Pool({ connectionString: config.databaseUrl() });
  const queues = createQueues();
  const workers = startWorkers(db, queues);
  const renewal = startWatchRenewal(db);

  console.log(JSON.stringify({ event: "worker_started", queues: Object.keys(workers) }));

  const shutdown = async () => {
    console.log(JSON.stringify({ event: "worker_shutting_down" }));
    clearInterval(renewal);
    await Promise.all(Object.values(workers).map((w) => w.close()));
    await db.end();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
