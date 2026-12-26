import { gmail, gmail_v1 } from "@googleapis/gmail";
import { OAuth2Client } from "google-auth-library";

export type GmailOAuthConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
};

/**
 * Spec §19 — minimal scopes for the MVP: read+modify (to remove/add labels
 * later in Phase 2, and because `history.list` needs `gmail.modify` to see
 * label changes) and send.
 */
export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.send",
];

export function createOAuthClient(config: GmailOAuthConfig): OAuth2Client {
  return new OAuth2Client(config.clientId, config.clientSecret, config.redirectUri);
}

export function buildConsentUrl(client: OAuth2Client, state: string): string {
  return client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent", // forces a refresh_token even on re-consent
    scope: GMAIL_SCOPES,
    state,
  });
}

export type GmailTokens = {
  accessToken: string;
  refreshToken: string;
  expiryDate: number | null;
};

export async function exchangeCodeForTokens(
  client: OAuth2Client,
  code: string,
): Promise<GmailTokens> {
  const { tokens } = await client.getToken(code);
  if (!tokens.refresh_token) {
    throw new Error(
      "Google did not return a refresh_token — the account may have already granted consent; revoke access at https://myaccount.google.com/permissions and retry",
    );
  }
  return {
    accessToken: tokens.access_token ?? "",
    refreshToken: tokens.refresh_token,
    expiryDate: tokens.expiry_date ?? null,
  };
}

export function gmailClientFor(config: GmailOAuthConfig, refreshToken: string): gmail_v1.Gmail {
  const auth = createOAuthClient(config);
  auth.setCredentials({ refresh_token: refreshToken });
  return gmail({ version: "v1", auth });
}
