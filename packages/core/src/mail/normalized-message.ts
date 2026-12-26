export type MailAddress = {
  name?: string;
  email: string;
};

export type Attachment = {
  filename: string;
  mimeType: string;
  size: number;
  /** Provider-specific pointer to fetch the bytes (e.g. Gmail attachmentId). */
  providerAttachmentId: string;
};

export type MessageDirection = "inbound" | "outbound";

/**
 * Provider-independent shape a Gmail/Graph/IMAP adapter must produce.
 * Nothing downstream (threading, dedupe, Chatwoot sync) should import
 * provider-specific types — this is the only contract they see.
 */
export type NormalizedMessage = {
  provider: string;
  providerMessageId: string;
  providerThreadId?: string;

  rfcMessageId?: string;
  inReplyTo?: string;
  references: string[];

  from: MailAddress[];
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  replyTo?: MailAddress[];

  subject: string;

  text?: string;
  html?: string;

  attachments: Attachment[];

  sentAt: Date;

  direction: MessageDirection;

  /** Headers relevant to loop prevention (section 52). */
  autoSubmitted?: string;
  precedence?: string;
  xAutoResponseSuppress?: string;
};
