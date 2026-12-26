import { test } from "node:test";
import assert from "node:assert/strict";
import { isForwardableOutgoingMessage } from "../dist/index.js";

const base = { event: "message_created", message_type: "outgoing", private: false, sender: { type: "user" } };

test("an agent reply written in Chatwoot is sent by email", () => {
  assert.equal(isForwardableOutgoingMessage(base as never), true);
});

test("a message imported from Gmail is never sent again", () => {
  assert.equal(isForwardableOutgoingMessage({ ...base, content_attributes: { gmail_message_id: "abc" } } as never), false);
});
