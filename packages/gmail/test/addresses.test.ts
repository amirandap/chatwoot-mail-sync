import { test } from "node:test";
import assert from "node:assert/strict";
import { parseGmailMessage } from "../dist/parse-message.js";

const parseTo = (value: string) => parseGmailMessage({ id: "1", payload: { headers: [{ name: "To", value }] } }).to;

test("drops header entries that are not email addresses", () => {
  assert.deepEqual(parseTo("undisclosed-recipients:;"), []);
  assert.deepEqual(parseTo("Lista:;, Ana <ana@example.com>"), [{ name: "Ana", email: "ana@example.com" }]);
});
