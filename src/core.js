import { errorMessage } from "./shared/errors.ts"
import { formatRelativeTime, recentSessionText } from "./shared/format.ts"
import { isChildSession, validateSessionIDs } from "./shared/sessions.ts"
import { resolveExistingSessions, validateWorkspaceName } from "./shared/workspaces.ts"

// Only the most recently started load may cache and report; slower, older
// loads resolve to null so a fast-moving cursor never shows stale previews.
export function createPreviewLoader({ load }) {
  let generation = 0
  const cache = new Map()
  return {
    peek(sessionID) {
      return cache.get(sessionID)
    },
    async load(sessionID) {
      const cached = cache.get(sessionID)
      if (cached !== undefined) return cached
      const token = ++generation
      let text = ""
      try {
        text = await load(sessionID)
      } catch {
        text = ""
      }
      if (token !== generation) return null
      const value = typeof text === "string" ? text.trim() : ""
      if (value) cache.set(sessionID, value)
      return value
    },
  }
}

/**
 * Builds the preview-text loader: the TUI data cache is keyed by sessionID and
 * serves sessions from any location (message.sync/message.list take no
 * location), so it is tried first; a direct client message fetch backs it up
 * when that path fails or holds nothing — e.g. a cross-location session this
 * TUI never loaded. Both return the same SessionMessageInfo wire shape.
 *
 * @param {{
 *   sync: (sessionID: string) => Promise<void>,
 *   cached: (sessionID: string) => Array<Record<string, unknown>>,
 *   listMessages: (sessionID: string) => Promise<{ data?: Array<Record<string, unknown>> }>,
 * }} sources
 * @returns {(sessionID: string) => Promise<string>}
 */
export function createPreviewSource({ sync, cached, listMessages }) {
  return async sessionID => {
    let messages
    try {
      await sync(sessionID)
      messages = cached(sessionID)
    } catch {
      messages = undefined
    }
    if (!Array.isArray(messages) || messages.length === 0) {
      const page = await listMessages(sessionID)
      messages = Array.isArray(page?.data) ? page.data : []
    }
    return recentSessionText(messages)
  }
}

export function createSelection(iterable = []) {
  const selected = new Set(iterable)
  return {
    has: id => selected.has(id),
    toggle(id) {
      if (selected.has(id)) selected.delete(id)
      else selected.add(id)
    },
    addMany(ids) {
      for (const id of ids) selected.add(id)
    },
    removeMany(ids) {
      for (const id of ids) selected.delete(id)
    },
    clear() {
      selected.clear()
    },
    count: () => selected.size,
    ids: () => [...selected],
  }
}

// Shared name prompt for saving a set: validates, confirms overwrites, and
// retries on invalid names. Returns { status: "saved", name } or { status: "cancelled" }.
export async function promptAndSaveWorkspace({ dialog, toast, listWorkspaceNames, save, sessionIDs, suggestedName }) {
  let taken = []
  try {
    taken = (await listWorkspaceNames()) ?? []
  } catch {
    // Listing is best-effort; saving still validates on the server.
  }
  while (true) {
    const name = await dialog.prompt({
      title: "Save session set",
      description: `${sessionIDs.length} session(s) will be saved${taken.length ? `. Existing sets: ${taken.join(", ")}` : ""}.`,
      placeholder: "set name",
      value: suggestedName,
    })
    if (name === undefined) return { status: "cancelled" }
    let clean
    try {
      clean = validateWorkspaceName(name)
    } catch (error) {
      await dialog.alert({ title: "Invalid set name", message: errorMessage(error) })
      continue
    }
    if (taken.includes(clean)) {
      const overwrite = await dialog.confirm({
        title: "Overwrite set",
        message: `A saved set named "${clean}" already exists. Overwrite it?`,
        label: { confirm: "Overwrite", cancel: "Rename" },
      })
      if (overwrite === false) continue
      if (overwrite === undefined) return { status: "cancelled" }
    }
    try {
      const record = await save(clean, sessionIDs)
      toast?.({ message: `Saved session set "${clean}" (${record.sessionIDs.length} session(s)).`, variant: "success" })
      return { status: "saved", name: clean }
    } catch (error) {
      await dialog.alert({ title: "Could not save set", message: errorMessage(error) })
    }
  }
}

function toastForOpen(toast, label, result, focus, staleCount) {
  const opened = result.opened?.length ?? 0
  const already = result.alreadyOpen?.length ?? 0
  if (result.error) {
    toast({
      message: `${label}: opened ${opened} tab(s), but OpenCode reported: ${result.error}`,
      variant: "warning",
    })
    return
  }
  const parts = [`opened ${opened}`]
  if (already) parts.push(`${already} already open`)
  if (staleCount) parts.push(`${staleCount} stale skipped`)
  toast({
    message: `${label}: ${parts.join(", ")}${focus ? ", focused the last tab" : ""}.`,
    variant: "success",
  })
}

export async function runOpenTabs(openTabs, toast, label, sessionIDs, { focus = false, staleCount = 0 } = {}) {
  try {
    const result = await openTabs(sessionIDs, { focus })
    toastForOpen(toast, label, result, focus, staleCount)
    return { status: result.error ? "error" : "opened", ...result, focused: focus && !result.error }
  } catch (error) {
    const message = errorMessage(error)
    toast({ message: `${label}: ${message}`, variant: "error" })
    return { status: "error", message, opened: [], alreadyOpen: [], focused: false }
  }
}

// ---------------------------------------------------------------------------
// Batch-open modal. The interactive picker lives in picker.tsx: it renders a
// custom-JSX dialog through the documented ui.dialog.show API with reactive
// Solid state, so the search input, query, highlight, selection, and inline
// preview survive toggles, previews, nested save-set dialogs, and re-shows.
// The workspace manager below stays on the promise-based dialog.select API.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Workspace manager: open, prune, delete, and save sets of sessions. Enter
// opens the highlighted set in background tabs; ctrl+f focuses the last tab.
// ---------------------------------------------------------------------------
export async function runWorkspaceManager(deps) {
  const {
    dialog,
    toast,
    listWorkspaces,
    saveWorkspace,
    removeWorkspace,
    getSession,
    sessionTitle = () => undefined,
    openTabs,
    openTabIDs = () => [],
    now = () => Date.now(),
    tabsEnabled,
  } = deps
  if (typeof tabsEnabled === "function" && !tabsEnabled()) {
    toast({ message: "Session tabs are disabled. Enable them in OpenCode settings first.", variant: "error" })
    return { status: "cancelled" }
  }
  let highlighted

  const loadSets = async () => {
    const { workspaces } = await listWorkspaces()
    return [...(Array.isArray(workspaces) ? workspaces : [])].sort((left, right) => right.updatedAt - left.updatedAt)
  }

  const describeSet = set => {
    const titles = set.sessionIDs.map(id => sessionTitle(id)?.trim() || id)
    const preview = titles.slice(0, 3).join(", ") + (titles.length > 3 ? `, +${titles.length - 3} more` : "")
    return `${set.sessionIDs.length} session(s) · updated ${formatRelativeTime(now(), set.updatedAt)} · ${preview}`
  }

  const openSetWith = async (set, focus) => {
    const { existing, stale } = await resolveExistingSessions({ get: getSession, sessionIDs: set.sessionIDs })
    if (!stale.length) return runOpenTabs(openTabs, toast, `Set "${set.name}"`, existing, { focus })
    if (!existing.length) {
      await dialog.alert({
        title: `Set "${set.name}" is stale`,
        message: `Every saved session no longer exists:\n${stale.join(", ")}\n\nPrune (ctrl+r) or delete (ctrl+d) the set instead.`,
      })
      return { status: "cancelled" }
    }
    const proceed = await dialog.confirm({
      title: "Stale sessions in set",
      message: `${stale.length} saved session(s) no longer exist and will be skipped:\n${stale.join(", ")}\n\nOpen the remaining ${existing.length}?`,
      label: { confirm: `Open ${existing.length}`, cancel: "Back" },
    })
    if (!proceed) return { status: "cancelled" }
    return runOpenTabs(openTabs, toast, `Set "${set.name}"`, existing, { focus, staleCount: stale.length })
  }

  const pruneSet = async set => {
    const { existing, stale } = await resolveExistingSessions({ get: getSession, sessionIDs: set.sessionIDs })
    if (!stale.length) {
      toast({ message: `Set "${set.name}" has no stale sessions.`, variant: "info" })
      return
    }
    if (!existing.length) {
      const remove = await dialog.confirm({
        title: "Empty set",
        message: `Every session in "${set.name}" is gone. Delete the set?`,
        label: { confirm: "Delete", cancel: "Back" },
      })
      if (!remove) return
      try {
        await removeWorkspace(set.name)
        toast({ message: `Deleted empty set "${set.name}".`, variant: "success" })
      } catch (error) {
        toast({ message: errorMessage(error), variant: "error" })
      }
      return
    }
    const confirm = await dialog.confirm({
      title: "Remove stale sessions",
      message: `Remove ${stale.length} missing session(s) from "${set.name}", keeping ${existing.length}?`,
      label: { confirm: "Remove", cancel: "Back" },
    })
    if (!confirm) return
    try {
      await saveWorkspace(set.name, existing)
      toast({ message: `Updated set "${set.name}": ${existing.length} session(s) remain.`, variant: "success" })
    } catch (error) {
      toast({ message: errorMessage(error), variant: "error" })
    }
  }

  const deleteSet = async set => {
    const confirm = await dialog.confirm({
      title: "Delete set",
      message: `Delete saved set "${set.name}" (${set.sessionIDs.length} session(s))? Sessions and open tabs are not affected.`,
      label: { confirm: "Delete", cancel: "Back" },
    })
    if (!confirm) return
    try {
      const { removed } = await removeWorkspace(set.name)
      toast({
        message: removed ? `Deleted set "${set.name}".` : `Set "${set.name}" was already gone.`,
        variant: removed ? "success" : "info",
      })
    } catch (error) {
      toast({ message: errorMessage(error), variant: "error" })
    }
  }

  const saveTabs = async () => {
    const ids = [...new Set(openTabIDs())]
    if (!ids.length) {
      toast({ message: "No open tabs to save.", variant: "warning" })
      return { status: "cancelled" }
    }
    return promptAndSaveWorkspace({
      dialog,
      toast,
      listWorkspaceNames: async () => (await loadSets()).map(set => set.name),
      save: saveWorkspace,
      sessionIDs: ids,
    })
  }

  while (true) {
    let sets
    try {
      sets = await loadSets()
    } catch (error) {
      const message = errorMessage(error)
      toast({ message: `Could not load saved sets: ${message}`, variant: "error" })
      return { status: "error", message }
    }
    if (!sets.length) {
      await dialog.alert({
        title: "Session workspaces",
        message: "No saved session sets yet.\n\nSave one from the session picker with ctrl+s, or save your open tabs as a set now.",
      })
      return saveTabs()
    }
    let signal = "pending"
    let target
    const value = await dialog.select({
      title: "Session workspaces",
      placeholder: "Search saved sets…",
      current: highlighted,
      options: sets.map(set => ({ title: set.name, value: set.name, description: describeSet(set) })),
      actions: [
        {
          bind: "ctrl+o",
          title: "Open",
          onTrigger: name => {
            highlighted = name
            target = name
            signal = "open"
            dialog.clear()
          },
        },
        {
          bind: "ctrl+f",
          title: "Open & focus",
          onTrigger: name => {
            highlighted = name
            target = name
            signal = "open-focus"
            dialog.clear()
          },
        },
        {
          bind: "ctrl+r",
          title: "Prune stale",
          onTrigger: name => {
            highlighted = name
            target = name
            signal = "prune"
            dialog.clear()
          },
        },
        {
          bind: "ctrl+d",
          title: "Delete",
          onTrigger: name => {
            highlighted = name
            target = name
            signal = "delete"
            dialog.clear()
          },
        },
        {
          bind: "ctrl+s",
          title: "Save open tabs",
          selection: "none",
          onTrigger: () => {
            signal = "save"
            dialog.clear()
          },
        },
      ],
    })
    if (value !== undefined) {
      highlighted = value
      const set = sets.find(item => item.name === value)
      return set ? openSetWith(set, false) : { status: "cancelled" }
    }
    if (signal === "pending") return { status: "cancelled" }
    if (signal === "save") {
      await saveTabs()
      continue
    }
    const set = sets.find(item => item.name === target)
    if (!set) continue
    if (signal === "open") return openSetWith(set, false)
    if (signal === "open-focus") return openSetWith(set, true)
    if (signal === "prune") {
      await pruneSet(set)
      continue
    }
    if (signal === "delete") {
      await deleteSet(set)
      continue
    }
  }
}
