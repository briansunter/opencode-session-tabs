import test from "node:test"
import assert from "node:assert/strict"
import { openInput } from "../src/rpc.ts"
import { createSessionTool } from "../src/server/tool.ts"

const result = { opened: ["ses_a"], alreadyOpen: [], focused: false }

function toolWith(overrides = {}) {
  const calls = []
  const tool = createSessionTool({
    open: async (input, options) => {
      calls.push({ input, options })
      return result
    },
    getWorkspace: async () => undefined,
    ...overrides,
  })
  return { calls, tool }
}

test("the tool opens explicit session IDs from the calling session", async () => {
  const { calls, tool } = toolWith()
  const controller = new AbortController()
  const output = await tool.execute(
    { sessionIDs: ["ses_a"], focus: true },
    { sessionID: "ses_origin", signal: controller.signal },
  )
  assert.deepEqual(calls, [{
    input: { sessionIDs: ["ses_a"], originSessionID: "ses_origin", focus: true },
    options: { signal: controller.signal },
  }])
  assert.deepEqual(JSON.parse(output.content), result)
  assert.equal(tool.input, openInput)
  assert.equal(tool.name, "open_session_tabs")
})

test("a workspace name resolves to its saved session IDs", async () => {
  const { calls, tool } = toolWith({
    getWorkspace: async name => {
      assert.equal(name, "daily")
      return { sessionIDs: ["ses_a", "ses_b"] }
    },
  })
  const output = await tool.execute({ workspace: "daily" }, { sessionID: "ses_origin" })
  assert.deepEqual(calls[0].input, {
    sessionIDs: ["ses_a", "ses_b"],
    originSessionID: "ses_origin",
    focus: undefined,
  })
  assert.deepEqual(JSON.parse(output.content), result)
})

test("passing both sessionIDs and workspace is rejected before opening", async () => {
  const { calls, tool } = toolWith()
  await assert.rejects(
    tool.execute({ sessionIDs: ["ses_a"], workspace: "daily" }, { sessionID: "ses_origin" }),
    /either sessionIDs or workspace/,
  )
  assert.deepEqual(calls, [])
})

test("passing neither sessionIDs nor workspace is rejected", async () => {
  const { calls, tool } = toolWith()
  await assert.rejects(tool.execute({}, { sessionID: "ses_origin" }), /Provide sessionIDs or a saved workspace name/)
  assert.deepEqual(calls, [])
})

test("an unknown workspace names the missing set", async () => {
  const { calls, tool } = toolWith()
  await assert.rejects(
    tool.execute({ workspace: "missing" }, { sessionID: "ses_origin" }),
    /No saved session set named "missing"/,
  )
  assert.deepEqual(calls, [])
})
