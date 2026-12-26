import type { gmail_v1 } from "@googleapis/gmail";

export type WatchResult = {
  historyId: string;
  /** Gmail watches expire after ~7 days (spec §43) — renew before this. */
  expiration: Date;
};

/**
 * Registers (or renews) the Pub/Sub push for this mailbox's inbox.
 * `topicName` is the full resource name: `projects/<project>/topics/<topic>`.
 */
export async function registerWatch(
  gmail: gmail_v1.Gmail,
  topicName: string,
): Promise<WatchResult> {
  const res = await gmail.users.watch({
    userId: "me",
    requestBody: {
      topicName,
      labelIds: ["INBOX"],
      labelFilterAction: "include",
    },
  });
  if (!res.data.historyId || !res.data.expiration) {
    throw new Error("Gmail watch() response missing historyId/expiration");
  }
  return {
    historyId: res.data.historyId,
    expiration: new Date(Number(res.data.expiration)),
  };
}

export async function stopWatch(gmail: gmail_v1.Gmail): Promise<void> {
  await gmail.users.stop({ userId: "me" });
}
