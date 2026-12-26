import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import type { Queues } from "../queues/index.js";

export function registerHealthRoutes(app: FastifyInstance, db: Pool, queues: Queues) {
  app.get("/health", async (_req, reply) => {
    try {
      await db.query("select 1");
      await queues.gmailEvents.getJobCounts("waiting");
      return { status: "ok" };
    } catch (err) {
      return reply.code(503).send({ status: "unhealthy", error: (err as Error).message });
    }
  });
}
