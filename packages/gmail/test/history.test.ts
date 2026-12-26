import { test } from "node:test";
import assert from "node:assert/strict";
import { iterateHistory, withQuotaRetry, HistoryTooOldError } from "../dist/history.js";

const quota = () => Object.assign(new Error("Quota exceeded for quota metric 'Total Query Cost'"), { code: 403 });
const msg = (id: string) => ({ data: { id, threadId: "t", payload: { headers: [] } } });

function fakeGmail(records: { id: string; ids: string[] }[], get: (id: string) => Promise<unknown>) {
  return {
    users: {
      history: {
        list: async () => ({
          data: { historyId: "900", history: records.map((r) => ({ id: r.id, messagesAdded: r.ids.map((i) => ({ message: { id: i } })) })) },
        }),
      },
      messages: { get: async ({ id }: { id: string }) => get(id) },
    },
  } as never;
}

test("waits and retries when Gmail reports the per-minute quota", async () => {
  const waits: number[] = [];
  let calls = 0;
  const result = await withQuotaRetry(async () => { if (++calls < 3) throw quota(); return "ok"; }, async (ms) => void waits.push(ms));
  assert.equal(result, "ok");
  assert.deepEqual(waits, [60_000, 60_000]);
});

test("does not retry other errors", async () => {
  let calls = 0;
  await assert.rejects(withQuotaRetry(async () => { calls++; throw Object.assign(new Error("forbidden"), { code: 403 }); }, async () => {}));
  assert.equal(calls, 1);
});

test("delivers each history record before fetching the next, so progress can be saved", async () => {
  const fetched: string[] = [];
  const gmail = fakeGmail([{ id: "101", ids: ["a"] }, { id: "102", ids: ["b"] }], async (id) => { fetched.push(id); return msg(id); });
  const seen: [string, string[], number][] = [];
  for await (const batch of iterateHistory(gmail, "100")) seen.push([batch.checkpoint, batch.newMessages.map((m) => m.providerMessageId), fetched.length]);
  assert.deepEqual(seen, [["101", ["a"], 1], ["102", ["b"], 2], ["900", [], 2]]);
});

test("an expired historyId is still reported as HistoryTooOldError", async () => {
  const gmail = { users: { history: { list: async () => { throw Object.assign(new Error("not found"), { code: 404 }); } } } } as never;
  await assert.rejects(async () => { for await (const _ of iterateHistory(gmail, "1")) void _; }, HistoryTooOldError);
});

test("the quota wait and retry limit are configurable", async () => {
  const waits: number[] = [];
  await assert.rejects(withQuotaRetry(async () => { throw quota(); }, async (ms) => void waits.push(ms), { waitMs: 10, maxRetries: 2 }));
  assert.deepEqual(waits, [10, 10]);
});
