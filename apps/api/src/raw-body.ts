import type { FastifyInstance } from "fastify";

declare module "fastify" {
  interface FastifyRequest {
    /** Exact bytes of the JSON body, captured before parsing — needed to verify Chatwoot's HMAC signature (spec §44). */
    rawBody?: string;
  }
}

/**
 * Replaces Fastify's default JSON parser with one that stashes the raw
 * string on `request.rawBody` before parsing. Chatwoot's webhook signature
 * is computed over the exact bytes it sent — `JSON.stringify(request.body)`
 * can differ in key order/whitespace and would silently break verification
 * (see packages/chatwoot/src/verify-webhook.ts).
 */
export function registerRawBodyCapture(app: FastifyInstance): void {
  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    req.rawBody = body as string;
    try {
      done(null, body === "" ? undefined : JSON.parse(body as string));
    } catch (err) {
      done(err as Error, undefined);
    }
  });
}
