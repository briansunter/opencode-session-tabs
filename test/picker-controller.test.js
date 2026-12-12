import test from "node:test"
import assert from "node:assert/strict"
import { createSessionPickerController } from "../src/tui/picker/controller.ts"
import { pickerCommands } from "../src/tui/picker/commands.ts"
import { NOW, settle } from "./helpers/fixtures.js"

const sessions = [
  { id: "ses_a", title: "Fix login bug", location: { directory: "/code/app" }, time: { updated: NOW - 60_000 } },
  { id: "ses_b", title: "Write docs", location: { directory: "/code/docs" }, time: { updated: NOW - 5 * 3_600_000 } },
  { id: "ses_c", location: { directory: "/code/app" }, time: { updated: NOW - 2 } },
]

// Rows are newest-first: ses_c (2s), ses_a (1m), ses_b (5h).
const previews = { ses_a: "You: why is login broken?\nAgent: token refresh expired" }

function makeController(overrides = {}) {
  const toasts = []
  const controller = createSessionPickerController({
    sessions: overrides.sessions ?? sessions,
    truncated: overrides.truncated ?? false,
    loadPreviewText: overrides.loadPreviewText ?? (async id => previews[id] ?? ""),
    openTabIDs: overrides.openTabIDs ?? (() => []),
    now: () => NOW,
    toast: options => toasts.push(options),
  })
  return { controller, toasts }
}

const ids = controller => controller.rows().map(row => row.id)
const marks = controller => Object.fromEntries(controller.rows().map(row => [row.id, row.selected]))
const active = controller => controller.rows().find(row => row.active)?.id

test("query, highlight, and selection persist across toggle, select-shown, and preview", async () => {
  const { controller } = makeController()
  controller.setQuery("login")
  assert.deepEqual(ids(controller), ["ses_a"])
  assert.equal(controller.query(), "login")
  assert.equal(active(controller), "ses_a")

  controller.selectShown() // ctrl+a respects the active query
  assert.deepEqual(marks(controller), { ses_a: true })
  controller.selectShown() // toggling again removes the shown rows
  assert.deepEqual(controller.selectedIds(), [])

  controller.toggle() // ctrl+t on the highlighted row
  assert.equal(controller.query(), "login", "toggle keeps the exact query")
  assert.equal(active(controller), "ses_a", "toggle keeps the highlight")
  assert.deepEqual(controller.selectedIds(), ["ses_a"])

  controller.togglePreview() // ctrl+r opens the inline preview
  await settle(1)
  assert.equal(controller.previewOpen(), true)
  assert.equal(controller.query(), "login", "preview keeps the exact query")
  assert.equal(active(controller), "ses_a", "preview keeps the highlight")
  assert.deepEqual(controller.selectedIds(), ["ses_a"], "preview keeps the selection")
  controller.closePreview()
  assert.equal(controller.query(), "login")
  assert.deepEqual(controller.selectedIds(), ["ses_a"])
  controller.dispose()
})

test("typed previews become searchable through a reactive cache bump", async () => {
  const { controller } = makeController()
  controller.setQuery("token refresh") // text that only exists inside ses_a's preview
  assert.deepEqual(ids(controller), [])
  controller.setQuery("")
  controller.moveLast() // highlight ses_b (oldest)
  controller.move(-1) // back to ses_a
  controller.togglePreview()
  await settle(1)
  controller.setQuery("token refresh")
  assert.deepEqual(ids(controller), ["ses_a"], "preview text lands in the search haystack once loaded")
  controller.dispose()
})

test("preview loading races: a superseded load never overwrites a newer target", async () => {
  let releaseA
  const gateA = new Promise(resolve => {
    releaseA = resolve
  })
  const { controller } = makeController({
    loadPreviewText: async id => {
      if (id === "ses_a") {
        await gateA
        return "You: stale target"
      }
      return "Agent: current target"
    },
  })
  controller.move(1) // highlight ses_a
  controller.togglePreview()
  controller.move(1) // highlight ses_b while ses_a is still loading
  controller.togglePreview()
  await settle(1)
  assert.equal(controller.previewBody(), "Agent: current target")
  releaseA() // the slow ses_a load resolves after the switch
  await settle(1)
  assert.equal(controller.previewBody(), "Agent: current target", "stale load is discarded")
  assert.match(controller.previewHeader() ?? "", /^Write docs/, "preview stays on ses_b")
  controller.dispose()
})

test("preview failures show an error state, not an empty session, and can be retried", async () => {
  let fail = true
  const { controller } = makeController({
    loadPreviewText: async id => {
      if (fail) throw { _tag: "RpcError", message: "message sync failed" }
      return previews[id] ?? ""
    },
  })
  controller.move(1) // ses_a
  controller.togglePreview()
  await settle(1)
  assert.equal(controller.previewLoading(), false)
  assert.equal(controller.previewError(), "message sync failed")
  assert.equal(controller.previewBody(), undefined, "no empty body that would read as 'No messages'")
  // ctrl+r twice: close, then reopen retries the (uncached) load.
  fail = false
  controller.togglePreview()
  assert.equal(controller.previewError(), undefined, "closing clears the error")
  controller.togglePreview()
  await settle(1)
  assert.equal(controller.previewError(), undefined)
  assert.match(controller.previewBody(), /token refresh expired/)
  controller.dispose()
})

test("an empty but successful preview stays distinct from a failure", async () => {
  const { controller } = makeController({ loadPreviewText: async () => "" })
  controller.togglePreview()
  await settle(1)
  assert.equal(controller.previewError(), undefined)
  assert.equal(controller.previewBody(), "", "the view renders the no-messages notice for an empty body")
  controller.dispose()
})

test("highlight falls back stably when the filter changes under it", () => {
  const { controller } = makeController()
  assert.equal(active(controller), "ses_c", "newest row highlighted by default")
  controller.move(1)
  assert.equal(active(controller), "ses_a")
  controller.setQuery("docs")
  assert.equal(active(controller), "ses_b", "missing highlight lands on the nearest row (index clamped)")
  controller.setQuery("login")
  assert.equal(active(controller), "ses_a")
  controller.setQuery("nope")
  assert.deepEqual(ids(controller), [])
  assert.equal(controller.highlightedId(), "ses_a", "highlight id survives an empty result list")
  controller.setQuery("")
  assert.equal(active(controller), "ses_a", "highlight returns to its row when the filter clears")
  controller.dispose()
})

test("selection keeps insertion order and survives query changes", () => {
  const { controller } = makeController()
  controller.setQuery("docs")
  controller.toggle()
  controller.setQuery("login")
  controller.toggle()
  controller.setQuery("")
  assert.deepEqual(controller.selectedIds(), ["ses_b", "ses_a"], "order follows selection, not listing")
  controller.toggleAt("ses_b")
  assert.deepEqual(controller.selectedIds(), ["ses_a"])
  controller.dispose()
})

test("save with no selection toasts and never issues a request; open reports the highlighted fallback", async () => {
  const { controller, toasts } = makeController()
  controller.saveSet()
  assert.match(toasts[0].message, /Select sessions first/)
  const nextRequest = controller.takeRequest()
  const raced = await Promise.race([nextRequest.then(() => "requested"), settle(5).then(() => "none")])
  assert.equal(raced, "none", "no dialog round-trip for an empty selection")

  controller.open(true)
  assert.deepEqual(await nextRequest, { type: "open", focus: true, fallback: "ses_c" })
  controller.dispose()
})

test("takeRequest/request handshakes resolve live waiters and queue requests made before the wait", async () => {
  const { controller } = makeController()

  // A request issued while nobody is waiting is queued for the next take.
  controller.open(false)
  assert.deepEqual(await controller.takeRequest(), { type: "open", focus: false, fallback: "ses_c" })

  // A take created first is resolved by the next request.
  const pending = controller.takeRequest()
  controller.toggle() // select ses_c
  controller.saveSet()
  assert.deepEqual(await pending, { type: "save" })

  // resetRequests drops both a queued request and any dangling waiter, so a
  // re-shown dialog starts clean instead of resolving with a stale outcome.
  controller.open(false)
  controller.resetRequests()
  const raced = await Promise.race([controller.takeRequest().then(() => "resolved"), settle(5).then(() => "none")])
  assert.equal(raced, "none", "the dropped request never surfaces")
  controller.dispose()
})

test("dispose is idempotent and the controller stays readable after disposal", () => {
  const { controller } = makeController()
  controller.setQuery("login")
  controller.dispose()
  controller.dispose() // must not throw
  assert.equal(controller.query(), "login")
  assert.deepEqual(ids(controller), ["ses_a"])
  controller.move(1) // signal writes after dispose are harmless
  controller.togglePreview()
  controller.closePreview()
  assert.equal(controller.previewOpen(), false)
})

test("rows describe directory, recency, open tabs, and previewed text", async () => {
  const { controller } = makeController({ openTabIDs: () => ["ses_b"] })
  controller.move(1) // highlight ses_a and preview it
  controller.togglePreview()
  await settle(1)
  const byId = Object.fromEntries(controller.rows().map(row => [row.id, row]))
  assert.match(byId.ses_a.description, /\/code\/app · 1m ago/)
  assert.match(byId.ses_a.description, /You: why is login broken\?/)
  assert.match(byId.ses_b.description, /tab open/)
  assert.equal(byId.ses_c.title, "Untitled session")
  assert.match(byId.ses_c.description, /\/code\/app · just now/)
  controller.dispose()
})

test("a truncated discovery notes the cap in the title line", () => {
  const { controller } = makeController({ truncated: true })
  assert.equal(controller.titleLine(), "Open sessions as tabs — 0 selected · newest 3 shown")
  controller.dispose()
})

// ---------------------------------------------------------------------------
// Keyboard scope: command table shape (the view binds these into the host's
// modal keymap mode; picker-ui.test.tsx asserts the layer registration).
// ---------------------------------------------------------------------------

test("command table maps stable ids to the documented binds", () => {
  const { controller } = makeController()
  const binds = Object.fromEntries(pickerCommands(controller).map(command => [command.bind, command.id]))
  assert.equal(binds["enter"], "local.session-tabs.picker.toggle")
  assert.equal(binds["ctrl+t"], "local.session-tabs.picker.toggle_key")
  assert.equal(binds["ctrl+o"], "local.session-tabs.picker.open")
  assert.equal(binds["ctrl+f"], "local.session-tabs.picker.focus_open")
  assert.equal(binds["ctrl+r"], "local.session-tabs.picker.preview")
  assert.equal(binds["ctrl+a"], "local.session-tabs.picker.select_shown")
  assert.equal(binds["ctrl+s"], "local.session-tabs.picker.save_set")
  assert.equal(binds.escape, "local.session-tabs.picker.back")
  assert.equal(binds.up, "local.session-tabs.picker.prev")
  assert.equal(binds.down, "local.session-tabs.picker.next")
  controller.dispose()
})

test("ctrl+r closes an open preview even when the query filters out every row", async () => {
  const { controller } = makeController()
  controller.setQuery("login")
  controller.togglePreview()
  await settle(1)
  assert.equal(controller.previewOpen(), true)
  controller.setQuery("no such session")
  assert.equal(controller.rows().length, 0)
  controller.togglePreview()
  assert.equal(controller.previewOpen(), false)
  controller.togglePreview() // nothing highlighted: stays closed, no throw
  assert.equal(controller.previewOpen(), false)
  controller.dispose()
})
