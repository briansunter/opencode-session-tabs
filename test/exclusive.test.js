import test from "node:test"
import assert from "node:assert/strict"
import { createExclusiveRunner } from "../src/tui/exclusive.ts"

test("a running flow blocks re-entry until it settles", async () => {
  const executed = []
  const run = createExclusiveRunner(() => {})
  let release
  const gate = new Promise(resolve => {
    release = resolve
  })
  const flow = () => {
    executed.push("first")
    return gate
  }
  run(flow)()
  run(flow)()
  await Promise.resolve()
  assert.deepEqual(executed, ["first"], "second invocation is ignored while busy")
  release()
  await gate
  await new Promise(resolve => setTimeout(resolve, 0))
  run(() => {
    executed.push("second")
  })()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(executed, ["first", "second"], "guard releases after the flow settles")
})

test("a rejected flow is toasted and releases the guard", async () => {
  const toasts = []
  const executed = []
  const run = createExclusiveRunner(options => {
    toasts.push(options)
  })
  run(async () => {
    throw new Error("boom")
  })()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(toasts, [{ message: "boom", variant: "error" }])
  run(() => {
    executed.push("next")
  })()
  await Promise.resolve()
  assert.deepEqual(executed, ["next"])
})

test("synchronous throws are caught as rejections", async () => {
  const toasts = []
  const run = createExclusiveRunner(options => {
    toasts.push(options)
  })
  run(() => {
    throw new Error("sync boom")
  })()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(toasts, [{ message: "sync boom", variant: "error" }])
})
