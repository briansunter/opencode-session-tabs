import test from "node:test"
import assert from "node:assert/strict"
import { formatRelativeTime } from "../src/core.js"
import { NOW } from "./helpers/fixtures.js"

test("relative times cover minutes through years", () => {
  assert.equal(formatRelativeTime(NOW, NOW - 10_000), "just now")
  assert.equal(formatRelativeTime(NOW, NOW - 5 * 60_000), "5m ago")
  assert.equal(formatRelativeTime(NOW, NOW - 3 * 3_600_000), "3h ago")
  assert.equal(formatRelativeTime(NOW, NOW - 2 * 86_400_000), "2d ago")
  assert.equal(formatRelativeTime(NOW, NOW - 30 * 86_400_000), "Oct 15")
  assert.equal(formatRelativeTime(NOW, new Date("2022-01-05").getTime()), "Jan 5, 2022")
  assert.equal(formatRelativeTime(NOW, undefined), "unknown")
  assert.equal(formatRelativeTime(NOW, Number.NaN), "unknown")
})
