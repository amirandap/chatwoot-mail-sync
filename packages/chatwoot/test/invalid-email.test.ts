import { test } from "node:test";
import assert from "node:assert/strict";
import { isRejectedContactEmail } from "../dist/index.js";

test("recognises a contact rejected for its email, so one message cannot block the mailbox", () => {
  assert.equal(isRejectedContactEmail(new Error('Chatwoot API 422 on /contacts: {"message":"Email Invalid email","attributes":["email"]}')), true);
  assert.equal(isRejectedContactEmail(new Error("Chatwoot API 500 on /contacts: boom")), false);
  assert.equal(isRejectedContactEmail(new Error('Chatwoot API 422 on /contacts: {"message":"Phone number invalid"}')), false);
});
