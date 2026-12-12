import type { Context } from "@opencode/plugin/tui/context"
import type { LocationRef } from "@opencode/client"
import { randomUUID } from "node:crypto"
import type { ClaimInput, CompleteInput, RequestedEvent } from "../server/bridge.ts"
import { errorMessage } from "../shared/errors.ts"
import { openTabsInTui, tabSessionIDs } from "./host.ts"
import type { OpenTabsOutcome } from "./host.ts"

// ---------------------------------------------------------------------------
// TUI request subscriber: only the TUI showing the origin session (or holding
// it as a tab) may claim a batch. RPC/source failures are reported through a
// toast and never reject the callback, which would kill the listener.
// ---------------------------------------------------------------------------

type CallOptions = { readonly location?: LocationRef; readonly signal?: AbortSignal }

/**
 * The typed face of `client.rpc(SessionTabs)`. The JSON-Schema RPC definition
 * erases payload types to `Record<string, unknown>`, so the TUI declares the
 * shapes it actually relies on and casts once at the wiring site.
 */
export type TabsRpc = {
  readonly events: {
    on(
      name: "requested",
      handler: (event: { readonly data: RequestedEvent; readonly location?: LocationRef }) => void | Promise<void>,
    ): () => void
  }
  claim(input: ClaimInput, options?: CallOptions): Promise<{ readonly claimed: boolean }>
  complete(input: CompleteInput, options?: CallOptions): Promise<{ readonly accepted: boolean }>
}

export function subscribeTui(context: Context, rpc: TabsRpc): () => void {
  const clientID = randomUUID()
  let disposed = false
  const stop = rpc.events.on("requested", async event => {
    const input = event.data
    if (disposed) return
    try {
      // An unrelated TUI must never react to another session's requests.
      // Inside the try: a throw here must not reject the callback either.
      const route = context.ui.router.current()
      if (disposed || !(route.type === "session" && route.sessionID === input.originSessionID) &&
          !tabSessionIDs(context.ui.tabs).includes(input.originSessionID)) return
      const result = await rpc.claim(
        { requestID: input.requestID, clientID },
        { location: event.location, signal: AbortSignal.timeout(10000) },
      )
      if (!result.claimed) return
      let outcome: OpenTabsOutcome
      if (disposed) {
        // Unloaded mid-claim: release the claimed request at once instead of
        // leaving the tool waiting for its deadline.
        outcome = { opened: [], alreadyOpen: [], focused: false, error: "The session-tabs TUI plugin was unloaded." }
      } else {
        try {
          outcome = await openTabsInTui(context, input)
        } catch (error) {
          outcome = { opened: [], alreadyOpen: [], focused: false, error: errorMessage(error) }
        }
      }
      // Fresh deadline: opening tabs can take a while, and reusing the claim's
      // signal would abort the acknowledgement after the tabs were opened.
      await rpc.complete(
        { requestID: input.requestID, clientID, ...outcome },
        { location: event.location, signal: AbortSignal.timeout(10000) },
      )
    } catch {
      // RPC/source failures must not reject the callback and kill its listener,
      // and neither may a toast on a host that is tearing down.
      if (disposed) return
      try {
        context.ui.toast.show({ message: "Session-tabs request failed; no success was reported.", variant: "error" })
      } catch {
        // Nothing left to report to.
      }
    }
  })
  return () => { disposed = true; stop() }
}
