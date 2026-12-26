/**
 * Subset of Chatwoot's `message_created` webhook payload the bridge needs.
 * Chatwoot's payload has many more fields; only documenting what we read
 * keeps this from silently drifting out of sync with their schema.
 */
export type ChatwootMessageCreatedPayload = {
  event: "message_created";
  id: number;
  content: string;
  message_type: "incoming" | "outgoing";
  private: boolean;
  content_attributes?: Record<string, unknown>;
  conversation: {
    id: number;
    inbox_id: number;
    additional_attributes?: { mail_subject?: string };
  };
  sender?: {
    id: number;
    type: "user" | "contact" | "agent_bot";
  };
  inbox?: {
    id: number;
  };
};

export type ChatwootWebhookPayload = ChatwootMessageCreatedPayload | { event: string };

export function isMessageCreated(
  payload: ChatwootWebhookPayload,
): payload is ChatwootMessageCreatedPayload {
  return payload.event === "message_created";
}

/**
 * A message the bridge should actually forward to Gmail: a real agent
 * reply, not private/internal notes (which Chatwoot also delivers as
 * message_created) and not an inbound message being echoed back (message_type
 * outgoing only — inbound already came from Gmail, forwarding it back would
 * be the loop from spec §13).
 */
export function isForwardableOutgoingMessage(payload: ChatwootMessageCreatedPayload): boolean {
  // Messages imported from Gmail carry gmail_message_id: sending them again would duplicate the email.
  if (payload.content_attributes?.gmail_message_id) return false;
  return payload.message_type === "outgoing" && !payload.private && payload.sender?.type !== "agent_bot";
}
