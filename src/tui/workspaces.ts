import type { Dialog } from "@opencode/plugin/tui/context"
import { errorMessage } from "../shared/errors.ts"
import { formatRelativeTime } from "../shared/format.ts"
import { MAX_TAB_SESSIONS, sessionLimitMessage } from "../shared/sessions.ts"
import { resolveExistingSessions, validateWorkspaceName } from "../shared/workspaces.ts"
import type { WorkspaceRecord } from "../shared/workspaces.ts"
import { runOpenTabs } from "./flows.ts"
import type { OpenTabs, RunOpenTabsResult, Toast } from "./flows.ts"

// ---------------------------------------------------------------------------
// Saved-set flows: the shared save-name prompt and the workspace manager.
// The interactive picker lives in tui/picker/; the manager here stays on the
// promise-based dialog.select API.
// ---------------------------------------------------------------------------

type PromptDialog = Pick<Dialog, "prompt" | "alert" | "confirm">

export type PromptSaveResult =
  | { readonly status: "saved"; readonly name: string }
  | { readonly status: "cancelled" }

/**
 * Shared name prompt for saving a set: validates, confirms overwrites, and
 * retries on invalid names.
 */
export async function promptAndSaveWorkspace({
  dialog,
  toast,
  listWorkspaceNames,
  save,
  sessionIDs,
  suggestedName,
}: {
  readonly dialog: PromptDialog
  readonly toast?: Toast
  readonly listWorkspaceNames: () => Promise<readonly string[] | undefined>
  readonly save: (name: string, sessionIDs: readonly string[]) => Promise<WorkspaceRecord>
  readonly sessionIDs: readonly string[]
  readonly suggestedName?: string
}): Promise<PromptSaveResult> {
  let taken: readonly string[] = []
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
    let clean: string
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

export type WorkspaceManagerDeps = {
  readonly dialog: Pick<Dialog, "select" | "prompt" | "alert" | "confirm" | "clear">
  readonly toast: Toast
  readonly listWorkspaces: () => Promise<{ readonly workspaces: readonly WorkspaceRecord[] }>
  readonly saveWorkspace: (name: string, sessionIDs: readonly string[]) => Promise<WorkspaceRecord>
  readonly removeWorkspace: (name: string) => Promise<{ readonly removed: boolean }>
  readonly getSession: (sessionID: string) => Promise<unknown>
  readonly sessionTitle?: (sessionID: string) => string | undefined
  readonly openTabs: OpenTabs
  readonly openTabIDs?: () => readonly string[]
  readonly now?: () => number
  readonly tabsEnabled?: () => boolean
}

export type WorkspaceFlowResult =
  | RunOpenTabsResult
  | PromptSaveResult
  | { readonly status: "cancelled" }
  | { readonly status: "error"; readonly message: string }

// Internal: the user dismissed a stale-set prompt; show the list again.
type BackToList = { readonly status: "back" }

// ---------------------------------------------------------------------------
// Workspace manager: open, prune, delete, and save sets of sessions. Enter
// opens the highlighted set in background tabs; ctrl+f focuses the last tab.
// ---------------------------------------------------------------------------
export async function runWorkspaceManager({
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
}: WorkspaceManagerDeps): Promise<WorkspaceFlowResult> {
  if (typeof tabsEnabled === "function" && !tabsEnabled()) {
    toast({ message: "Session tabs are disabled. Enable them in OpenCode settings first.", variant: "error" })
    return { status: "cancelled" }
  }
  let highlighted: string | undefined

  const loadSets = async (): Promise<WorkspaceRecord[]> => {
    const { workspaces } = await listWorkspaces()
    return [...(Array.isArray(workspaces) ? workspaces : [])].sort((left, right) => right.updatedAt - left.updatedAt)
  }

  const describeSet = (set: WorkspaceRecord): string => {
    const titles = set.sessionIDs.map(id => sessionTitle(id)?.trim() || id)
    const preview = titles.slice(0, 3).join(", ") + (titles.length > 3 ? `, +${titles.length - 3} more` : "")
    return `${set.sessionIDs.length} session(s) · updated ${formatRelativeTime(now(), set.updatedAt)} · ${preview}`
  }

  // A lookup failure that is not a definite "session not found" aborts the
  // action: nothing is opened, skipped, or pruned on a guess.
  const checkSet = async (set: WorkspaceRecord) => {
    try {
      return await resolveExistingSessions({ get: getSession, sessionIDs: set.sessionIDs })
    } catch (error) {
      const reason = errorMessage(error).replace(/[.!?]+$/, "")
      const message = `Could not check the sessions in set "${set.name}": ${reason}. Nothing was changed.`
      toast({ message, variant: "error" })
      return { error: message }
    }
  }

  const openSetWith = async (set: WorkspaceRecord, focus: boolean): Promise<WorkspaceFlowResult | BackToList> => {
    const checked = await checkSet(set)
    if ("error" in checked) return { status: "error", message: checked.error }
    const { existing, stale } = checked
    if (!stale.length) return runOpenTabs(openTabs, toast, `Set "${set.name}"`, existing, { focus })
    if (!existing.length) {
      await dialog.alert({
        title: `Set "${set.name}" is stale`,
        message: `Every saved session no longer exists:\n${stale.join(", ")}\n\nPrune (ctrl+r) or delete (ctrl+d) the set instead.`,
      })
      // Back to the list, where the suggested ctrl+r / ctrl+d actually work.
      return { status: "back" }
    }
    const proceed = await dialog.confirm({
      title: "Stale sessions in set",
      message: `${stale.length} saved session(s) no longer exist and will be skipped:\n${stale.join(", ")}\n\nOpen the remaining ${existing.length}?`,
      label: { confirm: `Open ${existing.length}`, cancel: "Back" },
    })
    if (!proceed) return { status: "back" } // "Back" means the list, not closing the manager
    return runOpenTabs(openTabs, toast, `Set "${set.name}"`, existing, { focus, staleCount: stale.length })
  }

  const pruneSet = async (set: WorkspaceRecord): Promise<void> => {
    const checked = await checkSet(set)
    if ("error" in checked) return
    const { existing, stale } = checked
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

  const deleteSet = async (set: WorkspaceRecord): Promise<void> => {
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

  const saveTabs = async (): Promise<PromptSaveResult> => {
    const ids = [...new Set(openTabIDs())]
    if (!ids.length) {
      toast({ message: "No open tabs to save.", variant: "warning" })
      return { status: "cancelled" }
    }
    if (ids.length > MAX_TAB_SESSIONS) {
      toast({
        message: sessionLimitMessage(
          ids.length,
          "Split your open tabs into two sets: in the session picker (ctrl+p), select up to 20 and save with ctrl+s, then save the rest the same way.",
        ),
        variant: "warning",
      })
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
    let sets: WorkspaceRecord[]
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
    let signal: "pending" | "open" | "open-focus" | "prune" | "delete" | "save" = "pending"
    let target: string | undefined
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
    // Opening returns to the list when the user backs out of a stale prompt.
    const openOrBack = async (set: WorkspaceRecord, focus: boolean) => {
      const result = await openSetWith(set, focus)
      return result.status === "back" ? undefined : result
    }
    if (value !== undefined) {
      highlighted = value
      const set = sets.find(item => item.name === value)
      if (!set) return { status: "cancelled" }
      const result = await openOrBack(set, false)
      if (result) return result
      continue
    }
    if (signal === "pending") return { status: "cancelled" }
    if (signal === "save") {
      await saveTabs()
      continue
    }
    const set = sets.find(item => item.name === target)
    if (!set) continue
    if (signal === "open" || signal === "open-focus") {
      const result = await openOrBack(set, signal === "open-focus")
      if (result) return result
      continue
    }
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
