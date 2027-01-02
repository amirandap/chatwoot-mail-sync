import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { MailboxRepository, SyncEventRepository } from "@chatwoot-mail-sync/database";
import { gmailEventKey } from "@chatwoot-mail-sync/core";
import type { Queues } from "../../queues/index.js";

type PubSubPushBody = {
  message: {
    data: string; // base64-encoded JSON: { emailAddress, historyId }
    messageId: string;
    publishTime: string;
  };
  subscription: string;
};

type GmailNotification = {
  emailAddress: string;
  historyId: number;
};

/**
 * Receives Gmail's Pub/Sub push (spec §8). Google's push subscription
 * itself should be configured with an OIDC token requirement, which is what
 * actually authenticates the caller — Cloud Run/the reverse proxy in front
 * of this app is expected to verify that token before the request reaches
 * here (see docs/security.md "Securing the Pub/Sub push endpoint"). This handler only
 * parses the envelope and enqueues work; the real notification carries no
 * message body to process — it's just "something changed, go look".
 */
export function registerGmailWebhookRoutes(app: FastifyInstance, db: Pool, queues: Queues) {
  const mailboxes = new MailboxRepository(db);
  const syncEvents = new SyncEventRepository(db);

  app.post<{ Body: PubSubPushBody }>("/webhooks/gmail", async (req, reply) => {
    const { message } = req.body;
    if (!message?.data) return reply.code(400).send({ error: "missing message.data" });

    let notification: GmailNotification;
    try {
      notification = JSON.parse(Buffer.from(message.data, "base64").toString("utf-8"));
    } catch {
      return reply.code(400).send({ error: "message.data is not valid base64 JSON" });
    }

    const mailbox = await mailboxes.findByExternalAccountId("gmail", notification.emailAddress);
    if (!mailbox) {
      // Not one of ours (or not yet onboarded) — ack anyway so Pub/Sub stops retrying.
      app.log.warn({ emailAddress: notification.emailAddress }, "gmail webhook: unknown mailbox");
      return reply.code(200).send({ status: "ignored" });
    }

    // Idempotent claim (spec §14) — Pub/Sub delivers at-least-once, so the
    // same messageId can arrive more than once (Test 5).
    const externalEventId = gmailEventKey(mailbox.id, message.messageId);
    const { isNew } = await syncEvents.claim({
      mailboxId: mailbox.id,
      provider: "gmail",
      eventType: "history_notification",
      externalEventId,
      payload: notification,
    });
    if (!isNew) return reply.code(200).send({ status: "duplicate" });

    try {
      await queues.gmailEvents.add("history", { mailboxId: mailbox.id });
    } catch (err) {
      await syncEvents.release("gmail", externalEventId);
      throw err;
    }
    return reply.code(200).send({ status: "queued" });
  });
}
