import { errorMessage } from "../shared/errors.ts"
import type { Toast } from "./flows.ts"

// ---------------------------------------------------------------------------
// One interactive flow at a time; re-running a command while its dialog is
// open is ignored instead of stacking a second modal. Rejections are reported
// through a toast and always release the guard.
// ---------------------------------------------------------------------------

export function createExclusiveRunner(toast: Toast): (flow: () => Promise<unknown>) => () => void {
  let busy = false
  return flow => () => {
    if (busy) return
    busy = true
    void Promise.resolve()
      .then(flow)
      .catch((error: unknown) => {
        toast({ message: errorMessage(error), variant: "error" })
      })
      .finally(() => {
        busy = false
      })
  }
}
