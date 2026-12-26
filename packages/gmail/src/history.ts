import type { gmail_v1 } from "@googleapis/gmail";
import { parseGmailMessage } from "./parse-message.js";
import type { NormalizedMessage } from "@chatwoot-mail-sync/core";

function isNotFound(err: unknown): boolean {
  const e = err as { code?: number; response?: { status?: number } };
  return (e.code ?? e.response?.status) === 404;
}

export type QuotaPolicy = { waitMs: number; maxRetries: number };

const DEFAULT_QUOTA_POLICY: QuotaPolicy = { waitMs: 60_000, maxRetries: 10 };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function isQuotaError(err: unknown): boolean {
  const e = err as { code?: number; message?: string; response?: { status?: number } };
  const status = e.code ?? e.response?.status;
  return status === 429 || (status === 403 && /quota|rate limit/i.test(e.message ?? ""));
}

/** Gmail's quota is per minute, so waiting out the window is what lets a large backlog finish. */
export async function withQuotaRetry<T>(
  call: () => Promise<T>,
  wait: (ms: number) => Promise<void> = sleep,
  policy: QuotaPolicy = DEFAULT_QUOTA_POLICY,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call();
    } catch (err) {
      if (!isQuotaError(err) || attempt >= policy.maxRetries) throw err;
      await wait(policy.waitMs);
    }
  }
}

/** A message can vanish between history.list and messages.get (deleted, spam, moved); that must not fail the whole batch. */
async function getMessageOrSkip(gmail: gmail_v1.Gmail, id: string, policy?: QuotaPolicy) {
  try {
    return (await withQuotaRetry(() => gmail.users.messages.get({ userId: "me", id, format: "full" }), sleep, policy)).data;
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

export class HistoryTooOldError extends Error {
  constructor() {
    super("Gmail historyId is too old — a full resync is required (spec §9)");
    this.name = "HistoryTooOldError";
  }
}

export type HistoryDelta = {
  newMessages: NormalizedMessage[];
  newHistoryId: string;
};

export type HistoryBatch = {
  newMessages: NormalizedMessage[];
  /** Cursor that is safe to persist once `newMessages` has been processed. */
  checkpoint: string;
};

async function listHistoryPage(
  gmail: gmail_v1.Gmail,
  startHistoryId: string,
  pageToken: string | undefined,
  policy?: QuotaPolicy,
) {
  try {
    return await withQuotaRetry(
      () => gmail.users.history.list({ userId: "me", startHistoryId, historyTypes: ["messageAdded"], pageToken }),
      sleep,
      policy,
    );
  } catch (err) {
    const status = (err as { code?: number }).code ?? (err as { response?: { status?: number } }).response?.status;
    if (status === 404) throw new HistoryTooOldError();
    throw err;
  }
}

/**
 * Walks `history.list` pages starting at `startHistoryId` and yields one batch
 * per history record, fetching bodies only as each batch is consumed, so the
 * caller can persist the cursor as it advances (spec §9). The last batch is
 * empty and carries the mailbox's current historyId.
 *
 * Deliberately ignores labelsAdded/labelsRemoved/messagesDeleted — those are
 * Phase 2 scope (read/unread, archive, delete). The MVP only cares about new
 * mail.
 */
export async function* iterateHistory(
  gmail: gmail_v1.Gmail,
  startHistoryId: string,
  policy?: QuotaPolicy,
): AsyncGenerator<HistoryBatch> {
  const seenMessageIds = new Set<string>();
  let pageToken: string | undefined;
  let latestHistoryId = startHistoryId;

  do {
    const page = await listHistoryPage(gmail, startHistoryId, pageToken, policy);

    for (const record of page.data.history ?? []) {
      const newMessages: NormalizedMessage[] = [];
      for (const added of record.messagesAdded ?? []) {
        const id = added.message?.id;
        if (!id || seenMessageIds.has(id)) continue;
        seenMessageIds.add(id);

        const full = await getMessageOrSkip(gmail, id, policy);
        if (full) newMessages.push(parseGmailMessage(full));
      }
      if (record.id) yield { newMessages, checkpoint: String(record.id) };
    }

    if (page.data.historyId) latestHistoryId = page.data.historyId;
    pageToken = page.data.nextPageToken ?? undefined;
  } while (pageToken);

  yield { newMessages: [], checkpoint: latestHistoryId };
}

/**
 * Recovery path (spec §9) for `HistoryTooOldError` — fetches the most
 * recent N messages directly (not delta-based) so the mailbox has a fresh
 * starting point, and returns the current historyId to use as the new
 * cursor going forward. Older gaps are accepted as lost, per spec.
 */
export async function recoverRecentMessages(
  gmail: gmail_v1.Gmail,
  maxResults = 25,
  policy?: QuotaPolicy,
): Promise<HistoryDelta> {
  const list = await gmail.users.messages.list({ userId: "me", maxResults });
  const newMessages: NormalizedMessage[] = [];

  for (const item of list.data.messages ?? []) {
    if (!item.id) continue;
    const full = await getMessageOrSkip(gmail, item.id, policy);
    if (full) newMessages.push(parseGmailMessage(full));
  }

  const profile = await gmail.users.getProfile({ userId: "me" });
  return { newMessages, newHistoryId: String(profile.data.historyId ?? "") };
}
