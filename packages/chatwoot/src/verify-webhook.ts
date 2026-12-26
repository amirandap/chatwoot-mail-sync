import { createHmac, timingSafeEqual } from "node:crypto";

const MAX_CLOCK_SKEW_SECONDS = 5 * 60; // spec §44 replay protection

/**
 * Chatwoot DOES sign its outgoing webhooks (verified against the official
 * docs — an earlier version of this file wrongly assumed it didn't and
 * relied on a shared secret in the URL instead). Every request carries:
 *
 *   X-Chatwoot-Signature: sha256=<hex>
 *   X-Chatwoot-Timestamp: <unix seconds>
 *   X-Chatwoot-Delivery:  <uuid>
 *
 * signature = HMAC-SHA256(webhookSecret, `${timestamp}.${rawBody}`), where
 * `rawBody` is the exact bytes Chatwoot sent — NOT `JSON.stringify(parsed)`,
 * whose key order/whitespace can differ from the wire bytes and silently
 * break verification. The caller MUST pass the untouched raw body (see
 * apps/api's raw-body content-type parser on the /webhooks/chatwoot route).
 *
 * `webhookSecret` is the per-webhook `secret` Chatwoot returns from
 * `POST /api/v1/accounts/:id/webhooks` (or shows in Settings → Integrations
 * → Webhooks) — not a value the operator picks themselves.
 */
export function verifyChatwootWebhookSignature(input: {
  signatureHeader: string | undefined;
  timestampHeader: string | undefined;
  rawBody: string;
  webhookSecret: string;
}): boolean {
  const { signatureHeader, timestampHeader, rawBody, webhookSecret } = input;
  if (!signatureHeader || !timestampHeader) return false;

  const timestamp = Number(timestampHeader);
  if (!Number.isFinite(timestamp)) return false;
  const skew = Math.abs(Date.now() / 1000 - timestamp);
  if (skew > MAX_CLOCK_SKEW_SECONDS) return false;

  const expected = `sha256=${createHmac("sha256", webhookSecret).update(`${timestampHeader}.${rawBody}`).digest("hex")}`;

  const a = Buffer.from(signatureHeader);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
