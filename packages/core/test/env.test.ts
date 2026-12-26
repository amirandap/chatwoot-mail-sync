import { test } from "node:test";
import assert from "node:assert/strict";
import { intEnv } from "../dist/config/env.js";

test("uses the default when the variable is unset or empty", () => {
  assert.equal(intEnv("X", 5, {}), 5);
  assert.equal(intEnv("X", 5, { X: "" }), 5);
});

test("reads a positive integer and rejects anything else", () => {
  assert.equal(intEnv("X", 5, { X: "12" }), 12);
  for (const bad of ["0", "-1", "1.5", "abc"]) assert.throws(() => intEnv("X", 5, { X: bad }), /X must be a positive integer/);
});
