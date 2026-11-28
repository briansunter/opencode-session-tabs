import test from "node:test"
import assert from "node:assert/strict"
import { validateWorkspaceName } from "../src/shared/workspaces.ts"

test("workspace names are trimmed, bounded, and control-character free", () => {
  assert.equal(validateWorkspaceName("  daily  "), "daily")
  assert.equal(validateWorkspaceName("a".repeat(64)), "a".repeat(64))
  for (const bad of ["", "   ", "a".repeat(65), "line\nbreak", "tab\tchar", 42, null, undefined]) {
    assert.throws(() => validateWorkspaceName(bad), /name/i)
  }
})
