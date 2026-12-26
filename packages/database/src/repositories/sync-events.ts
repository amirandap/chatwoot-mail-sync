import type pg from "pg";
import { createHash } from "node:crypto";

export type SyncEventStatus = "pending" | "processing" | "processed" | "failed" | "dead_letter";

export type SyncEvent = {
  id: string;
  mailboxId: string | null;
  provider: string;
  eventType: string;
  externalEventId: string;
  status: SyncEventStatus;
  attempts: number;
  lastError: string | null;
};

type SyncEventRow = {
  id: string;
  mailbox_id: string | null;
  provider: string;
  event_type: string;
  external_event_id: string;
  status: SyncEventStatus;
  attempts: number;
  last_error: string | null;
};

function toSyncEvent(row: SyncEventRow): SyncEvent {
  return {
    id: row.id,
    mailboxId: row.mailbox_id,
    provider: row.provider,
    eventType: row.event_type,
    externalEventId: row.external_event_id,
    status: row.status,
    attempts: row.attempts,
    lastError: row.last_error,
  };
}

export function hashPayload(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

const MAX_ATTEMPTS = 5;

export class SyncEventRepository {
  constructor(private readonly db: pg.Pool | pg.PoolClient) {}

  /**
   * Idempotent claim (spec §14/§32): inserts the event as 'processing' if
   * `external_event_id` hasn't been seen, or returns the existing row
   * unchanged if it has — so callers can tell "new, go ahead" from
   * "duplicate delivery, this is being/was handled" without a race.
   */
  async claim(input: {
    mailboxId: string | null;
    provider: string;
    eventType: string;
    externalEventId: string;
    payload: unknown;
  }): Promise<{ event: SyncEvent; isNew: boolean }> {
    const payloadHash = hashPayload(input.payload);
    const { rows } = await this.db.query<SyncEventRow>(
      `insert into sync_events (mailbox_id, provider, event_type, external_event_id, payload_hash, status, attempts)
       values ($1, $2, $3, $4, $5, 'processing', 1)
       on conflict (external_event_id) do update set external_event_id = excluded.external_event_id
       returning *, (xmax = 0) as inserted`,
      [input.mailboxId, input.provider, input.eventType, input.externalEventId, payloadHash],
    );
    const row = rows[0]! as SyncEventRow & { inserted: boolean };
    return { event: toSyncEvent(row), isNew: row.inserted };
  }

  /**
   * Undo a claim whose job never got enqueued, so the provider's retry is treated as new. Without this, a queue
   * failure after claim() makes every retry look like a duplicate and the event is lost for good.
   */
  async release(provider: string, externalEventId: string): Promise<void> {
    await this.db.query("delete from sync_events where provider = $1 and external_event_id = $2", [
      provider,
      externalEventId,
    ]);
  }

  async markProcessed(id: string): Promise<void> {
    await this.db.query(
      "update sync_events set status = 'processed', processed_at = now() where id = $1",
      [id],
    );
  }

  async markFailed(id: string, error: string): Promise<void> {
    const { rows } = await this.db.query<{ attempts: number }>(
      `update sync_events
       set attempts = attempts + 1, last_error = $2,
           status = case when attempts + 1 >= $3 then 'dead_letter' else 'failed' end
       where id = $1
       returning attempts`,
      [id, error, MAX_ATTEMPTS],
    );
    void rows;
  }

  async listDeadLetters(mailboxId?: string): Promise<SyncEvent[]> {
    const { rows } = mailboxId
      ? await this.db.query<SyncEventRow>(
          "select * from sync_events where status = 'dead_letter' and mailbox_id = $1 order by created_at desc",
          [mailboxId],
        )
      : await this.db.query<SyncEventRow>(
          "select * from sync_events where status = 'dead_letter' order by created_at desc",
        );
    return rows.map(toSyncEvent);
  }
}
