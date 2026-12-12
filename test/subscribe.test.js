import test from "node:test"
import assert from "node:assert/strict"
import { subscribeTui } from "../src/tui/subscribe.ts"
import { openInput as input } from "./helpers/fixtures.js"
import { fakeTuiHost as host } from "./helpers/tui-host.js"

test("child rejections cross the subscriber intact: error reported, nothing opened", async () => {
  const h = host()
  h.context.data.session.get = id => (id === "ses_child" ? { id, parentID: "ses_parent" } : { id })
  let listener
  const completions = []
  const rpc = {
    events: { on: (name, fn) => { listener = fn; return () => {} } },
    claim: async () => ({ claimed: true }),
    complete: async (data, options) => { completions.push({ data, options }) },
  }
  subscribeTui(h.context, rpc)
  await listener({
    location: { directory: "/project/origin" },
    data: { originSessionID: "ses_origin", sessionIDs: ["ses_child"], requestID: "req1", focus: false },
  })
  assert.equal(completions.length, 1)
  assert.deepEqual(completions[0].data.opened, [])
  assert.deepEqual(completions[0].data.alreadyOpen, [])
  assert.match(completions[0].data.error, /Open parent ses_parent instead; child sessions appear inside parent/)
  assert.deepEqual(h.ids, ["ses_origin"])
})

test("TUI subscriber routes by origin and uses the event location for RPC", async () => {
  const h = host()
  let listener, stopped = false
  const claims = [], completions = []
  const rpc = {
    events: { on: (name, fn) => { assert.equal(name, "requested"); listener = fn; return () => { stopped = true } } },
    claim: async (data, options) => { claims.push({ data, options }); return { claimed: true } },
    complete: async (data, options) => { completions.push({ data, options }) },
  }
  const dispose = subscribeTui(h.context, rpc)
  const event = { location: { directory: "/project/origin" }, data: { ...input, requestID: "req1", focus: false } }
  await listener({ ...event, data: { ...event.data, originSessionID: "ses_unrelated" } })
  assert.equal(claims.length, 0)
  await listener(event)
  assert.equal(claims.length, 1)
  assert.deepEqual(completions[0].data.opened, input.sessionIDs)
  assert.deepEqual(completions[0].options.location, event.location)
  dispose()
  assert.equal(stopped, true)
  await listener(event)
  assert.equal(claims.length, 1)
})

test("the acknowledgement gets its own deadline, independent of the claim's", async () => {
  // Regression: one 10s signal covered claim, tab opening, and complete, so a
  // slow open aborted the acknowledgement after the tabs had opened.
  const h = host()
  let listener
  const claims = [], completions = []
  const rpc = {
    events: { on: (name, fn) => { listener = fn; return () => {} } },
    claim: async (data, options) => { claims.push(options); return { claimed: true } },
    complete: async (data, options) => { completions.push(options) },
  }
  subscribeTui(h.context, rpc)
  await listener({ location: { directory: "/project/origin" }, data: { ...input, requestID: "req1", focus: false } })
  assert.equal(completions.length, 1)
  assert.ok(claims[0].signal instanceof AbortSignal)
  assert.ok(completions[0].signal instanceof AbortSignal)
  assert.notEqual(completions[0].signal, claims[0].signal)
  assert.equal(completions[0].signal.aborted, false)
})
