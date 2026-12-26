import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { MailboxRepository } from "@chatwoot-mail-sync/database";
import {
  createOAuthClient,
  buildConsentUrl,
  exchangeCodeForTokens,
  gmailClientFor,
  registerWatch,
} from "@chatwoot-mail-sync/gmail";
import { encryptSecret, decryptSecret } from "@chatwoot-mail-sync/core";
import { config } from "../config.js";
import type { Queues } from "../queues/index.js";

export function registerMailboxRoutes(app: FastifyInstance, db: Pool, queues: Queues) {
  const mailboxes = new MailboxRepository(db);

  app.get("/mailboxes", async () => {
    return mailboxes.list();
  });

  app.post<{ Body: { emailAddress: string; chatwootInboxId: number } }>(
    "/mailboxes",
    async (req, reply) => {
      const { emailAddress, chatwootInboxId } = req.body;
      if (!emailAddress || !chatwootInboxId) {
        return reply.code(400).send({ error: "emailAddress and chatwootInboxId are required" });
      }
      const mailbox = await mailboxes.create({
        provider: "gmail",
        externalAccountId: emailAddress,
        emailAddress,
        chatwootAccountId: config.chatwoot.accountId(),
        chatwootInboxId,
      });
      return reply.code(201).send(mailbox);
    },
  );

  /** Step 1 of OAuth (spec §19) — redirect the operator to Google's consent screen. */
  app.get<{ Params: { id: string } }>("/mailboxes/:id/oauth/start", async (req, reply) => {
    const mailbox = await mailboxes.findById(req.params.id);
    if (!mailbox) return reply.code(404).send({ error: "mailbox not found" });

    const client = createOAuthClient({
      clientId: config.google.clientId(),
      clientSecret: config.google.clientSecret(),
      redirectUri: config.google.redirectUri(),
    });
    const url = buildConsentUrl(client, mailbox.id);
    return reply.redirect(url);
  });

  /** Step 2 — Google redirects back here with `code` and our `state` (mailboxId). */
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
    "/oauth/gmail/callback",
    async (req, reply) => {
      const { code, state: mailboxId, error } = req.query;
      if (error) return reply.code(400).send({ error });
      if (!code || !mailboxId) return reply.code(400).send({ error: "missing code or state" });

      const mailbox = await mailboxes.findById(mailboxId);
      if (!mailbox) return reply.code(404).send({ error: "mailbox not found" });

      const client = createOAuthClient({
        clientId: config.google.clientId(),
        clientSecret: config.google.clientSecret(),
        redirectUri: config.google.redirectUri(),
      });
      const tokens = await exchangeCodeForTokens(client, code);
      const encrypted = encryptSecret(tokens.refreshToken, config.tokenEncryptionKey());
      await mailboxes.saveEncryptedRefreshToken(mailbox.id, encrypted);

      const gmail = gmailClientFor(
        {
          clientId: config.google.clientId(),
          clientSecret: config.google.clientSecret(),
          redirectUri: config.google.redirectUri(),
        },
        tokens.refreshToken,
      );
      const watch = await registerWatch(gmail, config.google.pubsubTopic());
      await mailboxes.updateWatch(mailbox.id, watch.historyId, watch.expiration);

      return reply.send({ status: "connected", mailboxId: mailbox.id });
    },
  );

  /** Manual re-registration of the Pub/Sub watch (spec §15, §43 renewal). */
  app.post<{ Params: { id: string } }>("/mailboxes/:id/watch", async (req, reply) => {
    const mailbox = await mailboxes.findById(req.params.id);
    if (!mailbox) return reply.code(404).send({ error: "mailbox not found" });
    if (!mailbox.encryptedRefreshToken) {
      return reply.code(409).send({ error: "mailbox has not completed OAuth yet" });
    }

    const gmail = gmailClientFor(
      {
        clientId: config.google.clientId(),
        clientSecret: config.google.clientSecret(),
        redirectUri: config.google.redirectUri(),
      },
      decryptSecret(mailbox.encryptedRefreshToken, config.tokenEncryptionKey()),
    );
    const watch = await registerWatch(gmail, config.google.pubsubTopic());
    await mailboxes.updateWatch(mailbox.id, watch.historyId, watch.expiration);
    return reply.send({ historyId: watch.historyId, expiration: watch.expiration });
  });

  /** Manual resync (spec §15) — enqueues the same job the 404-recovery path uses. */
  app.post<{ Params: { id: string } }>("/mailboxes/:id/resync", async (req, reply) => {
    const mailbox = await mailboxes.findById(req.params.id);
    if (!mailbox) return reply.code(404).send({ error: "mailbox not found" });
    await queues.syncRecovery.add("recover", { mailboxId: mailbox.id, reason: "manual_resync" });
    return reply.code(202).send({ status: "queued" });
  });
}
