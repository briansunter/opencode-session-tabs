import type { KeymapCommand } from "@opencode/plugin/tui/context"

// ---------------------------------------------------------------------------
// TUI command definitions for the keymap layer. Bindings come from plugin
// options (string to bind, false to disable) with documented defaults.
// ---------------------------------------------------------------------------

export function bindFromOption(value: unknown, fallback: string): string | false {
  if (value === false) return false
  if (typeof value === "string" && value.trim()) return value.trim()
  return fallback
}

export type TuiFlows = {
  readonly picker: () => Promise<unknown>
  readonly workspaces: () => Promise<unknown>
}

export function createTuiCommands({ options, runExclusively, picker, workspaces }: {
  readonly options: Readonly<Record<string, unknown>>
  readonly runExclusively: (flow: () => Promise<unknown>) => () => void
  readonly picker: () => Promise<unknown>
  readonly workspaces: () => Promise<unknown>
}): readonly KeymapCommand[] {
  return [
    {
      id: "local.session-tabs.picker",
      title: "Open sessions as tabs",
      description: "Search sessions, select several, and open them as background tabs (ctrl+f focuses the last).",
      group: "Session Tabs",
      palette: true,
      slash: { name: "tabs" },
      suggested: true,
      bind: bindFromOption(options.pickerBind, "<leader>p"),
      run: runExclusively(picker),
    },
    {
      id: "local.session-tabs.workspaces",
      title: "Open saved session set",
      description: "Open, prune, delete, or save named sets of sessions (workspaces).",
      group: "Session Tabs",
      palette: true,
      slash: { name: "workspaces" },
      suggested: true,
      bind: bindFromOption(options.workspacesBind, "<leader>k"),
      run: runExclusively(workspaces),
    },
  ]
}
