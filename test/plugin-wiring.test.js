import test from "node:test"
import assert from "node:assert/strict"
import { SessionTabs } from "../src/rpc.ts"
import { fakeDialog } from "./helpers/fake-dialog.js"

const session = sessionID => ({ id: sessionID, title: sessionID, location: { directory: "/code/app" }, time: { updated: 1 } })

test("server setup registers the RPC handlers and tool, then disposes on cleanup", async () => {
  const registered = []
  const emitted = []
  const tools = []
  const context = {
    session: {
      async get({ sessionID }) {
        if (sessionID === "ses_missing") throw { _tag: "SessionNotFoundError", sessionID, message: `Session not found: ${sessionID}` }
        if (sessionID === "ses_flaky") throw { _tag: "RpcError", message: "connection reset" }
        return session(sessionID)
      },
    },
    storage: {
      value: undefined,
      async get() {
        return this.value
      },
      async set(_key, value) {
        this.value = value
      },
    },
    rpc: {
      async register(definition, handlers) {
        registered.push({ definition, handlers })
        return {
          events: {
            async emit(name, data) {
              emitted.push({ name, data })
            },
          },
        }
      },
    },
    tool: {
      async transform(edit) {
        edit({ add: tool => tools.push(tool) })
      },
    },
  }
  const server = (await import("../src/index.ts")).default
  const cleanup = await server.setup(context)

  assert.equal(registered.length, 1)
  assert.equal(registered[0].definition, SessionTabs)
  assert.deepEqual(Object.keys(registered[0].handlers).sort(), Object.keys(SessionTabs.methods).sort())
  assert.equal(tools.length, 1)
  assert.equal(tools[0].name, "open_session_tabs")

  // End-to-end through the real bridge: the tool emits, a TUI claims and
  // acknowledges, and the tool returns the bridge result as JSON.
  const executing = tools[0].execute({ sessionIDs: ["ses_a"] }, { sessionID: "ses_origin" })
  await new Promise(resolve => setTimeout(resolve, 0))
  const requested = emitted.find(event => event.name === "requested")
  assert.ok(requested, "an open request was emitted")
  assert.equal(typeof requested.data.requestID, "string")
  assert.equal(requested.data.originSessionID, "ses_origin")
  assert.deepEqual(requested.data.sessionIDs, ["ses_a"])
  assert.equal(requested.data.focus, false)
  const claim = await registered[0].handlers.claim({ requestID: requested.data.requestID, clientID: "cli_1" })
  assert.deepEqual(claim, { claimed: true })
  const complete = await registered[0].handlers.complete({
    requestID: requested.data.requestID,
    clientID: "cli_1",
    opened: ["ses_a"],
    alreadyOpen: [],
    focused: false,
  })
  assert.deepEqual(complete, { accepted: true })
  const output = await executing
  assert.deepEqual(JSON.parse(output.content), { opened: ["ses_a"], alreadyOpen: [], focused: false })

  // Saved sets go through the real store backed by the fake storage.
  const saved = await registered[0].handlers.workspaceSave({ name: " daily ", sessionIDs: ["ses_a"] }, {})
  assert.equal(saved.name, "daily")
  assert.deepEqual(await registered[0].handlers.workspaceList(), { workspaces: [saved] })
  // The server's existence check: only a tagged not-found means "missing";
  // a transport failure surfaces as itself instead of a false "no longer exist".
  await assert.rejects(
    registered[0].handlers.workspaceSave({ name: "gone", sessionIDs: ["ses_missing"] }, {}),
    /1 session\(s\) no longer exist: ses_missing/,
  )
  await assert.rejects(
    registered[0].handlers.workspaceSave({ name: "flaky", sessionIDs: ["ses_flaky"] }, {}),
    error => error?.message === "connection reset",
  )
  assert.deepEqual((await registered[0].handlers.workspaceList()).workspaces.map(set => set.name), ["daily"])

  cleanup()
  await assert.rejects(
    registered[0].handlers.open({ originSessionID: "ses_origin", sessionIDs: ["ses_a"] }, {}),
    /plugin was unloaded/,
  )
})

test("TUI setup subscribes to requests, wraps dialogs, and registers the keymap layer", async () => {
  const dialogs = fakeDialog()
  const handlers = new Map()
  const layers = []
  let stopped = false
  const toasts = []
  const rpc = {
    events: {
      on(name, handler) {
        handlers.set(name, handler)
        return () => {
          stopped = true
        }
      },
    },
    workspaceList: async () => ({ workspaces: [] }),
  }
  const context = {
    options: { pickerBind: "ctrl+p" },
    location: { directory: "/code/app" },
    client: {
      rpc: () => rpc,
      message: { list: async () => ({ data: [] }) },
      session: { list: async () => ({ data: [] }), get: async () => session("ses_a") },
    },
    data: {
      location: { default: () => ({ directory: "/code/app" }) },
      session: {
        message: { sync: async () => {}, list: () => [] },
        get: () => undefined,
      },
    },
    ui: {
      dialog: dialogs.dialog,
      toast: { show: options => toasts.push(options) },
      format: { path: value => value },
      router: { current: () => ({ type: "home" }) },
      tabs: { enabled: () => true, list: () => [] },
    },
    keymap: {
      layer(factory) {
        layers.push(factory)
      },
      shortcuts: () => [],
    },
    themeMode: "dark",
  }
  const tui = (await import("../src/tui.ts")).default
  const cleanup = await tui.setup(context)

  assert.deepEqual([...handlers.keys()], ["requested"])
  assert.equal(layers.length, 1)
  const layer = layers[0]()
  assert.equal(layer.mode, "global")
  assert.deepEqual(layer.commands.map(command => command.id), [
    "local.session-tabs.picker",
    "local.session-tabs.workspaces",
  ])
  assert.deepEqual(layer.commands.map(command => command.bind), ["ctrl+p", "<leader>k"])

  // Both commands reach their flow through the wiring: an empty server shows
  // the picker's alert, and an empty workspace list offers to save open tabs.
  layer.commands[0].run()
  assert.equal((await dialogs.next()).kind, "alert")
  dialogs.closeAlert()
  await new Promise(resolve => setTimeout(resolve, 0))

  layer.commands[1].run()
  assert.equal((await dialogs.next()).kind, "alert")
  dialogs.closeAlert()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(toasts.at(-1), { message: "No open tabs to save.", variant: "warning" })

  cleanup()
  assert.equal(stopped, true)
})
