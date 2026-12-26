/**
 * Idempotency keys for sync_events.external_event_id (UNIQUE constraint).
 * Spec §14 — every event (Gmail push, Chatwoot webhook) must produce a
 * stable key so retried/duplicated deliveries don't create duplicate work.
 */
export function gmailEventKey(mailboxId: string, gmailMessageId: string): string {
  return `gmail:${mailboxId}:${gmailMessageId}`;
}

export function chatwootEventKey(accountId: string | number, messageId: string | number): string {
  return `chatwoot:${accountId}:${messageId}`;
}
