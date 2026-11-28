import { errorMessage } from "../shared/errors.ts"
import type { OpenTabsOutcome } from "./host.ts"

// ---------------------------------------------------------------------------
// Toast-reporting wrapper around a tab-opening call. Failures are reported as
// warnings (partial batch) or errors (rejection) and never thrown.
// ---------------------------------------------------------------------------

export type ToastVariant = "info" | "success" | "warning" | "error"

export type ToastOptions = {
  readonly message: string
  readonly variant?: ToastVariant
}

export type Toast = (options: ToastOptions) => void

export type OpenTabs = (
  sessionIDs: readonly string[],
  options: { readonly focus?: boolean },
) => Promise<OpenTabsOutcome>

export type RunOpenTabsResult = OpenTabsOutcome & {
  readonly status: "opened" | "error"
  readonly message?: string
}

function toastForOpen(
  toast: Toast,
  label: string,
  result: OpenTabsOutcome,
  focus: boolean,
  staleCount: number,
): void {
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

export async function runOpenTabs(
  openTabs: OpenTabs,
  toast: Toast,
  label: string,
  sessionIDs: readonly string[],
  { focus = false, staleCount = 0 }: { readonly focus?: boolean; readonly staleCount?: number } = {},
): Promise<RunOpenTabsResult> {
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
