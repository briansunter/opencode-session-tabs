import test from "node:test"
import assert from "node:assert/strict"
import { discoverSessions } from "../src/tui/discovery.ts"

const session = (id, directory = "/code/app") => ({ id, title: id, location: { directory }, time: { updated: 1 } })

test("discovery follows cursors until the server stops offering pages", async () => {
  const calls = []
  const list = async (pageInput, options) => {
    calls.push({ pageInput, options })
    if (pageInput.cursor === undefined) return { data: [session("ses_a"), session("ses_b")], cursor: { next: "c2" } }
    if (pageInput.cursor === "c2") return { data: [session("ses_c")], cursor: { next: null } }
    throw new Error("unexpected cursor")
  }
  const result = await discoverSessions({ list })
  assert.deepEqual(result.sessions.map(entry => entry.id), ["ses_a", "ses_b", "ses_c"])
  assert.equal(result.pages, 2)
  assert.equal(result.truncated, false)
  assert.deepEqual(calls.map(call => call.pageInput), [
    { limit: 100, order: "desc" },
    { limit: 100, order: "desc", cursor: "c2" },
  ])
})

test("discovery deduplicates ids, skips malformed entries, and stops on empty pages", async () => {
  const list = async pageInput => {
    if (pageInput.cursor === undefined) {
      return { data: [session("ses_a"), session("ses_a"), null, { title: "no id" }, 7], cursor: { next: "c2" } }
    }
    return { data: [], cursor: { next: "c3" } } // empty page ends discovery defensively
  }
  const result = await discoverSessions({ list })
  assert.deepEqual(result.sessions.map(entry => entry.id), ["ses_a"])
  assert.equal(result.pages, 2)
  assert.equal(result.truncated, false)
})

test("discovery reports truncation when the page cap cuts the list short", async () => {
  let n = 0
  const list = async () => {
    n += 1
    return { data: [session(`ses_${n}`)], cursor: { next: "more" } }
  }
  const capped = await discoverSessions({ list, maxPages: 3, pageSize: 5 })
  assert.equal(capped.pages, 3)
  assert.equal(capped.truncated, true)
  assert.deepEqual(capped.sessions.map(entry => entry.id), ["ses_1", "ses_2", "ses_3"])
  const single = await discoverSessions({ list, maxPages: 1, pageSize: 5 })
  assert.deepEqual(single, { sessions: [session("ses_4")], pages: 1, truncated: true })
})

test("discovery stays bounded when a broken server repeats one page", async () => {
  const list = async () => ({ data: [session("ses_a")], cursor: { next: "same" } })
  const result = await discoverSessions({ list })
  assert.equal(result.pages, 10)
  assert.equal(result.truncated, true)
  assert.deepEqual(result.sessions.map(entry => entry.id), ["ses_a"], "repeated ids are deduplicated")
})

test("discovery forwards its abort signal to every page request", async () => {
  const controller = new AbortController()
  const seen = []
  const list = async (pageInput, options) => {
    seen.push(options.signal)
    return { data: [session("ses_a")], cursor: { next: null } }
  }
  await discoverSessions({ list, signal: controller.signal })
  assert.deepEqual(seen, [controller.signal])
})

test("discovery propagates page failures and validates its arguments", async () => {
  await assert.rejects(
    discoverSessions({ list: async () => { throw new Error("server exploded") } }),
    /server exploded/,
  )
  await assert.rejects(discoverSessions({}), /session list function/)
  for (const bad of [{ pageSize: 0 }, { maxPages: 0 }, { pageSize: 1.5 }, { maxPages: Number.NaN }]) {
    await assert.rejects(discoverSessions({ list: async () => ({}), ...bad }), /positive integers/)
  }
})

test("discovery lists only root sessions; child/subagent sessions are excluded", async () => {
  // Regression (live hit): the picker offered subagent sessions; opening one
  // landed on the parent's tab instead and then reported "did not retain".
  const roots = [session("ses_root1"), { ...session("ses_root2"), parentID: null }, { ...session("ses_root3"), parentID: "" }]
  const children = [
    { ...session("ses_child1"), parentID: "ses_root1" },
    { ...session("ses_child2"), parentID: "ses_child1" }, // nested subagent
  ]
  const result = await discoverSessions({ list: async () => ({ data: [...children, ...roots], cursor: { next: null } }) })
  assert.deepEqual(result.sessions.map(entry => entry.id), ["ses_root1", "ses_root2", "ses_root3"])
})

test("pages containing only child sessions still advance the cursor; later roots are never lost", async () => {
  const list = async pageInput => {
    if (pageInput.cursor === undefined) return { data: [{ ...session("ses_child"), parentID: "ses_root" }], cursor: { next: "p2" } }
    if (pageInput.cursor === "p2") return { data: [{ ...session("ses_child2"), parentID: "ses_root" }], cursor: { next: "p3" } }
    return { data: [session("ses_root")], cursor: { next: null } }
  }
  const result = await discoverSessions({ list })
  assert.deepEqual(result.sessions.map(entry => entry.id), ["ses_root"])
  assert.equal(result.pages, 3)
  assert.equal(result.truncated, false)
})
