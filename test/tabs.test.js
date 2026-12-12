import test from "node:test"
import assert from "node:assert/strict"
import { openTabsInTui } from "../src/tui/host.ts"
import { openInput as input } from "./helpers/fixtures.js"
import { fakeTuiHost as host } from "./helpers/tui-host.js"

test("opens cross-project sessions in order, preserves focus, and is idempotent", async () => {
  const h = host()
  const result = await openTabsInTui(h.context, input)
  assert.deepEqual(result, { opened: ["ses_one", "ses_two"], alreadyOpen: [], focused: false })
  assert.equal(h.focused(), "ses_origin")
  assert.deepEqual(h.synced, ["ses_one", "ses_two"])
  const again = await openTabsInTui(h.context, { ...input, focus: true })
  assert.deepEqual(again, { opened: [], alreadyOpen: ["ses_one", "ses_two"], focused: true })
  assert.equal(h.focused(), "ses_two")
})

test("disabled tabs and failed preload never open a partial batch", async () => {
  for (const options of [{ enabled: false }, { failSync: "ses_two" }]) {
    const h = host(options)
    await assert.rejects(openTabsInTui(h.context, input))
    assert.deepEqual(h.ids, ["ses_origin"])
  }
})

test("waits for asynchronously projected tabs before confirming success", async () => {
  const h = host()
  h.context.ui.tabs.open = id => { setTimeout(() => h.ids.push(id), 40) }
  const result = await openTabsInTui(h.context, { sessionIDs: ["ses_one"] })
  assert.deepEqual(result, { opened: ["ses_one"], alreadyOpen: [], focused: false })
  assert.equal(h.focused(), "ses_origin")
})

test("partial host failures report confirmed tabs without closing anything", async () => {
  const h = host({ failOpen: "ses_two" })
  const result = await openTabsInTui(h.context, input)
  assert.deepEqual(result.opened, ["ses_one"])
  assert.match(result.error, /did not retain/)
  assert.deepEqual(h.ids, ["ses_origin", "ses_one"])
})

test("host failures thrown as plain objects report a readable error string", async () => {
  // The error field crosses the RPC complete schema as a string, so a
  // non-Error throw must still render its message, not "[object Object]".
  const h = host()
  h.context.ui.tabs.open = () => {
    throw { _tag: "RpcError", type: "rpc.internal", message: "tab host exploded" }
  }
  const result = await openTabsInTui(h.context, { sessionIDs: ["ses_one"] })
  assert.equal(result.error, "tab host exploded")
  assert.deepEqual(result.opened, [])
  assert.deepEqual(h.ids, ["ses_origin"])
})

test("child sessions are rejected before any tab opens, with the parent named", async () => {
  // Regression (live hit): a subagent session picked in the picker opened the
  // parent's tab and then reported "OpenCode did not retain" the child.
  const h = host()
  let openCalls = 0
  const realOpen = h.context.ui.tabs.open
  h.context.ui.tabs.open = id => { openCalls += 1; realOpen(id) }
  h.context.data.session.get = id => (id === "ses_child" ? { id, parentID: "ses_parent" } : { id })
  await assert.rejects(
    openTabsInTui(h.context, { sessionIDs: ["ses_child"] }),
    /ses_child is a child session\. Open parent ses_parent instead; child sessions appear inside parent\. No tabs were opened\./,
  )
  assert.equal(openCalls, 0)
  assert.deepEqual(h.ids, ["ses_origin"], "no tabs were opened")
})

test("a mixed batch of roots and children opens nothing at all", async () => {
  // The whole request is rejected rather than partially opened or silently
  // normalized to parent IDs: the reported result must match the request.
  const h = host()
  let openCalls = 0
  const realOpen = h.context.ui.tabs.open
  h.context.ui.tabs.open = id => { openCalls += 1; realOpen(id) }
  h.context.data.session.get = id => (id === "ses_child" ? { id, parentID: "ses_parent" } : { id })
  await assert.rejects(
    openTabsInTui(h.context, { sessionIDs: ["ses_one", "ses_child", "ses_two"] }),
    /Open parent ses_parent instead/,
  )
  assert.equal(openCalls, 0, "even the roots requested before the child were not opened")
  assert.deepEqual(h.ids, ["ses_origin"])
  assert.deepEqual(h.synced, ["ses_one", "ses_child", "ses_two"], "sessions were still preloaded")
})

test("hosts without a cached session getter keep opening (feature-checked preflight)", async () => {
  // Older hosts and test doubles expose only data.session.sync; without a
  // getter the child preflight is skipped, not a crash. ses_child would be
  // rejected if the getter existed.
  const h = host()
  assert.equal(typeof h.context.data.session.get, "undefined")
  const result = await openTabsInTui(h.context, { sessionIDs: ["ses_child"] })
  assert.deepEqual(result, { opened: ["ses_child"], alreadyOpen: [], focused: false })
})

test("an uncached session lookup is not treated as a child", async () => {
  const h = host()
  h.context.data.session.get = () => undefined // sync did not cache it: cannot classify
  const result = await openTabsInTui(h.context, { sessionIDs: ["ses_one"] })
  assert.deepEqual(result, { opened: ["ses_one"], alreadyOpen: [], focused: false })
})

test("a stalled session preload times out before any tab opens", async () => {
  const h = host()
  h.context.data.session.sync = () => new Promise(() => {})
  const outcome = openTabsInTui(h.context, input, { preloadTimeoutMs: 10 })
  await assert.rejects(outcome, /Timed out loading the sessions.*No tabs were opened/)
  assert.deepEqual(h.ids, ["ses_origin"])
})
