import type { PickerController } from "./controller.ts"

const COMMAND = {
  prev: "local.session-tabs.picker.prev",
  next: "local.session-tabs.picker.next",
  pageUp: "local.session-tabs.picker.page_up",
  pageDown: "local.session-tabs.picker.page_down",
  first: "local.session-tabs.picker.first",
  last: "local.session-tabs.picker.last",
  toggle: "local.session-tabs.picker.toggle",
  toggleKey: "local.session-tabs.picker.toggle_key",
  open: "local.session-tabs.picker.open",
  focusOpen: "local.session-tabs.picker.focus_open",
  preview: "local.session-tabs.picker.preview",
  selectShown: "local.session-tabs.picker.select_shown",
  save: "local.session-tabs.picker.save_set",
  back: "local.session-tabs.picker.back",
} as const

export type PickerCommand = {
  readonly id: string
  readonly title: string
  readonly group: string
  readonly bind: string
  readonly run: () => boolean | undefined | void
}

// The dialog's keymap commands, separated from the view so tests (and any
// embedding surface) can drive the exact same functions the keymap binds.
// Escape is bound last: with a preview open it consumes the key (closing only
// the preview); otherwise it returns false ("not handled") so the host's
// dialog layer closes the picker.
export function pickerCommands(c: PickerController): readonly PickerCommand[] {
  return [
    { id: COMMAND.prev, title: "Previous session", group: "Session Tabs", bind: "up", run: () => c.move(-1) },
    { id: COMMAND.next, title: "Next session", group: "Session Tabs", bind: "down", run: () => c.move(1) },
    { id: COMMAND.pageUp, title: "Page up", group: "Session Tabs", bind: "pageup", run: () => c.move(-10) },
    { id: COMMAND.pageDown, title: "Page down", group: "Session Tabs", bind: "pagedown", run: () => c.move(10) },
    { id: COMMAND.first, title: "First session", group: "Session Tabs", bind: "home", run: () => c.moveFirst() },
    { id: COMMAND.last, title: "Last session", group: "Session Tabs", bind: "end", run: () => c.moveLast() },
    { id: COMMAND.toggle, title: "Toggle selection", group: "Session Tabs", bind: "enter", run: () => c.toggle() },
    { id: COMMAND.toggleKey, title: "Toggle selection", group: "Session Tabs", bind: "ctrl+t", run: () => c.toggle() },
    { id: COMMAND.open, title: "Open tabs", group: "Session Tabs", bind: "ctrl+o", run: () => c.open(false) },
    { id: COMMAND.focusOpen, title: "Open and focus", group: "Session Tabs", bind: "ctrl+f", run: () => c.open(true) },
    { id: COMMAND.preview, title: "Preview session", group: "Session Tabs", bind: "ctrl+r", run: () => c.togglePreview() },
    { id: COMMAND.selectShown, title: "Select shown", group: "Session Tabs", bind: "ctrl+a", run: () => c.selectShown() },
    { id: COMMAND.save, title: "Save set", group: "Session Tabs", bind: "ctrl+s", run: () => c.saveSet() },
    {
      id: COMMAND.back,
      title: "Back",
      group: "Session Tabs",
      bind: "escape",
      run: () => {
        if (c.previewOpen()) {
          c.closePreview()
          return
        }
        return false
      },
    },
  ]
}

export const FOOTER_ACTIONS: readonly { readonly id: string; readonly bind: string; readonly title: string }[] = [
  { id: COMMAND.toggle, bind: "enter", title: "toggle" },
  { id: COMMAND.open, bind: "ctrl+o", title: "open" },
  { id: COMMAND.focusOpen, bind: "ctrl+f", title: "focus" },
  { id: COMMAND.preview, bind: "ctrl+r", title: "preview" },
  { id: COMMAND.selectShown, bind: "ctrl+a", title: "select shown" },
  { id: COMMAND.save, bind: "ctrl+s", title: "save set" },
]
