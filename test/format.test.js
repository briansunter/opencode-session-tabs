import test from "node:test"
import assert from "node:assert/strict"
import { formatRelativeTime, recentSessionText } from "../src/shared/format.ts"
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

test("recent text extracts the last user prompt and assistant reply on single lines", () => {
  const text = recentSessionText([
    { type: "user", text: "first prompt", time: { created: 1 } },
    { type: "assistant", content: [{ type: "reasoning", text: "hmm" }, { type: "text", text: "first answer" }] },
    { type: "user", text: "  fix\n  the bug  " },
    { type: "assistant", content: [{ type: "tool", tool: "edit" }] },
    { type: "assistant", content: [{ type: "text", text: "  done\n  already" }] },
  ])
  assert.equal(text, "You: fix the bug\nAgent: done already")
})

test("recent text ignores tool and system messages and truncates long lines", () => {
  const long = "x".repeat(400)
  const text = recentSessionText([
    { type: "system", text: "system noise" },
    { type: "assistant", content: [{ type: "text", text: long }] },
  ], { maxChars: 100 })
  assert.equal(text, `Agent: ${"x".repeat(49)}…`)
  assert.equal(recentSessionText([]), "")
  assert.equal(recentSessionText([{ type: "tool", tool: "edit" }]), "")
})
