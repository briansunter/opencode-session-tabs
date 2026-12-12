import type { Context } from "@opencode/plugin/tui/context"
import { errorMessage } from "../shared/errors.ts"
import { isChildSession, validateSessionIDs } from "../shared/sessions.ts"

// ---------------------------------------------------------------------------
// TUI tab host: preload, validate, then open a batch of tabs in order. Any
// failure returns a partial, truthful outcome instead of throwing mid-batch.
// ---------------------------------------------------------------------------

export type OpenTabsOutcome = {
  readonly opened: string[]
  readonly alreadyOpen: string[]
  readonly focused: boolean
  readonly error?: string
}

/** Preload deadline: nothing is opened yet, so failing here is always safe. */
export const PRELOAD_TIMEOUT_MS = 15000

export function tabSessionIDs(tabs: Pick<Context["ui"]["tabs"], "list">): string[] {
  return tabs.list().map(tab => tab.sessionID)
}

// Rejects child/subagent sessions before a single tab is opened. The whole
// batch fails with the parent named instead of being silently normalized to
// the parent ID: the caller's result must stay accurate about exactly the
// IDs it requested. Feature-checked because older hosts (and test doubles)
// may not expose the cached session getter.
function rejectChildSessions(context: Context, ids: readonly string[]): void {
  const get = context?.data?.session?.get
  if (typeof get !== "function") return
  for (const id of ids) {
    const info = get.call(context.data.session, id)
    if (isChildSession(info)) {
      throw new Error(
        `${id} is a child session. Open parent ${info.parentID} instead; child sessions appear inside parent. No tabs were opened.`,
      )
    }
  }
}

export async function openTabsInTui(
  context: Context,
  input: { readonly sessionIDs: string[]; readonly focus?: boolean },
  { preloadTimeoutMs = PRELOAD_TIMEOUT_MS }: { readonly preloadTimeoutMs?: number } = {},
): Promise<OpenTabsOutcome> {
  const ids = validateSessionIDs(input.sessionIDs)
  const tabs = context.ui.tabs
  if (!tabs.enabled()) throw new Error("Session tabs are disabled. Enable them in OpenCode settings first.")
  // Preload all sessions before opening anything, including cross-project sessions.
  // Bounded so a stalled server cannot hold the caller (and the TUI's
  // one-flow-at-a-time guard) forever.
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      Promise.all(ids.map(id => context.data.session.sync(id))),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out loading the sessions after ${Math.round(preloadTimeoutMs / 1000)}s. No tabs were opened.`)),
          preloadTimeoutMs,
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
  // Children are not tabs: reject them after the preload (which fills the
  // cache the getter reads) but before any tab is opened.
  rejectChildSessions(context, ids)
  const before = new Set(tabSessionIDs(tabs))
  const opened: string[] = []
  const alreadyOpen: string[] = []
  try {
    for (const id of ids) {
      if (before.has(id)) alreadyOpen.push(id)
      else {
        await tabs.open(id)
        // Opening a cross-project tab can asynchronously sync its location.
        const deadline = Date.now() + 1500
        while (!tabSessionIDs(tabs).includes(id) && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 25))
        }
        if (!tabSessionIDs(tabs).includes(id)) throw new Error(`OpenCode did not retain tab ${id}.`)
        opened.push(id)
      }
    }
    if (input.focus === true) tabs.focus(ids.at(-1) as string)
    return { opened, alreadyOpen, focused: input.focus === true }
  } catch (error) {
    return { opened, alreadyOpen, focused: false, error: errorMessage(error) }
  }
}
