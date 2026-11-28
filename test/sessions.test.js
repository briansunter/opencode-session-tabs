import test from "node:test"
import assert from "node:assert/strict"
import { validateSessionIDs } from "../src/shared/sessions.ts"

test("validates bounded session IDs and deduplicates", () => {
  assert.deepEqual(validateSessionIDs(["ses_one", "ses_one"]), ["ses_one"])
  for (const value of [[], ["other"], ["ses_!"], Array(21).fill("ses_one"), null]) {
    assert.throws(() => validateSessionIDs(value))
  }
})
