import test from "node:test"
import assert from "node:assert/strict"
import { isSessionNotFound, MAX_TAB_SESSIONS, validateSessionIDs } from "../src/shared/sessions.ts"
import { sessionNotFound } from "./helpers/fixtures.js"

test("validates bounded session IDs and deduplicates", () => {
  assert.equal(MAX_TAB_SESSIONS, 20)
  assert.deepEqual(validateSessionIDs(["ses_one", "ses_one"]), ["ses_one"])
  assert.equal(validateSessionIDs(Array.from({ length: 20 }, (_, index) => `ses_${index}`)).length, 20)
  for (const value of [[], ["other"], ["ses_!"], Array.from({ length: 21 }, (_, index) => `ses_${index}`), null]) {
    assert.throws(() => validateSessionIDs(value))
  }
})

test("only a definite session-not-found counts as missing", () => {
  // The server's real 404 body, as the client rejects with it.
  assert.equal(isSessionNotFound(sessionNotFound("ses_x")), true)
  assert.equal(isSessionNotFound(Object.assign(new Error("gone"), { name: "SessionNotFoundError" })), true)
  assert.equal(isSessionNotFound(new Error("Session not found: ses_x")), true)
  for (const other of [
    undefined,
    null,
    "Session not found",
    new Error("not found"),
    new Error("fetch failed"),
    new DOMException("The operation timed out.", "TimeoutError"),
    { _tag: "RpcError", message: "Session not found: ses_x" }, // a different tagged error
    { _tag: "LocationNotFoundError", message: "Location not found" },
    { _tag: "RpcError", type: "rpc.internal", message: "location not found" },
  ]) {
    assert.equal(isSessionNotFound(other), false, String(other?.message ?? other))
  }
})
