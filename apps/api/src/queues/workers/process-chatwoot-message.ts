import type { Pool } from "pg";
import { MailboxRepository, ThreadRepository, MessageRepository } from "@chatwoot-mail-sync/database";
import { gmailClientFor, sendGmailMessage } from "@chatwoot-mail-sync/gmail";
import { decryptSecret } from "@chatwoot-mail-sync/core";
import {
  isForwardableOutgoingMessage,
  isMessageCreated,
  type ChatwootWebhookPayload,
} from "@chatwoot-mail-sync/chatwoot";
import { config } from "../../config.js";
import type { ChatwootMessageJob } from "../index.js";

/**
 * Handles one `chatwoot-events` job (spec §16 `processChatwootMessage` +
 * `sendGmailMessage`): an agent replied inside Chatwoot, so send that reply
 * out through Gmail, in the same thread, with proper In-Reply-To/References
 * (spec §7 "Chatwoot → Gmail", §11).
 */
export async function processChatwootMessage(db: Pool, job: ChatwootMessageJob): Promise<void> {
  const payload = job.payload as ChatwootWebhookPayload;
  if (!isMessageCreated(payload) || !isForwardableOutgoingMessage(payload)) return;

  const mailboxes = new MailboxRepository(db);
  const threads = new ThreadRepository(db);
  const messages = new MessageRepository(db);

  const mailbox = await mailboxes.findByChatwootInboxId(payload.conversation.inbox_id);
  if (!mailbox) {
    throw new Error(`No mailbox mapped to Chatwoot inbox ${payload.conversation.inbox_id}`);
  }
  if (!mailbox.encryptedRefreshToken) {
    throw new Error(`Mailbox ${mailbox.id} has no stored refresh token`);
  }

  const thread = await threads.findByChatwootConversationId(mailbox.id, payload.conversation.id);
  if (!thread) {
    throw new Error(
      `No thread mapped for Chatwoot conversation ${payload.conversation.id} — was it created outside the bridge?`,
    );
  }

  // Already recorded? (spec §13/§14, Test 6 — duplicate webhook delivery)
  const existing = await messages.findByChatwootMessageId(mailbox.id, payload.id);
  if (existing && existing.syncStatus !== "failed") return;

  const lastInbound = await messages.findLastInThread(thread.id);
  const inReplyTo = lastInbound?.rfcMessageId ?? undefined;
  const references = [...(lastInbound?.referencesHeader ?? []), ...(inReplyTo ? [inReplyTo] : [])];

  const pending =
    existing ??
    (await messages.createPendingOutbound({
      mailboxId: mailbox.id,
      threadId: thread.id,
      chatwootMessageId: payload.id,
      origin: "chatwoot",
      rfcMessageId: null,
      inReplyTo: inReplyTo ?? null,
      referencesHeader: references,
    }));

  const lastInboundMsg = await messages.findLastInboundInThread(thread.id);
  if (!lastInboundMsg?.replyToEmail) {
    throw new Error(
      `Thread ${thread.id} has no inbound message with a resolved reply-to address — cannot determine recipient`,
    );
  }
  const contact = [{ email: lastInboundMsg.replyToEmail, name: lastInboundMsg.replyToName ?? undefined }];

  try {
    const gmail = gmailClientFor(
      {
        clientId: config.google.clientId(),
        clientSecret: config.google.clientSecret(),
        redirectUri: config.google.redirectUri(),
      },
      decryptSecret(mailbox.encryptedRefreshToken, config.tokenEncryptionKey()),
    );

    const result = await sendGmailMessage(gmail, {
      from: { email: mailbox.emailAddress },
      to: contact,
      subject: replySubject(payload.conversation.additional_attributes?.mail_subject, payload.content),
      text: payload.content,
      html: `<p>${escapeHtml(payload.content).replace(/\n/g, "<br>")}</p>`,
      inReplyTo,
      references,
      threadId: thread.providerThreadId,
    });

    await messages.markSynced(pending.id, result.providerMessageId, result.providerThreadId);
  } catch (err) {
    await messages.markFailed(pending.id);
    throw err;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Gmail only keeps a reply in the original thread if the subject matches, so reuse the conversation's subject.
function replySubject(originalSubject: string | undefined, content: string): string {
  if (originalSubject) return /^re:/i.test(originalSubject) ? originalSubject : `Re: ${originalSubject}`;
  const firstLine = content.split("\n")[0]?.slice(0, 78) ?? "";
  return firstLine || "Re:";
}
