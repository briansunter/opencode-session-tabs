import { Plugin } from "@opencode/plugin/tui"
import { SessionTabs } from "./rpc.ts"
import { createTuiCommands } from "./tui/commands.ts"
import { discoverSessions } from "./tui/discovery.ts"
import { createTickedDialog } from "./tui/dialog.ts"
import { createExclusiveRunner } from "./tui/exclusive.ts"
import type { Toast } from "./tui/flows.ts"
import { openTabsInTui } from "./tui/host.ts"
import { runSessionPicker } from "./tui/picker/index.ts"
import { createPreviewSource } from "./tui/preview.ts"
import { subscribeTui } from "./tui/subscribe.ts"
import type { TabsRpc } from "./tui/subscribe.ts"
import { runWorkspaceManager } from "./tui/workspaces.ts"
import type { WorkspaceRecord } from "./shared/workspaces.ts"

export default Plugin.define({
  id: "local.session-tabs.tui",
  setup(context) {
    const stopTabs = subscribeTui(context, context.client.rpc(SessionTabs) as unknown as TabsRpc)
    const dialog = createTickedDialog(context.ui.dialog)
    const toast: Toast = options => context.ui.toast.show(options)

    const workspaceRpc = context.client.rpc(SessionTabs)
    const rpcLocation = () => context.location ?? context.data.location.default()
    // Every server call made inside an interactive flow is bounded: the flows
    // run under a one-at-a-time guard, and a hung request would otherwise
    // leave both commands ignored until the TUI restarts.
    const REQUEST_TIMEOUT_MS = 15000
    const bounded = () => ({ location: rpcLocation(), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    const listWorkspaces = async (): Promise<{ workspaces: WorkspaceRecord[] }> =>
      workspaceRpc.workspaceList({}, bounded()) as Promise<{ workspaces: WorkspaceRecord[] }>
    const saveWorkspace = async (name: string, sessionIDs: readonly string[]): Promise<WorkspaceRecord> =>
      workspaceRpc.workspaceSave({ name, sessionIDs: [...sessionIDs] }, bounded()) as Promise<WorkspaceRecord>
    const removeWorkspace = async (name: string): Promise<{ removed: boolean }> =>
      workspaceRpc.workspaceRemove({ name }, bounded()) as Promise<{ removed: boolean }>

    const openTabs = async (sessionIDs: readonly string[], { focus = false } = {}) => {
      if (!context.ui.tabs.enabled()) {
        throw new Error("Session tabs are disabled. Enable them in OpenCode settings first.")
      }
      return openTabsInTui(context, { sessionIDs: [...sessionIDs], focus: focus === true })
    }

    // Session previews: the data cache is keyed by sessionID and works for
    // sessions from any location; a direct client message fetch backs it up
    // for sessions this TUI has never loaded.
    const loadPreviewText = createPreviewSource({
      sync: (sessionID: string) => context.data.session.message.sync(sessionID),
      cached: (sessionID: string) => context.data.session.message.list(sessionID),
      listMessages: (sessionID: string) =>
        context.client.message.list({ sessionID }, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
    })

    const tabsEnabled = () => context.ui.tabs.enabled()
    const openTabIDs = () => context.ui.tabs.list().map(tab => tab.sessionID)
    const formatPath = (value: string) => context.ui.format.path(value)
    const runExclusively = createExclusiveRunner(toast)

    // Global session discovery for the picker. context.data.session.list()
    // only returns sessions this TUI already cached, so a fresh home
    // directory would list nothing; client.session.list with no
    // directory/project filter lists every session on the connected server,
    // across all locations, via cursor pagination. Bounded by a timeout so a
    // hung server cannot wedge the command (and its busy guard) forever.
    const listSessions = (
      input: { limit?: number; order?: "asc" | "desc"; cursor?: string },
      requestOptions?: { signal?: AbortSignal },
    ) => context.client.session.list(input, requestOptions)

    const picker = () =>
      runSessionPicker({
        dialog,
        layer: context.keymap.layer,
        shortcut: context.keymap.shortcuts,
        themeMode: context.themeMode,
        loadSessions: async () => discoverSessions({ list: listSessions, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
        openTabs,
        loadPreviewText,
        saveWorkspace,
        listWorkspaceNames: async () => (await listWorkspaces()).workspaces.map(set => set.name),
        toast,
        openTabIDs,
        formatPath,
        now: () => Date.now(),
        tabsEnabled,
      })

    const workspaces = () =>
      runWorkspaceManager({
        dialog,
        toast,
        listWorkspaces,
        saveWorkspace,
        removeWorkspace,
        getSession: async (sessionID: string) => {
          await context.client.session.get({ sessionID }, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
        },
        sessionTitle: (sessionID: string) => context.data.session.get(sessionID)?.title,
        openTabs,
        openTabIDs,
        now: () => Date.now(),
        tabsEnabled,
      })

    context.keymap.layer(() => ({
      mode: "global",
      commands: createTuiCommands({ options: context.options, runExclusively, picker, workspaces }),
    }))

    return () => stopTabs()
  },
})
