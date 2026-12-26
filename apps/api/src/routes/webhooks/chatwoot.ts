import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { SyncEventRepository } from "@chatwoot-mail-sync/database";
import { chatwootEventKey } from "@chatwoot-mail-sync/core";
import { verifyChatwootWebhookSignature, isMessageCreated, type ChatwootWebhookPayload } from "@chatwoot-mail-sync/chatwoot";
import { config } from "../../config.js";
import type { Queues } from "../../queues/index.js";

/**
 * Receives Chatwoot's `message_created` webhook (spec §12), authenticated
 * via Chatwoot's own HMAC-SHA256 signature headers (spec §44) — see
 * packages/chatwoot/src/verify-webhook.ts. Requires the raw body bytes
 * (registerRawBodyCapture in ../../raw-body.ts), not the re-serialized
 * parsed JSON.
 */
export function registerChatwootWebhookRoutes(app: FastifyInstance, db: Pool, queues: Queues) {
  const syncEvents = new SyncEventRepository(db);

  app.post<{ Body: ChatwootWebhookPayload }>("/webhooks/chatwoot", async (req, reply) => {
    const valid = verifyChatwootWebhookSignature({
      signatureHeader: req.headers["x-chatwoot-signature"] as string | undefined,
      timestampHeader: req.headers["x-chatwoot-timestamp"] as string | undefined,
      rawBody: req.rawBody ?? "",
      webhookSecret: config.chatwoot.webhookSecret(),
    });
    if (!valid) return reply.code(401).send({ error: "invalid or missing signature" });

    const payload = req.body;
    if (!isMessageCreated(payload)) {
      return reply.code(200).send({ status: "ignored", event: payload.event });
    }

    // Idempotent claim (spec §14, Test 6 — Chatwoot retries webhooks it
    // thinks failed). Chatwoot also sends an X-Chatwoot-Delivery id per
    // attempt, but retries of the SAME logical event reuse it, so the
    // message id is still the right idempotency key, not the delivery id.
    const externalEventId = chatwootEventKey(config.chatwoot.accountId(), payload.id);
    const { isNew } = await syncEvents.claim({
      mailboxId: null, // resolved downstream from conversation.inbox_id
      provider: "chatwoot",
      eventType: "message_created",
      externalEventId,
      payload,
    });
    if (!isNew) return reply.code(200).send({ status: "duplicate" });

    try {
      await queues.chatwootEvents.add("message", { payload });
    } catch (err) {
      await syncEvents.release("chatwoot", externalEventId);
      throw err;
    }
    return reply.code(200).send({ status: "queued" });
  });
}
