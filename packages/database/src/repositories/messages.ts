import type pg from "pg";
import type { LoopPreventionStore, PendingOutboundRecord } from "@chatwoot-mail-sync/core";

export type Message = {
  id: string;
  mailboxId: string;
  threadId: string | null;
  providerMessageId: string | null;
  providerThreadId: string | null;
  rfcMessageId: string | null;
  inReplyTo: string | null;
  referencesHeader: string[];
  chatwootMessageId: number | null;
  replyToEmail: string | null;
  replyToName: string | null;
  direction: "inbound" | "outbound";
  origin: "gmail" | "chatwoot" | "bridge";
  syncStatus: "pending" | "sending" | "synced" | "failed";
  sentAt: Date | null;
};

type MessageRow = {
  id: string;
  mailbox_id: string;
  thread_id: string | null;
  provider_message_id: string | null;
  provider_thread_id: string | null;
  rfc_message_id: string | null;
  in_reply_to: string | null;
  references_header: string[];
  chatwoot_message_id: number | null;
  reply_to_email: string | null;
  reply_to_name: string | null;
  direction: Message["direction"];
  origin: Message["origin"];
  sync_status: Message["syncStatus"];
  sent_at: Date | null;
};

function toMessage(row: MessageRow): Message {
  return {
    id: row.id,
    mailboxId: row.mailbox_id,
    threadId: row.thread_id,
    providerMessageId: row.provider_message_id,
    providerThreadId: row.provider_thread_id,
    rfcMessageId: row.rfc_message_id,
    inReplyTo: row.in_reply_to,
    referencesHeader: row.references_header,
    chatwootMessageId: row.chatwoot_message_id,
    replyToEmail: row.reply_to_email,
    replyToName: row.reply_to_name,
    direction: row.direction,
    origin: row.origin,
    syncStatus: row.sync_status,
    sentAt: row.sent_at,
  };
}

function toPendingOutbound(row: MessageRow): PendingOutboundRecord {
  return {
    id: row.id,
    origin: row.origin,
    providerMessageId: row.provider_message_id,
    rfcMessageId: row.rfc_message_id,
    syncStatus: row.sync_status,
  };
}

export class MessageRepository implements LoopPreventionStore {
  constructor(private readonly db: pg.Pool | pg.PoolClient) {}

  /**
   * Inserts the inbound/outbound message. Uses `on conflict do nothing` on
   * (mailbox_id, provider_message_id) so a duplicated Gmail history delta
   * (spec §14/§9) is a no-op rather than an error — returns null when the
   * row already existed, telling the caller to skip downstream side effects
   * (creating a Chatwoot message, etc).
   */
  async createInbound(input: {
    mailboxId: string;
    threadId: string | null;
    providerMessageId: string;
    providerThreadId: string | null;
    rfcMessageId: string | null;
    inReplyTo: string | null;
    referencesHeader: string[];
    direction: "inbound" | "outbound";
    sentAt: Date;
    replyToEmail: string | null;
    replyToName: string | null;
  }): Promise<Message | null> {
    const { rows } = await this.db.query<MessageRow>(
      `insert into messages
         (mailbox_id, thread_id, provider_message_id, provider_thread_id,
          rfc_message_id, in_reply_to, references_header, direction, origin,
          sync_status, sent_at, reply_to_email, reply_to_name)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'gmail', 'synced', $9, $10, $11)
       on conflict (mailbox_id, provider_message_id) do nothing
       returning *`,
      [
        input.mailboxId,
        input.threadId,
        input.providerMessageId,
        input.providerThreadId,
        input.rfcMessageId,
        input.inReplyTo,
        input.referencesHeader,
        input.direction,
        input.sentAt,
        input.replyToEmail,
        input.replyToName,
      ],
    );
    return rows[0] ? toMessage(rows[0]) : null;
  }

  /**
   * Chatwoot's account-level create-message endpoint doesn't accept a
   * `source_id`/idempotency key (verified against their API reference —
   * only the public Client API dedupes that way), so we create our local
   * row first and attach the Chatwoot message id after the API call
   * succeeds. Needed for `content_attributes.in_reply_to` threading on the
   * next message in this conversation, and for `findByChatwootMessageId`.
   */
  async setChatwootMessageId(id: string, chatwootMessageId: number): Promise<void> {
    await this.db.query(
      "update messages set chatwoot_message_id = $2, updated_at = now() where id = $1",
      [id, chatwootMessageId],
    );
  }

  /**
   * Registers a "sending" row BEFORE the bridge calls out to the provider
   * (spec §13). If the send fails after this insert, `markFailed` flips
   * sync_status so a retry can find and finish it rather than re-sending
   * blind.
   */
  async createPendingOutbound(input: {
    mailboxId: string;
    threadId: string;
    chatwootMessageId: number;
    origin: "chatwoot" | "bridge";
    rfcMessageId: string | null;
    inReplyTo: string | null;
    referencesHeader: string[];
  }): Promise<Message> {
    const { rows } = await this.db.query<MessageRow>(
      `insert into messages
         (mailbox_id, thread_id, chatwoot_message_id, direction, origin,
          sync_status, rfc_message_id, in_reply_to, references_header, sent_at)
       values ($1, $2, $3, 'outbound', $4, 'sending', $5, $6, $7, now())
       returning *`,
      [
        input.mailboxId,
        input.threadId,
        input.chatwootMessageId,
        input.origin,
        input.rfcMessageId,
        input.inReplyTo,
        input.referencesHeader,
      ],
    );
    return toMessage(rows[0]!);
  }

  async markSynced(id: string, providerMessageId: string, providerThreadId: string): Promise<void> {
    await this.db.query(
      `update messages
       set provider_message_id = $2, provider_thread_id = $3, sync_status = 'synced', updated_at = now()
       where id = $1`,
      [id, providerMessageId, providerThreadId],
    );
  }

  async markFailed(id: string): Promise<void> {
    await this.db.query(
      "update messages set sync_status = 'failed', updated_at = now() where id = $1",
      [id],
    );
  }

  async findByChatwootMessageId(
    mailboxId: string,
    chatwootMessageId: number,
  ): Promise<Message | null> {
    const { rows } = await this.db.query<MessageRow>(
      "select * from messages where mailbox_id = $1 and chatwoot_message_id = $2",
      [mailboxId, chatwootMessageId],
    );
    return rows[0] ? toMessage(rows[0]) : null;
  }

  async findLastInThread(threadId: string): Promise<Message | null> {
    const { rows } = await this.db.query<MessageRow>(
      "select * from messages where thread_id = $1 order by sent_at desc nulls last limit 1",
      [threadId],
    );
    return rows[0] ? toMessage(rows[0]) : null;
  }

  /** Who a Chatwoot-originated reply should go to (spec §53: prefer Reply-To over From). */
  async findLastInboundInThread(threadId: string): Promise<Message | null> {
    const { rows } = await this.db.query<MessageRow>(
      "select * from messages where thread_id = $1 and direction = 'inbound' order by sent_at desc nulls last limit 1",
      [threadId],
    );
    return rows[0] ? toMessage(rows[0]) : null;
  }

  async findMessageByProviderMessageId(
    mailboxId: string,
    providerMessageId: string,
  ): Promise<PendingOutboundRecord | null> {
    const { rows } = await this.db.query<MessageRow>(
      "select * from messages where mailbox_id = $1 and provider_message_id = $2",
      [mailboxId, providerMessageId],
    );
    return rows[0] ? toPendingOutbound(rows[0]) : null;
  }

  async findMessageByRfcMessageId(
    mailboxId: string,
    rfcMessageId: string,
  ): Promise<PendingOutboundRecord | null> {
    const { rows } = await this.db.query<MessageRow>(
      "select * from messages where mailbox_id = $1 and rfc_message_id = $2",
      [mailboxId, rfcMessageId],
    );
    return rows[0] ? toPendingOutbound(rows[0]) : null;
  }
}
