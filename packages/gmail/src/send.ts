import type { gmail_v1 } from "@googleapis/gmail";
import type { MailAddress } from "@chatwoot-mail-sync/core";

export type SendMessageInput = {
  from: MailAddress;
  to: MailAddress[];
  cc?: MailAddress[];
  subject: string;
  html: string;
  text: string;
  /** Set both when replying, to preserve threading per spec §11. */
  inReplyTo?: string;
  references?: string[];
  /** Gmail thread to append to — required for the reply to land in-thread. */
  threadId?: string;
};

export type SendResult = {
  providerMessageId: string;
  providerThreadId: string;
  rfcMessageId: string | undefined;
};

/** RFC 2047: headers must be ASCII, so non-ASCII text goes out as base64 encoded-words (split so none exceeds 75 chars). */
function encodeHeaderValue(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  const words: string[] = [];
  let chunk = "";
  for (const char of value) {
    if (Buffer.byteLength(chunk + char) > 42) {
      words.push(chunk);
      chunk = "";
    }
    chunk += char;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString("base64")}?=`).join("\r\n ");
}

function formatAddress(addr: MailAddress): string {
  if (!addr.name) return addr.email;
  const name = addr.name.replace(/"/g, "'");
  return /^[\x20-\x7e]*$/.test(name) ? `"${name}" <${addr.email}>` : `${encodeHeaderValue(name)} <${addr.email}>`;
}

function encodeBody(body: string): string {
  return (Buffer.from(body).toString("base64").match(/.{1,76}/g) ?? []).join("\r\n");
}

function buildMime(input: SendMessageInput): string {
  const boundary = `chatwoot-mail-sync-${Date.now()}`;
  const headers = [
    `From: ${formatAddress(input.from)}`,
    `To: ${input.to.map(formatAddress).join(", ")}`,
    input.cc?.length ? `Cc: ${input.cc.map(formatAddress).join(", ")}` : undefined,
    `Subject: ${encodeHeaderValue(input.subject)}`,
    "MIME-Version: 1.0",
    input.inReplyTo ? `In-Reply-To: ${input.inReplyTo}` : undefined,
    input.references?.length ? `References: ${input.references.join(" ")}` : undefined,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ].filter(Boolean);

  return [
    ...headers,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    encodeBody(input.text),
    "",
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    encodeBody(input.html),
    "",
    `--${boundary}--`,
  ].join("\r\n");
}

/**
 * Sends a Chatwoot-originated reply through Gmail. `threadId` is what makes
 * this land in the customer's existing thread instead of starting a new
 * one — without it, In-Reply-To/References alone are not enough for Gmail's
 * own threading (spec §11/§7 "Chatwoot → Gmail").
 */
export async function sendGmailMessage(
  gmail: gmail_v1.Gmail,
  input: SendMessageInput,
): Promise<SendResult> {
  const raw = Buffer.from(buildMime(input)).toString("base64url");

  const res = await gmail.users.messages.send({
    userId: "me",
    requestBody: { raw, threadId: input.threadId },
  });

  if (!res.data.id || !res.data.threadId) {
    throw new Error("Gmail send response missing id/threadId");
  }

  // Gmail doesn't echo the Message-ID header back in the send response;
  // fetch it so we can register it for loop prevention (spec §13) and
  // future References headers.
  const sent = await gmail.users.messages.get({
    userId: "me",
    id: res.data.id,
    format: "metadata",
    metadataHeaders: ["Message-ID"],
  });
  const rfcMessageId = sent.data.payload?.headers?.find(
    (h) => h.name?.toLowerCase() === "message-id",
  )?.value ?? undefined;

  return {
    providerMessageId: res.data.id,
    providerThreadId: res.data.threadId,
    rfcMessageId,
  };
}
