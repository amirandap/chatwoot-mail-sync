import type pg from "pg";
import type { ThreadMatchStore, ThreadRecord, MessageLookupRecord } from "@chatwoot-mail-sync/core";

type ThreadRow = {
  id: string;
  mailbox_id: string;
  provider_thread_id: string;
  chatwoot_conversation_id: number;
  first_message_id: string | null;
  created_at: Date;
  updated_at: Date;
};

function toThread(row: ThreadRow): ThreadRecord {
  return {
    id: row.id,
    mailboxId: row.mailbox_id,
    providerThreadId: row.provider_thread_id,
    chatwootConversationId: row.chatwoot_conversation_id,
  };
}

/**
 * Implements core's `ThreadMatchStore` interface against Postgres — the
 * pure matcher in @chatwoot-mail-sync/core never imports `pg` directly.
 */
export class ThreadRepository implements ThreadMatchStore {
  constructor(private readonly db: pg.Pool | pg.PoolClient) {}

  async create(input: {
    mailboxId: string;
    providerThreadId: string;
    chatwootConversationId: number;
    firstMessageId?: string;
  }): Promise<ThreadRecord> {
    const { rows } = await this.db.query<ThreadRow>(
      `insert into threads (mailbox_id, provider_thread_id, chatwoot_conversation_id, first_message_id)
       values ($1, $2, $3, $4)
       returning *`,
      [
        input.mailboxId,
        input.providerThreadId,
        input.chatwootConversationId,
        input.firstMessageId ?? null,
      ],
    );
    return toThread(rows[0]!);
  }

  async findThreadByProviderThreadId(
    mailboxId: string,
    providerThreadId: string,
  ): Promise<ThreadRecord | null> {
    const { rows } = await this.db.query<ThreadRow>(
      "select * from threads where mailbox_id = $1 and provider_thread_id = $2",
      [mailboxId, providerThreadId],
    );
    return rows[0] ? toThread(rows[0]) : null;
  }

  async findThreadById(id: string): Promise<ThreadRecord | null> {
    const { rows } = await this.db.query<ThreadRow>("select * from threads where id = $1", [id]);
    return rows[0] ? toThread(rows[0]) : null;
  }

  async findByChatwootConversationId(
    mailboxId: string,
    chatwootConversationId: number,
  ): Promise<ThreadRecord | null> {
    const { rows } = await this.db.query<ThreadRow>(
      "select * from threads where mailbox_id = $1 and chatwoot_conversation_id = $2",
      [mailboxId, chatwootConversationId],
    );
    return rows[0] ? toThread(rows[0]) : null;
  }

  async findMessageByRfcMessageId(
    mailboxId: string,
    rfcMessageId: string,
  ): Promise<MessageLookupRecord | null> {
    const { rows } = await this.db.query<{ id: string; rfc_message_id: string | null; thread_id: string | null }>(
      "select id, rfc_message_id, thread_id from messages where mailbox_id = $1 and rfc_message_id = $2 and thread_id is not null limit 1",
      [mailboxId, rfcMessageId],
    );
    const row = rows[0];
    if (!row || !row.thread_id) return null;
    return { id: row.id, rfcMessageId: row.rfc_message_id, threadId: row.thread_id };
  }

  async findThreadBySubjectAndParticipants(
    _mailboxId: string,
    _subject: string,
    _participantEmails: string[],
    _withinMs: number,
    _referenceDate: Date,
  ): Promise<ThreadRecord | null> {
    // Level-4 fallback (spec §10) — deliberately NOT implemented in Phase 1A.
    // Gmail always supplies providerThreadId (level 1 covers every real
    // message), so this fallback only matters for providers without native
    // threading (IMAP, Graph edge cases) — out of scope until Phase 2.
    // Returning null here is safe: worst case a message misses thread
    // matching and starts a new conversation, which is recoverable; a wrong
    // heuristic match would silently misfile it into someone else's thread,
    // which is not.
    return null;
  }
}
