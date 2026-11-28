import test from "node:test"
import assert from "node:assert/strict"

// The entrypoints are host wiring: importing them runs Plugin.define but not
// setup. This pins the ids OpenCode loads and catches broken import graphs.
test("server and TUI entrypoints define their plugin ids", async () => {
  const server = (await import("../src/index.ts")).default
  const tui = (await import("../src/tui.ts")).default
  assert.equal(server.id, "local.session-tabs")
  assert.equal(tui.id, "local.session-tabs.tui")
  assert.equal(typeof server.setup, "function")
  assert.equal(typeof tui.setup, "function")
})

test("root entrypoint shims resolve to the src entrypoints", async () => {
  const server = (await import("../src/index.ts")).default
  const tui = (await import("../src/tui.ts")).default
  assert.equal((await import("../index.ts")).default, server)
  assert.equal((await import("../tui.ts")).default, tui)
})
