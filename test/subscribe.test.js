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

test("a TUI unloaded mid-claim releases the request with an error instead of stalling it", async () => {
  const h = host()
  let listener, dispose
  const completions = []
  const rpc = {
    events: { on: (name, fn) => { listener = fn; return () => {} } },
    claim: async () => { dispose(); return { claimed: true } },
    complete: async data => { completions.push(data) },
  }
  dispose = subscribeTui(h.context, rpc)
  await listener({ location: { directory: "/project/origin" }, data: { ...input, requestID: "req1", focus: false } })
  assert.equal(completions.length, 1)
  assert.deepEqual(completions[0].opened, [])
  assert.match(completions[0].error, /unloaded/)
  assert.deepEqual(h.ids, ["ses_origin"], "no tabs opened")
})

test("a routing failure is reported, never rejected out of the listener", async () => {
  const h = host()
  h.context.ui.router.current = () => { throw new Error("router torn down") }
  let listener
  const toasts = []
  h.context.ui.toast = { show: options => toasts.push(options) }
  const rpc = {
    events: { on: (name, fn) => { listener = fn; return () => {} } },
    claim: async () => ({ claimed: true }),
    complete: async () => {},
  }
  subscribeTui(h.context, rpc)
  await listener({ location: {}, data: { ...input, requestID: "req1", focus: false } })
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0].variant, "error")
})

test("failures after unload never touch the torn-down toast surface", async () => {
  const h = host()
  let listener, dispose
  h.context.ui.toast = { show: () => { throw new Error("toast surface gone") } }
  const rpc = {
    events: { on: (name, fn) => { listener = fn; return () => {} } },
    claim: async () => { dispose(); return { claimed: true } },
    complete: async () => { throw new Error("server reloading") },
  }
  dispose = subscribeTui(h.context, rpc)
  await listener({ location: {}, data: { ...input, requestID: "req1", focus: false } }) // must not reject
  // And an event delivered after unload is ignored outright.
  h.context.ui.router.current = () => { throw new Error("router torn down") }
  await listener({ location: {}, data: { ...input, requestID: "req2", focus: false } })
})
