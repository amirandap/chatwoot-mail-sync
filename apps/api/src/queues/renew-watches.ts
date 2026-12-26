import type { Pool } from "pg";
import { MailboxRepository } from "@chatwoot-mail-sync/database";
import { gmailClientFor, registerWatch } from "@chatwoot-mail-sync/gmail";
import { decryptSecret } from "@chatwoot-mail-sync/core";
import { config } from "../config.js";


/** Spec §43. Renews only the expiration: the history cursor must not move, or unprocessed changes would be skipped. */
export async function renewExpiringWatches(db: Pool, withinMs = config.gmail.watchRenewWithinMs): Promise<void> {
  const mailboxes = new MailboxRepository(db);
  const expiring = await mailboxes.findWatchesExpiringSoon(withinMs);
  for (const mailbox of expiring) {
    if (!mailbox.encryptedRefreshToken) continue;
    try {
      const gmail = gmailClientFor(
        {
          clientId: config.google.clientId(),
          clientSecret: config.google.clientSecret(),
          redirectUri: config.google.redirectUri(),
        },
        decryptSecret(mailbox.encryptedRefreshToken, config.tokenEncryptionKey()),
      );
      const watch = await registerWatch(gmail, config.google.pubsubTopic());
      await mailboxes.updateWatchExpiration(mailbox.id, watch.expiration);
      console.log(JSON.stringify({ event: "watch_renewed", mailboxId: mailbox.id, expiration: watch.expiration }));
    } catch (err) {
      console.error(JSON.stringify({ event: "watch_renew_failed", mailboxId: mailbox.id, error: (err as Error).message }));
    }
  }
}

export function startWatchRenewal(db: Pool): NodeJS.Timeout {
  const run = () => renewExpiringWatches(db).catch((err) => console.error(JSON.stringify({ event: "watch_renewal_error", error: err.message })));
  void run();
  return setInterval(run, config.gmail.watchCheckMs);
}
