import test from "node:test"
import assert from "node:assert/strict"
import { discoverSessions } from "../src/tui/discovery.ts"
import { pickerCommands } from "../src/tui/picker/commands.ts"
import { runSessionPicker } from "../src/tui/picker/flow.ts"
import { NOW, settle } from "./helpers/fixtures.js"
import { fakeDialog } from "./helpers/fake-dialog.js"

const sessions = [
  { id: "ses_a", title: "Fix login bug", location: { directory: "/code/app" }, time: { updated: NOW - 60_000 } },
  { id: "ses_b", title: "Write docs", location: { directory: "/code/docs" }, time: { updated: NOW - 5 * 3_600_000 } },
  { id: "ses_c", location: { directory: "/code/app" }, time: { updated: NOW - 2 } },
]

// Rows are newest-first: ses_c (2s), ses_a (1m), ses_b (5h).
const previews = { ses_a: "You: why is login broken?\nAgent: token refresh expired" }


function makeDeps(overrides = {}) {
  const driver = fakeDialog()
  const opened = []
  const saved = []
  const toasts = []
  let controller
  const deps = {
    dialog: driver.dialog,
    layer: () => {},
    shortcut: () => undefined,
    loadSessions: async () => ({ sessions: sessions.slice() }),
    openTabs: async (ids, { focus } = {}) => {
      opened.push({ ids, focus })
      return { opened: ids, alreadyOpen: [], focused: focus === true }
    },
    loadPreviewText: async id => previews[id] ?? "",
    saveWorkspace: async (name, ids) => {
      saved.push({ name, ids })
      return { name, sessionIDs: ids, createdAt: NOW, updatedAt: NOW }
    },
    listWorkspaceNames: async () => [],
    toast: options => toasts.push(options),
    openTabIDs: () => [],
    formatPath: value => value,
    now: () => NOW,
    tabsEnabled: () => true,
    onController: value => {
      controller = value
    },
    ...overrides,
  }
  // Runs a footer-action binding exactly as the host keymap would: the same
  // run function the dialog's keymap layer binds to `bind`.
  const runBind = bind => {
    const command = pickerCommands(controller).find(entry => entry.bind === bind)
    if (!command) throw new Error(`no command bound to ${bind}`)
    return command.run()
  }
  return { driver, deps, opened, saved, toasts, controller: () => controller, runBind }
}

const ids = controller => controller.rows().map(row => row.id)

// ---------------------------------------------------------------------------
// Flow: dialog lifecycle against the fake host surface.
// ---------------------------------------------------------------------------

test("enter toggles and ctrl+o opens the selection in order; escape cancels with nothing opened", async () => {
  const { driver, deps, opened, controller, runBind } = makeDeps()
  const done = runSessionPicker(deps)
  const first = await driver.next()
  assert.equal(first.kind, "show")
  assert.deepEqual(driver.setCalls, [{ size: "large" }], "picker requests a large dialog")

  runBind("down") // highlight ses_a
  runBind("enter") // toggle it
  runBind("down") // highlight ses_b
  runBind("ctrl+t") // toggle it too (footer action path)
  runBind("ctrl+o")
  assert.deepEqual(await done, {
    status: "opened",
    opened: ["ses_a", "ses_b"],
    alreadyOpen: [],
    focused: false,
  })
  assert.deepEqual(opened, [{ ids: ["ses_a", "ses_b"], focus: false }])

  const solo = makeDeps()
  const soloDone = runSessionPicker(solo.deps)
  await solo.driver.next()
  solo.runBind("ctrl+o") // nothing selected: opens the highlighted session
  assert.deepEqual(await soloDone, {
    status: "opened",
    opened: ["ses_c"],
    alreadyOpen: [],
    focused: false,
  })
  assert.equal(solo.driver.currentShow(), undefined, "dialog cleared after open")
})

test("escape cancels the picker without opening tabs", async () => {
  const { driver, deps, opened, runBind } = makeDeps()
  const done = runSessionPicker(deps)
  await driver.next()
  runBind("enter")
  driver.closeShow() // host dialog Escape: onClose fires
  assert.deepEqual(await done, { status: "cancelled" })
  assert.deepEqual(opened, [])
})

test("ctrl+f opens the selection and focuses the last tab", async () => {
  const { driver, deps, opened, runBind } = makeDeps()
  const done = runSessionPicker(deps)
  await driver.next()
  runBind("down")
  runBind("enter") // ses_a
  runBind("down")
  runBind("enter") // ses_b
  runBind("ctrl+f")
  assert.deepEqual(await done, { status: "opened", opened: ["ses_a", "ses_b"], alreadyOpen: [], focused: true })
  assert.deepEqual(opened, [{ ids: ["ses_a", "ses_b"], focus: true }])
})

test("ctrl+o with an empty result list and no selection keeps the dialog up", async () => {
  const { driver, deps, opened, controller, runBind } = makeDeps()
  const done = runSessionPicker(deps)
  await driver.next()
  controller().setQuery("nope") // no rows, no selection
  const showsBefore = driver.shows.length
  runBind("ctrl+o")
  await settle(5)
  assert.equal(driver.shows.length, showsBefore, "no clear-and-reshow flicker")
  assert.ok(driver.currentShow(), "dialog still shown")
  driver.closeShow()
  assert.deepEqual(await done, { status: "cancelled" })
  assert.deepEqual(opened, [])
})

test("partial tab failures are reported as warnings, not successes", async () => {
  const { driver, deps, toasts, runBind } = makeDeps({
    openTabs: async (ids, { focus } = {}) => ({
      opened: ids.slice(0, 1),
      alreadyOpen: [],
      focused: false,
      error: "OpenCode did not retain tab ses_b.",
    }),
  })
  const done = runSessionPicker(deps)
  await driver.next()
  runBind("down")
  runBind("enter")
  runBind("down")
  runBind("enter")
  runBind("ctrl+o")
  const outcome = await done
  assert.equal(outcome.status, "error")
  assert.deepEqual(outcome.opened, ["ses_a"])
  assert.match(toasts.at(-1).message, /did not retain/)
  assert.equal(toasts.at(-1).variant, "warning")
})

test("disabled tabs explain themselves instead of opening a modal", async () => {
  const { driver, deps, toasts } = makeDeps({ tabsEnabled: () => false })
  const outcome = await runSessionPicker(deps)
  assert.deepEqual(outcome, { status: "cancelled" })
  assert.equal(driver.shows.length, 0)
  assert.match(toasts[0].message, /disabled/)
})

test("an empty session list is explained and never opens a modal", async () => {
  const { driver, deps } = makeDeps({ loadSessions: async () => ({ sessions: [] }) })
  const done = runSessionPicker(deps)
  const call = await driver.next()
  assert.equal(call.kind, "alert")
  driver.closeAlert()
  assert.deepEqual(await done, { status: "cancelled" })
})

test("the session list is discovered once at command start and stays a stable snapshot", async () => {
  let available = [sessions[0]]
  let loads = 0
  const { driver, deps, runBind } = makeDeps({
    loadSessions: async () => {
      loads++
      return { sessions: available.slice() }
    },
  })
  const done = runSessionPicker(deps)
  await driver.next()
  runBind("enter")
  available = sessions
  await settle(5)
  assert.equal(loads, 1, "toggling never re-queries the server")
  driver.closeShow()
  assert.deepEqual(await done, { status: "cancelled" })
})

test("saving the selection prompts for a validated name and reports overwrites", async () => {
  const { driver, deps, saved, runBind } = makeDeps({ listWorkspaceNames: async () => ["daily"] })
  const done = runSessionPicker(deps)
  await driver.next()
  runBind("down")
  runBind("enter") // select ses_a
  runBind("ctrl+s")

  const prompt = await driver.next()
  assert.equal(prompt.kind, "prompt")
  driver.answerPrompt("") // invalid: empty after trim
  const invalid = await driver.next()
  assert.equal(invalid.kind, "alert")
  driver.closeAlert()
  const retry = await driver.next()
  assert.equal(retry.kind, "prompt")
  driver.answerPrompt("daily") // existing name -> confirm overwrite
  const confirm = await driver.next()
  assert.equal(confirm.kind, "confirm")
  driver.answerConfirm(false) // choose rename
  const renamed = await driver.next()
  assert.equal(renamed.kind, "prompt")
  driver.answerPrompt("  review  ")

  const reopened = await driver.next()
  assert.equal(reopened.kind, "show", "picker re-shown after the save flow")
  assert.deepEqual(saved, [{ name: "review", ids: ["ses_a"] }])
  driver.closeShow()
  await done
})

test("the selection stays intact and actionable after a save-set round-trip", async () => {
  const { driver, deps, opened, controller, runBind } = makeDeps()
  const done = runSessionPicker(deps)
  await driver.next()
  runBind("down")
  runBind("enter") // ses_a
  controller().setQuery("login") // a query in flight while saving
  runBind("ctrl+s")
  const prompt = await driver.next()
  driver.answerPrompt("review")
  const reopened = await driver.next()
  assert.equal(reopened.kind, "show")

  assert.equal(controller().query(), "login", "query survives the save round-trip")
  runBind("ctrl+o") // still exactly the pre-save selection
  assert.deepEqual(await done, { status: "opened", opened: ["ses_a"], alreadyOpen: [], focused: false })
  assert.deepEqual(opened, [{ ids: ["ses_a"], focus: false }])
})

test("more than 20 selected: open and save refuse in place, keeping the picker and selection", async () => {
  // Regression: ctrl+a could select hundreds of sessions; ctrl+o then closed
  // the picker and failed validation, losing the selection, and ctrl+s
  // prompted for a name the server would reject.
  const many = Array.from({ length: 25 }, (_, index) => ({
    id: `ses_many${index}`,
    title: `Session ${index}`,
    location: { directory: "/code/app" },
    time: { updated: NOW - index * 1000 },
  }))
  const { driver, deps, opened, saved, toasts, controller, runBind } = makeDeps({
    loadSessions: async () => ({ sessions: many }),
  })
  const done = runSessionPicker(deps)
  await driver.next()
  controller().setQuery("session")
  runBind("ctrl+a")
  assert.equal(controller().selectedCount(), 25)
  assert.match(controller().titleLine(), /25 selected \(max 20\)/)
  const showsBefore = driver.shows.length
  for (const bind of ["ctrl+o", "ctrl+f", "ctrl+s"]) {
    runBind(bind)
    await settle(5)
    assert.match(toasts.at(-1).message, /25 sessions is over the limit of 20: the same cap as open_session_tabs, because more tabs than that at once are not usable\./)
    assert.match(toasts.at(-1).message, bind === "ctrl+s" ? /Split them into two sets/ : /open the rest as a second batch/)
    assert.equal(toasts.at(-1).variant, "warning")
  }
  assert.equal(driver.shows.length, showsBefore, "the dialog never closed")
  assert.ok(driver.currentShow(), "dialog still shown")
  assert.equal(driver.prompts.length, 0, "no name prompt for an unsavable set")
  assert.equal(controller().query(), "session")
  assert.equal(controller().selectedCount(), 25)
  assert.deepEqual(opened, [])
  assert.deepEqual(saved, [])
  // Deselecting down to the limit makes the same key work.
  for (let index = 0; index < 5; index++) controller().toggleAt(`ses_many${index}`)
  runBind("ctrl+o")
  const outcome = await done
  assert.equal(outcome.status, "opened")
  assert.equal(opened[0].ids.length, 20)
})

test("saving without a selection explains how to select and the dialog stays open", async () => {
  const { driver, deps, saved, toasts, runBind } = makeDeps()
  const done = runSessionPicker(deps)
  await driver.next()
  const showsBefore = driver.shows.length
  runBind("ctrl+s")
  await settle(5)
  assert.equal(driver.shows.length, showsBefore, "no re-show needed: the dialog never closed")
  assert.match(toasts[0].message, /Select sessions first/)
  assert.deepEqual(saved, [])
  driver.closeShow()
  await done
})

test("failed saves surface the server error and let the user retry", async () => {
  const { driver, deps, toasts, runBind } = makeDeps({
    saveWorkspace: async () => {
      throw new Error("Cannot save set \"x\": 1 session(s) no longer exist: ses_z.")
    },
  })
  const done = runSessionPicker(deps)
  await driver.next()
  runBind("down")
  runBind("enter")
  runBind("ctrl+s")
  const prompt = await driver.next()
  driver.answerPrompt("x")
  const failure = await driver.next()
  assert.equal(failure.kind, "alert")
  assert.match(failure.options.message, /ses_z/)
  driver.closeAlert()
  const retryPrompt = await driver.next()
  driver.answerPrompt(undefined) // cancel
  const reopened = await driver.next()
  assert.equal(reopened.kind, "show")
  assert.equal(toasts.length, 0)
  driver.closeShow()
  await done
})

test("structured RPC failures render their message, never [object Object]", async () => {
  const stale = {
    _tag: "RpcError",
    type: "rpc.method_not_found",
    message: "Method not found: session-tabs/workspaceSave",
    data: { request: { authorization: "Bearer secret-token" } },
  }
  const { driver, deps, runBind } = makeDeps({ saveWorkspace: async () => { throw stale } })
  const done = runSessionPicker(deps)
  await driver.next()
  runBind("down")
  runBind("enter")
  runBind("ctrl+s")
  const prompt = await driver.next()
  driver.answerPrompt("daily")
  const failure = await driver.next()
  assert.equal(failure.kind, "alert")
  assert.equal(failure.options.message, "Method not found: session-tabs/workspaceSave")
  assert.ok(!failure.options.message.includes("[object Object]"))
  assert.ok(!failure.options.message.includes("secret-token"), "the RpcError data payload is never dumped")
  driver.closeAlert()
  const retryPrompt = await driver.next()
  driver.answerPrompt(undefined)
  const reopened = await driver.next()
  assert.equal(reopened.kind, "show")
  driver.closeShow()
  await done
})

test("openTabs rejections that are plain objects still toast a readable message", async () => {
  const { driver, deps, toasts, runBind } = makeDeps({
    openTabs: async () => {
      throw { _tag: "RpcError", type: "rpc.internal", message: "location not found" }
    },
  })
  const done = runSessionPicker(deps)
  await driver.next()
  runBind("ctrl+o")
  const outcome = await done
  assert.deepEqual(outcome, {
    status: "error",
    message: "location not found",
    opened: [],
    alreadyOpen: [],
    focused: false,
  })
  assert.equal(toasts.at(-1).message, "Open: location not found")
  assert.equal(toasts.at(-1).variant, "error")
})

test("discovery failures that are plain objects render their message", async () => {
  const { driver, deps, toasts } = makeDeps({
    loadSessions: async () => {
      throw { _tag: "RpcError", type: "rpc.timeout", message: "server timed out" }
    },
  })
  const outcome = await runSessionPicker(deps)
  assert.deepEqual(outcome, { status: "error", message: "server timed out" })
  assert.equal(driver.shows.length, 0)
  assert.equal(toasts[0].message, "Could not load sessions from the server: server timed out")
})

test("the picker lists only top-level sessions from the discovery snapshot", async () => {
  // Regression (live hit): subagent sessions are filtered by discovery, not
  // by the picker — the controller renders exactly the snapshot it receives.
  const root = { id: "ses_root", title: "Feature brainstorm", location: { directory: "/code/app" }, time: { updated: NOW - 60_000 } }
  const child = { id: "ses_child", parentID: "ses_root", title: "Subagent research", location: { directory: "/code/app" }, time: { updated: NOW - 1000 } }
  const { driver, deps, controller } = makeDeps({
    loadSessions: async () => discoverSessions({ list: async () => ({ data: [child, root], cursor: { next: null } }) }),
  })
  const done = runSessionPicker(deps)
  await driver.next()
  driver.closeShow()
  await done
  assert.deepEqual(ids(controller()), ["ses_root"], "only the root conversation is offered")
})

test("escape returns false when no preview is open so the host dialog layer closes the picker", async () => {
  const { driver, deps, controller, runBind } = makeDeps()
  const done = runSessionPicker(deps)
  await driver.next()
  assert.equal(runBind("escape"), false, "false means not handled: dispatch continues to the host layer")
  assert.ok(driver.currentShow(), "the picker dialog itself is still up")
  driver.closeShow()
  assert.deepEqual(await done, { status: "cancelled" })
})

test("escape consumes the key while a preview is open, closing only the preview", async () => {
  const { driver, deps, controller, runBind } = makeDeps()
  const done = runSessionPicker(deps)
  await driver.next()
  runBind("ctrl+r")
  await settle(1)
  assert.equal(runBind("escape"), undefined, "handled: the host layer must not also run")
  assert.ok(driver.currentShow(), "the picker survives escape-with-preview")
  assert.equal(runBind("escape"), false, "next escape falls through to close the picker")
  driver.closeShow()
  await done
})
