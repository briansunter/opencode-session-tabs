import type { Dialog, DialogSelectOptions } from "@opencode/plugin/tui/context"

// ---------------------------------------------------------------------------
// Nested dialogs (save-set prompts, workspace confirmations) clear the active
// dialog and the flow re-shows it immediately. Yield one macrotask before
// every dialog call so the host finishes its key dispatch before a new dialog
// is pushed. show/select/prompt/confirm/alert yield; set/clear stay sync.
// ---------------------------------------------------------------------------

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0))

export function createTickedDialog(hostDialog: Dialog): Dialog {
  return {
    async show(render: Parameters<Dialog["show"]>[0], onClose?: () => void) {
      await tick()
      hostDialog.show(render, onClose)
    },
    set(options: Parameters<Dialog["set"]>[0]) {
      hostDialog.set(options)
    },
    async select<T>(options: DialogSelectOptions<T>) {
      await tick()
      return hostDialog.select(options)
    },
    async prompt(options: Parameters<Dialog["prompt"]>[0]) {
      await tick()
      return hostDialog.prompt(options)
    },
    async confirm(options: Parameters<Dialog["confirm"]>[0]) {
      await tick()
      return hostDialog.confirm(options)
    },
    async alert(options: Parameters<Dialog["alert"]>[0]) {
      await tick()
      return hostDialog.alert(options)
    },
    clear() {
      hostDialog.clear()
    },
  }
}
