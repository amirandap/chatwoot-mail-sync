/** Chatwoot refused the contact's email: retrying the same message can never succeed. */
export function isRejectedContactEmail(err: unknown): boolean {
  const message = err instanceof Error ? err.message : "";
  return message.startsWith("Chatwoot API 422 on /contacts") && message.includes("Invalid email");
}
