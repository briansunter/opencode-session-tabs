import test from "node:test"
import assert from "node:assert/strict"
import { createBridge } from "../src/server/bridge.ts"
import { openInput as input } from "./helpers/fixtures.js"

test("bridge validates all existing sessions before emitting", async () => {
  let emitted = false
  const bridge = createBridge({
    getSession: async id => { if (id === "ses_two") throw new Error("not found") },
    emit: () => { emitted = true },
  })
  await assert.rejects(bridge.open(input), /not found/)
  assert.equal(emitted, false)
})

test("only one client claims a request; mismatched acknowledgement is ignored", async () => {
  let request
  const bridge = createBridge({ getSession: async () => {}, emit: data => {
    request = data
    assert.deepEqual(bridge.claim({ requestID: data.requestID, clientID: "a" }), { claimed: true })
    assert.deepEqual(bridge.claim({ requestID: data.requestID, clientID: "b" }), { claimed: false })
    assert.deepEqual(bridge.complete({ requestID: data.requestID, clientID: "b" }), { accepted: false })
    bridge.complete({ requestID: data.requestID, clientID: "a", opened: data.sessionIDs, alreadyOpen: [], focused: false })
  } })
  const result = await bridge.open(input)
  assert.deepEqual(result.opened, input.sessionIDs)
  assert.equal(request.focus, false)
  assert.deepEqual(bridge.claim({ requestID: request.requestID, clientID: "a" }), { claimed: false })
})

test("missing TUI times out, expires request, and never claims late", async () => {
  let request
  const bridge = createBridge({ getSession: async () => {}, emit: data => { request = data }, timeoutMs: 10 })
  await assert.rejects(bridge.open(input), /No TUI confirmation/)
  assert.deepEqual(bridge.claim({ requestID: request.requestID, clientID: "a" }), { claimed: false })
})

test("a claimed request that times out says the TUI was reached, not that it is missing", async () => {
  const bridge = createBridge({
    getSession: async () => {},
    emit: data => { bridge.claim({ requestID: data.requestID, clientID: "a" }) },
    timeoutMs: 10,
    claimedTimeoutMs: 10,
  })
  await assert.rejects(bridge.open(input), error => {
    assert.match(error.message, /A TUI accepted the request but did not confirm it in time/)
    assert.doesNotMatch(error.message, /No TUI confirmation/)
    return true
  })
})

test("a claim restarts the deadline so a slow TUI can still acknowledge", async () => {
  // Regression: the unclaimed deadline kept running after a claim, so a TUI
  // still opening a large cross-project batch always lost the race.
  const bridge = createBridge({
    getSession: async () => {},
    emit: data => {
      setTimeout(() => bridge.claim({ requestID: data.requestID, clientID: "a" }), 15)
      setTimeout(() => bridge.complete({
        requestID: data.requestID, clientID: "a", opened: data.sessionIDs, alreadyOpen: [], focused: false,
      }), 45)
    },
    timeoutMs: 30,
    claimedTimeoutMs: 100,
  })
  const result = await bridge.open(input)
  assert.deepEqual(result.opened, input.sessionIDs)
})

test("cancellation and plugin cleanup expire pending requests", async () => {
  for (const cancel of [true, false]) {
    const controller = new AbortController()
    let request
    const bridge = createBridge({ getSession: async () => {}, emit: data => {
      request = data
      if (cancel) controller.abort()
      else bridge.dispose()
    } })
    await assert.rejects(bridge.open(input, { signal: controller.signal }), cancel ? /cancelled/ : /unloaded/)
    assert.deepEqual(bridge.claim({ requestID: request.requestID, clientID: "a" }), { claimed: false })
  }
})

test("incomplete acknowledgements cannot report success", async () => {
  const bridge = createBridge({ getSession: async () => {}, emit: data => {
    bridge.claim({ requestID: data.requestID, clientID: "a" })
    bridge.complete({ requestID: data.requestID, clientID: "a", opened: ["ses_one"], alreadyOpen: [], focused: false })
  } })
  await assert.rejects(bridge.open(input), /did not confirm every/)
})
