import test from "node:test"
import assert from "node:assert/strict"
import { SessionTabs } from "../src/rpc.ts"
import { createRpcHandlers } from "../src/server/handlers.ts"

const opened = { opened: ["ses_a"], alreadyOpen: [], focused: false }
const saved = { name: "daily", sessionIDs: ["ses_a"], createdAt: 1, updatedAt: 2 }

function fakeBridge() {
  const calls = []
  return {
    calls,
    async open(input, options) {
      calls.push({ method: "open", input, options })
      return opened
    },
    claim(input) {
      calls.push({ method: "claim", input })
      return { claimed: true }
    },
    complete(input) {
      calls.push({ method: "complete", input })
      return { accepted: true }
    },
  }
}

function fakeStore() {
  const calls = []
  return {
    calls,
    async list() {
      return [saved]
    },
    async save(input, options) {
      calls.push({ method: "save", input, options })
      return saved
    },
    async remove(input) {
      calls.push({ method: "remove", input })
      return { removed: true }
    },
  }
}

test("handlers cover exactly the RPC definition's methods", () => {
  const handlers = createRpcHandlers({ bridge: fakeBridge(), workspaces: fakeStore() })
  assert.deepEqual(Object.keys(handlers).sort(), Object.keys(SessionTabs.methods).sort())
  assert.deepEqual(Object.keys(SessionTabs.methods).sort(), [
    "claim",
    "complete",
    "open",
    "workspaceList",
    "workspaceRemove",
    "workspaceSave",
  ])
})

test("bridge handlers delegate and forward the call signal", async () => {
  const bridge = fakeBridge()
  const handlers = createRpcHandlers({ bridge, workspaces: fakeStore() })
  const controller = new AbortController()
  assert.deepEqual(
    await handlers.open({ originSessionID: "ses_origin", sessionIDs: ["ses_a"] }, { signal: controller.signal }),
    opened,
  )
  assert.deepEqual(await handlers.claim({ requestID: "req_1", clientID: "cli_1" }), { claimed: true })
  assert.deepEqual(
    await handlers.complete({ requestID: "req_1", clientID: "cli_1", opened: ["ses_a"], alreadyOpen: [], focused: false }),
    { accepted: true },
  )
  assert.deepEqual(bridge.calls, [
    {
      method: "open",
      input: { originSessionID: "ses_origin", sessionIDs: ["ses_a"] },
      options: { signal: controller.signal },
    },
    { method: "claim", input: { requestID: "req_1", clientID: "cli_1" } },
    {
      method: "complete",
      input: { requestID: "req_1", clientID: "cli_1", opened: ["ses_a"], alreadyOpen: [], focused: false },
    },
  ])
})

test("workspace handlers delegate and forward the call signal", async () => {
  const store = fakeStore()
  const handlers = createRpcHandlers({ bridge: fakeBridge(), workspaces: store })
  const controller = new AbortController()
  assert.deepEqual(await handlers.workspaceList(), { workspaces: [saved] })
  assert.deepEqual(
    await handlers.workspaceSave({ name: "daily", sessionIDs: ["ses_a"] }, { signal: controller.signal }),
    saved,
  )
  assert.deepEqual(await handlers.workspaceRemove({ name: "daily" }), { removed: true })
  assert.deepEqual(store.calls, [
    {
      method: "save",
      input: { name: "daily", sessionIDs: ["ses_a"] },
      options: { signal: controller.signal },
    },
    { method: "remove", input: { name: "daily" } },
  ])
})
