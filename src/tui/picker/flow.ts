import type { DialogAlertOptions, DialogConfirmOptions, DialogPromptOptions, KeymapLayer } from "@opencode/plugin/tui/context"
import type { JSX } from "@opentui/solid"
import { errorMessage } from "../../shared/errors.ts"
import { MAX_TAB_SESSIONS } from "../../shared/sessions.ts"
import type { WorkspaceRecord } from "../../shared/workspaces.ts"
import { runOpenTabs } from "../flows.ts"
import type { OpenTabs } from "../flows.ts"
import { promptAndSaveWorkspace } from "../workspaces.ts"
import { createSessionPickerController } from "./controller.ts"
import type { PickerController } from "./controller.ts"
import { SessionPickerDialog } from "./view.tsx"

// ---------------------------------------------------------------------------
// Flow: shows the dialog, serves controller requests (open / save), re-shows
// after nested dialogs with every piece of picker state intact, and resolves
// with the same result shape the promise-based picker produced.
// ---------------------------------------------------------------------------

export type PickerDialogSurface = {
  show(render: () => JSX.Element, onClose?: () => void): unknown
  set?(options: { size?: "medium" | "large" | "xlarge"; centered?: boolean }): unknown
  clear(): unknown
  prompt(options: DialogPromptOptions): Promise<string | undefined>
  confirm(options: DialogConfirmOptions): Promise<boolean | undefined>
  alert(options: DialogAlertOptions): Promise<void>
}

export type SessionPickerDeps = {
  readonly dialog: PickerDialogSurface
  readonly layer: (factory: () => KeymapLayer) => void
  readonly shortcut?: (id: string) => readonly string[] | undefined
  readonly themeMode?: string
  readonly loadSessions: () => Promise<unknown>
  readonly openTabs: OpenTabs
  readonly loadPreviewText: (sessionID: string) => Promise<string>
  readonly saveWorkspace: (name: string, sessionIDs: readonly string[]) => Promise<WorkspaceRecord>
  readonly listWorkspaceNames: () => Promise<string[]>
  readonly toast: (options: { message: string; variant?: "info" | "success" | "warning" | "error" }) => void
  readonly openTabIDs?: () => readonly string[]
  readonly formatPath?: (value: string) => string
  readonly now?: () => number
  readonly tabsEnabled?: () => boolean
  /** Receives the picker controller once per invocation (used by tests). */
  readonly onController?: (controller: PickerController) => void
}

export async function runSessionPicker(deps: SessionPickerDeps) {
  const { dialog, layer } = deps
  const toast = deps.toast
  if (typeof deps.tabsEnabled === "function" && !deps.tabsEnabled()) {
    toast({ message: "Session tabs are disabled. Enable them in OpenCode settings first.", variant: "error" })
    return { status: "cancelled" }
  }
  if (typeof deps.loadSessions !== "function") {
    throw new Error("A loadSessions function is required for session discovery.")
  }
  let discovered
  try {
    discovered = await deps.loadSessions()
  } catch (error) {
    const message = errorMessage(error)
    toast({ message: `Could not load sessions from the server: ${message}`, variant: "error" })
    return { status: "error", message }
  }
  const sessions = Array.isArray(discovered)
    ? discovered
    : Array.isArray((discovered as { sessions?: unknown })?.sessions)
      ? ((discovered as { sessions: Record<string, unknown>[] }).sessions)
      : []
  const truncated = (discovered as { truncated?: boolean } | undefined)?.truncated === true
  if (!sessions.length) {
    await dialog.alert({ title: "Open sessions as tabs", message: "No sessions were found on the connected server." })
    return { status: "cancelled" }
  }
  const controller = createSessionPickerController({
    sessions,
    truncated,
    loadPreviewText: deps.loadPreviewText,
    openTabIDs: deps.openTabIDs,
    formatPath: deps.formatPath,
    now: deps.now,
    toast,
  })
  deps.onController?.(controller)
  try {
    const render = () =>
      SessionPickerDialog({
        controller,
        layer,
        shortcut: deps.shortcut,
        themeMode: deps.themeMode,
      })
    while (true) {
      // One dialog session per iteration. onClose resolves it; footer actions
      // resolve it through controller requests. Anything that replaces the
      // dialog (nested prompts, other plugins) ends the session and — unless
      // the flow itself is continuing — cancels the picker.
      let settleClosed: ((value: { readonly type: "closed" }) => void) | undefined
      let settled = false
      const closed = new Promise<{ readonly type: "closed" }>(resolve => {
        settleClosed = value => {
          if (settled) return
          settled = true
          resolve(value)
        }
      })
      controller.resetRequests()
      // Await the show: the host's dialog surface may yield a macrotask
      // before pushing the dialog, and its replace would reset any size set
      // in the meantime.
      await dialog.show(render, () => settleClosed?.({ type: "closed" }))
      dialog.set?.({ size: "large" })
      while (true) {
        const outcome = await Promise.race([closed, controller.takeRequest()])
        if (outcome.type === "closed") return { status: "cancelled" }
        if (outcome.type === "open") {
          const targets = controller.selectedIds()
          if (!targets.length && !outcome.fallback) continue // nothing to open; dialog stays up
          if (targets.length > MAX_TAB_SESSIONS) {
            toast({ message: `Open at most ${MAX_TAB_SESSIONS} sessions at a time (${targets.length} selected).`, variant: "warning" })
            continue // dialog stays up
          }
          dialog.clear()
          if (!targets.length && outcome.fallback) {
            return runOpenTabs(deps.openTabs, toast, "Open", [outcome.fallback], { focus: outcome.focus })
          }
          return runOpenTabs(deps.openTabs, toast, "Open", targets, { focus: outcome.focus })
        }
        const ids = controller.selectedIds()
        if (!ids.length) {
          toast({ message: "Select sessions first: Enter or ctrl+t toggles selection.", variant: "warning" })
          continue
        }
        if (ids.length > MAX_TAB_SESSIONS) {
          toast({ message: `Save at most ${MAX_TAB_SESSIONS} sessions at a time (${ids.length} selected).`, variant: "warning" })
          continue // dialog stays up
        }
        // prompt/confirm/alert replace the picker dialog (its onClose settles
        // the already-resolved race); afterwards the outer loop re-shows it
        // with query, highlight, selection, and preview intact.
        await promptAndSaveWorkspace({
          dialog: dialog as Parameters<typeof promptAndSaveWorkspace>[0]["dialog"],
          toast,
          listWorkspaceNames: deps.listWorkspaceNames,
          save: deps.saveWorkspace,
          sessionIDs: ids,
          suggestedName: undefined,
        })
        break
      }
    }
  } finally {
    controller.dispose()
  }
}
