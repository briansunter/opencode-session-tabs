import test from "node:test"
import assert from "node:assert/strict"
import { createPreviewLoader, createPreviewSource } from "../src/tui/preview.ts"

test("preview loader lets only the newest request cache or report", async () => {
  const gates = {}
  const loader = createPreviewLoader({
    load: id =>
      new Promise(resolve => {
        gates[id] = value => resolve(value)
      }),
  })
  const first = loader.load("ses_a")
  const second = loader.load("ses_b")
  gates.ses_b("latest text")
  assert.equal(await second, "latest text")
  gates.ses_a("stale text")
  assert.equal(await first, null, "superseded load resolves null")
  assert.equal(loader.peek("ses_a"), undefined)
  assert.equal(loader.peek("ses_b"), "latest text")
  // The cached value is reused without another load.
  assert.equal(await loader.load("ses_b"), "latest text")
})

test("preview loader rejects failures for the newest load without caching them", async () => {
  let failures = 0
  const loader = createPreviewLoader({
    load: async () => {
      failures++
      throw new Error("boom")
    },
  })
  await assert.rejects(loader.load("ses_a"), /boom/)
  assert.equal(loader.peek("ses_a"), undefined)
  assert.equal(failures, 1)
  await assert.rejects(loader.load("ses_a"), /boom/)
  assert.equal(failures, 2, "failures are not cached")
})

test("a superseded load that fails resolves null instead of rejecting", async () => {
  const gates = {}
  const loader = createPreviewLoader({
    load: id => new Promise((resolve, reject) => { gates[id] = { resolve, reject } }),
  })
  const first = loader.load("ses_a")
  const second = loader.load("ses_b")
  gates.ses_a.reject(new Error("late failure"))
  assert.equal(await first, null)
  gates.ses_b.resolve("ok")
  assert.equal(await second, "ok")
})

test("a cached load supersedes an in-flight one, which then resolves null even if it fails", async () => {
  const gates = {}
  const loader = createPreviewLoader({
    load: id => new Promise((resolve, reject) => { gates[id] = { resolve, reject } }),
  })
  const warm = loader.load("ses_b")
  gates.ses_b.resolve("cached text")
  assert.equal(await warm, "cached text")
  const inFlight = loader.load("ses_a")
  assert.equal(await loader.load("ses_b"), "cached text") // served from cache
  gates.ses_a.reject(new Error("late failure"))
  assert.equal(await inFlight, null, "the superseded load neither rejects nor reports")
})

test("preview source prefers the data cache and only falls back to the client when it holds nothing", async () => {
  const calls = { sync: [], client: [] }
  const cachedMessages = [
    { type: "user", text: "cached prompt" },
    { type: "assistant", content: [{ type: "text", text: "cached answer" }] },
  ]
  const source = createPreviewSource({
    sync: async id => { calls.sync.push(id) },
    cached: id => (id === "ses_local" ? cachedMessages : []),
    listMessages: async id => {
      calls.client.push(id)
      return { data: [{ type: "user", text: "remote prompt" }, { type: "assistant", content: [{ type: "text", text: "remote answer" }] }] }
    },
  })
  assert.equal(await source("ses_local"), "You: cached prompt\nAgent: cached answer")
  assert.deepEqual(calls, { sync: ["ses_local"], client: [] })
})

test("preview source falls back to the client when the data cache has never loaded the session", async () => {
  // Cross-location session: the TUI cache path fails or comes back empty.
  for (const sync of [
    async () => { throw new Error("cache sync failed") },
    async () => {},
  ]) {
    const clientCalls = []
    const source = createPreviewSource({
      sync,
      cached: () => [],
      listMessages: async id => {
        clientCalls.push(id)
        return { data: [{ type: "user", text: "remote prompt" }] }
      },
    })
    assert.equal(await source("ses_remote"), "You: remote prompt")
    assert.deepEqual(clientCalls, ["ses_remote"])
  }
})

test("preview source reports no text when neither source has messages", async () => {
  const source = createPreviewSource({
    sync: async () => {},
    cached: () => [],
    listMessages: async () => ({ data: [] }),
  })
  assert.equal(await source("ses_empty"), "")
})
