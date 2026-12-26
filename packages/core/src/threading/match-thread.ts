import type { NormalizedMessage } from "../mail/normalized-message.js";

export type ThreadRecord = {
  id: string;
  mailboxId: string;
  providerThreadId: string;
  chatwootConversationId: number;
};

export type MessageLookupRecord = {
  id: string;
  rfcMessageId: string | null;
  threadId: string;
};

/**
 * Minimal read surface match logic needs — kept as an interface so the
 * pure matcher can be unit-tested without a real database.
 */
export type ThreadMatchStore = {
  findThreadByProviderThreadId(
    mailboxId: string,
    providerThreadId: string,
  ): Promise<ThreadRecord | null>;
  findMessageByRfcMessageId(
    mailboxId: string,
    rfcMessageId: string,
  ): Promise<MessageLookupRecord | null>;
  findThreadById(id: string): Promise<ThreadRecord | null>;
  /** Fallback level 4 — subject + participants within a time window. */
  findThreadBySubjectAndParticipants(
    mailboxId: string,
    subject: string,
    participantEmails: string[],
    withinMs: number,
    referenceDate: Date,
  ): Promise<ThreadRecord | null>;
};

export type ThreadMatchResult = {
  thread: ThreadRecord | null;
  /** Which level resolved the match, for observability/debugging. */
  matchedBy: "provider_thread_id" | "in_reply_to" | "references" | "subject_fallback" | "none";
};

const DEFAULT_FALLBACK_WINDOW_MS = 14 * 24 * 60 * 60 * 1000; // 14 days, per spec §10 level 4 caveat

/**
 * Implements spec §10 — the 4-level thread matching cascade. Levels 1-3 rely
 * on metadata that never lies (thread id, RFC headers); level 4 is a
 * heuristic and must only fire when nothing better is available, per §10.
 */
export async function matchThread(
  store: ThreadMatchStore,
  mailboxId: string,
  message: NormalizedMessage,
  fallbackWindowMs: number = DEFAULT_FALLBACK_WINDOW_MS,
): Promise<ThreadMatchResult> {
  if (message.providerThreadId) {
    const thread = await store.findThreadByProviderThreadId(mailboxId, message.providerThreadId);
    if (thread) return { thread, matchedBy: "provider_thread_id" };
  }

  if (message.inReplyTo) {
    const found = await store.findMessageByRfcMessageId(mailboxId, message.inReplyTo);
    if (found) {
      const thread = await store.findThreadById(found.threadId);
      if (thread) return { thread, matchedBy: "in_reply_to" };
    }
  }

  for (const ref of [...message.references].reverse()) {
    const found = await store.findMessageByRfcMessageId(mailboxId, ref);
    if (found) {
      const thread = await store.findThreadById(found.threadId);
      if (thread) return { thread, matchedBy: "references" };
    }
  }

  const participants = [...message.from, ...message.to, ...message.cc].map((a) =>
    a.email.toLowerCase(),
  );
  if (message.subject && participants.length > 0) {
    const thread = await store.findThreadBySubjectAndParticipants(
      mailboxId,
      normalizeSubject(message.subject),
      participants,
      fallbackWindowMs,
      message.sentAt,
    );
    if (thread) return { thread, matchedBy: "subject_fallback" };
  }

  return { thread: null, matchedBy: "none" };
}

/** Strips Re:/Fwd: prefixes so "Re: Re: Fwd: Hi" matches "Hi". */
export function normalizeSubject(subject: string): string {
  let result = subject.trim();
  let stripped = true;
  while (stripped) {
    const next = result.replace(/^\s*(re|fwd?|rv)\s*:\s*/i, "").trim();
    stripped = next !== result;
    result = next;
  }
  return result;
}
