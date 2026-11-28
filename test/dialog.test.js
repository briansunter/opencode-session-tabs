import test from "node:test"
import assert from "node:assert/strict"
import { createTickedDialog } from "../src/tui/dialog.ts"

function fakeHost() {
  const calls = []
  return {
    calls,
    show(render, onClose) {
      calls.push({ method: "show", render, onClose })
    },
    set(options) {
      calls.push({ method: "set", options })
    },
    async select(options) {
      calls.push({ method: "select", options })
      return options.options[0]?.value
    },
    async prompt(options) {
      calls.push({ method: "prompt", options })
      return "name"
    },
    async confirm(options) {
      calls.push({ method: "confirm", options })
      return true
    },
    async alert(options) {
      calls.push({ method: "alert", options })
      return undefined
    },
    clear() {
      calls.push({ method: "clear" })
    },
  }
}

test("deferred dialog calls yield a macrotask before reaching the host", async () => {
  const host = fakeHost()
  const dialog = createTickedDialog(host)
  const render = () => null

  const shown = dialog.show(render)
  assert.deepEqual(host.calls, [], "show waits for the host's key dispatch")
  await shown
  assert.deepEqual(host.calls, [{ method: "show", render, onClose: undefined }])

  const options = { title: "Pick", options: [{ title: "A", value: "a" }] }
  const selected = dialog.select(options)
  assert.equal(host.calls.length, 1, "select waits")
  assert.equal(await selected, "a")

  const prompted = dialog.prompt({ title: "Name" })
  assert.equal(host.calls.length, 2, "prompt waits")
  assert.equal(await prompted, "name")

  const confirmed = dialog.confirm({ title: "Sure?", message: "Go" })
  assert.equal(host.calls.length, 3, "confirm waits")
  assert.equal(await confirmed, true)

  const alerted = dialog.alert({ title: "Notice", message: "Done" })
  assert.equal(host.calls.length, 4, "alert waits")
  await alerted
  assert.deepEqual(host.calls.map(call => call.method), ["show", "select", "prompt", "confirm", "alert"])
})

test("synchronous dialog calls reach the host immediately", () => {
  const host = fakeHost()
  const dialog = createTickedDialog(host)
  dialog.set({ size: "large" })
  dialog.clear()
  assert.deepEqual(host.calls, [
    { method: "set", options: { size: "large" } },
    { method: "clear" },
  ])
})
