export type ChatwootConfig = {
  baseUrl: string;
  accountId: number;
  apiAccessToken: string;
};

export type ChatwootContact = {
  id: number;
  name: string;
  email: string | null;
};

export type ChatwootConversation = {
  id: number;
  inbox_id: number;
  contact_id?: number;
  status: string;
};

export type ChatwootMessage = {
  id: number;
  content: string;
  message_type: number; // 0 = incoming, 1 = outgoing
  conversation_id: number;
};

class ChatwootApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: string,
    path: string,
  ) {
    super(`Chatwoot API ${status} on ${path}: ${body}`);
    this.name = "ChatwootApiError";
  }
}

/**
 * Thin wrapper over Chatwoot's REST API. We treat Chatwoot inboxes used by
 * this bridge as "API" channel type, not the native Email channel — the
 * bridge owns ingestion (Gmail API + history), so Chatwoot only needs to
 * mirror conversations/messages, not run its own IMAP polling (spec §2
 * "Gmail API primero").
 */
export class ChatwootClient {
  constructor(private readonly config: ChatwootConfig) {}

  private async request<T>(
    method: "GET" | "POST" | "PATCH",
    path: string,
    body?: unknown,
  ): Promise<T> {
    const url = `${this.config.baseUrl.replace(/\/$/, "")}/api/v1/accounts/${this.config.accountId}${path}`;
    const res = await fetch(url, {
      method,
      headers: {
        "Content-Type": "application/json",
        api_access_token: this.config.apiAccessToken,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      throw new ChatwootApiError(res.status, await res.text(), path);
    }
    return (await res.json()) as T;
  }

  /**
   * Chatwoot's contact search is fuzzy; we filter client-side for an exact,
   * case-insensitive email match to avoid attaching a message to the wrong
   * contact when two people share a near-identical name.
   */
  async findContactByEmail(email: string): Promise<ChatwootContact | null> {
    const result = await this.request<{ payload: ChatwootContact[] }>(
      "GET",
      `/contacts/search?q=${encodeURIComponent(email)}`,
    );
    const normalized = email.toLowerCase();
    return result.payload.find((c) => c.email?.toLowerCase() === normalized) ?? null;
  }

  async createContact(input: { name: string; email: string }): Promise<ChatwootContact> {
    const result = await this.request<{ payload: { contact: ChatwootContact } }>(
      "POST",
      "/contacts",
      { name: input.name || input.email, email: input.email },
    );
    return result.payload.contact;
  }

  async findOrCreateContact(input: { name: string; email: string }): Promise<ChatwootContact> {
    const existing = await this.findContactByEmail(input.email);
    if (existing) return existing;
    return this.createContact(input);
  }

  async createConversation(input: {
    inboxId: number;
    contactId: number;
    sourceId: string;
    subject?: string;
  }): Promise<ChatwootConversation> {
    return this.request<ChatwootConversation>("POST", "/conversations", {
      inbox_id: input.inboxId,
      contact_id: input.contactId,
      source_id: input.sourceId,
      additional_attributes: input.subject ? { mail_subject: input.subject } : undefined,
    });
  }

  async createMessage(input: {
    conversationId: number;
    content: string;
    messageType: "incoming" | "outgoing";
    /** Set true when replaying a message that originated in Chatwoot, to avoid firing outbound automations twice. */
    private?: boolean;
    contentAttributes?: Record<string, unknown>;
  }): Promise<ChatwootMessage> {
    return this.request<ChatwootMessage>(
      "POST",
      `/conversations/${input.conversationId}/messages`,
      {
        content: input.content,
        message_type: input.messageType,
        private: input.private ?? false,
        content_attributes: input.contentAttributes,
      },
    );
  }

  async getConversation(conversationId: number): Promise<ChatwootConversation> {
    return this.request<ChatwootConversation>("GET", `/conversations/${conversationId}`);
  }
}
