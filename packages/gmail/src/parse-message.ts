import type { gmail_v1 } from "@googleapis/gmail";
import type { Attachment, MailAddress, NormalizedMessage } from "@chatwoot-mail-sync/core";

function decodeBase64Url(data: string): string {
  return Buffer.from(data, "base64url").toString("utf-8");
}

// Group syntax such as "undisclosed-recipients:;" is valid in a header but is not an address.
const EMAIL_SHAPE = /^[^\s@<>;:,"]+@[^\s@<>;:,"]+\.[^\s@<>;:,"]+$/;

function parseAddressList(headerValue: string | undefined): MailAddress[] {
  if (!headerValue) return [];
  // Split on commas that aren't inside a quoted display name, e.g.
  // `"Doe, Jane" <jane@x.com>, bob@y.com`.
  const parts = headerValue.match(/(?:[^,"]|"[^"]*")+/g) ?? [];
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const match = part.match(/^(.*?)<([^>]+)>$/);
      if (match) {
        const name = match[1]!.trim().replace(/^"|"$/g, "");
        return { name: name || undefined, email: match[2]!.trim().toLowerCase() };
      }
      return { email: part.trim().toLowerCase() };
    })
    .filter((address) => EMAIL_SHAPE.test(address.email));
}

function header(headers: gmail_v1.Schema$MessagePartHeader[] | undefined, name: string): string | undefined {
  return headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? undefined;
}

function parseReferences(value: string | undefined): string[] {
  if (!value) return [];
  return value.match(/<[^>]+>/g) ?? [];
}

function collectBodyAndAttachments(
  part: gmail_v1.Schema$MessagePart | undefined,
  acc: { text?: string; html?: string; attachments: Attachment[] },
): void {
  if (!part) return;

  if (part.filename && part.body?.attachmentId) {
    acc.attachments.push({
      filename: part.filename,
      mimeType: part.mimeType ?? "application/octet-stream",
      size: part.body.size ?? 0,
      providerAttachmentId: part.body.attachmentId,
    });
  } else if (part.mimeType === "text/plain" && part.body?.data) {
    acc.text = decodeBase64Url(part.body.data);
  } else if (part.mimeType === "text/html" && part.body?.data) {
    acc.html = decodeBase64Url(part.body.data);
  }

  for (const child of part.parts ?? []) {
    collectBodyAndAttachments(child, acc);
  }
}

/**
 * Converts a Gmail API `messages.get` (format=full) response into the
 * provider-independent `NormalizedMessage` (spec §55). This is the only
 * place in the codebase that should know Gmail's MIME/part shape.
 */
export function parseGmailMessage(message: gmail_v1.Schema$Message): NormalizedMessage {
  const headers = message.payload?.headers;
  const body: { text?: string; html?: string; attachments: Attachment[] } = { attachments: [] };
  collectBodyAndAttachments(message.payload ?? undefined, body);

  const labelIds = message.labelIds ?? [];
  const direction = labelIds.includes("SENT") ? "outbound" : "inbound";

  return {
    provider: "gmail",
    providerMessageId: message.id ?? "",
    providerThreadId: message.threadId ?? undefined,

    rfcMessageId: header(headers, "Message-ID"),
    inReplyTo: header(headers, "In-Reply-To"),
    references: parseReferences(header(headers, "References")),

    from: parseAddressList(header(headers, "From")),
    to: parseAddressList(header(headers, "To")),
    cc: parseAddressList(header(headers, "Cc")),
    bcc: parseAddressList(header(headers, "Bcc")),
    replyTo: parseAddressList(header(headers, "Reply-To")),

    subject: header(headers, "Subject") ?? "(sin asunto)",

    text: body.text,
    html: body.html,
    attachments: body.attachments,

    sentAt: message.internalDate ? new Date(Number(message.internalDate)) : new Date(),

    direction,

    autoSubmitted: header(headers, "Auto-Submitted"),
    precedence: header(headers, "Precedence"),
    xAutoResponseSuppress: header(headers, "X-Auto-Response-Suppress"),
  };
}
