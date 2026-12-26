import type pg from "pg";

export type Mailbox = {
  id: string;
  provider: string;
  externalAccountId: string;
  emailAddress: string;
  chatwootAccountId: number;
  chatwootInboxId: number;
  gmailHistoryId: string | null;
  encryptedRefreshToken: string | null;
  watchExpiration: Date | null;
  status: "pending" | "active" | "paused" | "error";
  createdAt: Date;
  updatedAt: Date;
};

type MailboxRow = {
  id: string;
  provider: string;
  external_account_id: string;
  email_address: string;
  chatwoot_account_id: number;
  chatwoot_inbox_id: number;
  gmail_history_id: string | null;
  encrypted_refresh_token: string | null;
  watch_expiration: Date | null;
  status: Mailbox["status"];
  created_at: Date;
  updated_at: Date;
};

function toMailbox(row: MailboxRow): Mailbox {
  return {
    id: row.id,
    provider: row.provider,
    externalAccountId: row.external_account_id,
    emailAddress: row.email_address,
    chatwootAccountId: row.chatwoot_account_id,
    chatwootInboxId: row.chatwoot_inbox_id,
    gmailHistoryId: row.gmail_history_id,
    encryptedRefreshToken: row.encrypted_refresh_token,
    watchExpiration: row.watch_expiration,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class MailboxRepository {
  constructor(private readonly db: pg.Pool | pg.PoolClient) {}

  async create(input: {
    provider: string;
    externalAccountId: string;
    emailAddress: string;
    chatwootAccountId: number;
    chatwootInboxId: number;
  }): Promise<Mailbox> {
    const { rows } = await this.db.query<MailboxRow>(
      `insert into mailboxes (provider, external_account_id, email_address, chatwoot_account_id, chatwoot_inbox_id)
       values ($1, $2, $3, $4, $5)
       returning *`,
      [
        input.provider,
        input.externalAccountId,
        input.emailAddress,
        input.chatwootAccountId,
        input.chatwootInboxId,
      ],
    );
    return toMailbox(rows[0]!);
  }

  async findById(id: string): Promise<Mailbox | null> {
    const { rows } = await this.db.query<MailboxRow>("select * from mailboxes where id = $1", [
      id,
    ]);
    return rows[0] ? toMailbox(rows[0]) : null;
  }

  async findByExternalAccountId(
    provider: string,
    externalAccountId: string,
  ): Promise<Mailbox | null> {
    const { rows } = await this.db.query<MailboxRow>(
      "select * from mailboxes where provider = $1 and external_account_id = $2",
      [provider, externalAccountId],
    );
    return rows[0] ? toMailbox(rows[0]) : null;
  }

  async findByChatwootInboxId(chatwootInboxId: number): Promise<Mailbox | null> {
    const { rows } = await this.db.query<MailboxRow>(
      "select * from mailboxes where chatwoot_inbox_id = $1",
      [chatwootInboxId],
    );
    return rows[0] ? toMailbox(rows[0]) : null;
  }

  async list(): Promise<Mailbox[]> {
    const { rows } = await this.db.query<MailboxRow>("select * from mailboxes order by created_at");
    return rows.map(toMailbox);
  }

  async updateHistoryId(id: string, gmailHistoryId: string): Promise<void> {
    await this.db.query(
      "update mailboxes set gmail_history_id = $2, updated_at = now() where id = $1",
      [id, gmailHistoryId],
    );
  }

  async updateStatus(id: string, status: Mailbox["status"]): Promise<void> {
    await this.db.query("update mailboxes set status = $2, updated_at = now() where id = $1", [
      id,
      status,
    ]);
  }

  async saveEncryptedRefreshToken(id: string, encryptedRefreshToken: string): Promise<void> {
    await this.db.query(
      "update mailboxes set encrypted_refresh_token = $2, status = 'active', updated_at = now() where id = $1",
      [id, encryptedRefreshToken],
    );
  }

  async updateWatch(id: string, historyId: string, watchExpiration: Date): Promise<void> {
    await this.db.query(
      "update mailboxes set gmail_history_id = $2, watch_expiration = $3, updated_at = now() where id = $1",
      [id, historyId, watchExpiration],
    );
  }

  async updateWatchExpiration(id: string, watchExpiration: Date): Promise<void> {
    await this.db.query(
      "update mailboxes set watch_expiration = $2, updated_at = now() where id = $1",
      [id, watchExpiration],
    );
  }

  /** Mailboxes whose Gmail watch expires within `withinMs` — spec §43 renewal job. */
  async findWatchesExpiringSoon(withinMs: number): Promise<Mailbox[]> {
    const { rows } = await this.db.query<MailboxRow>(
      `select * from mailboxes
       where status = 'active'
         and (watch_expiration is null or watch_expiration <= now() + ($1 || ' milliseconds')::interval)`,
      [withinMs],
    );
    return rows.map(toMailbox);
  }
}
