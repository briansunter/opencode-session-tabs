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
    // An unrelated TUI must never react to another session's requests.
    const route = context.ui.router.current()
    const input = event.data
    if (disposed || !(route.type === "session" && route.sessionID === input.originSessionID) &&
        !tabSessionIDs(context.ui.tabs).includes(input.originSessionID)) return
    const options: CallOptions = { location: event.location, signal: AbortSignal.timeout(10000) }
    try {
      const result = await rpc.claim({ requestID: input.requestID, clientID }, options)
      if (!result.claimed || disposed) return
      let outcome: OpenTabsOutcome
      try {
        outcome = await openTabsInTui(context, input)
      } catch (error) {
        outcome = { opened: [], alreadyOpen: [], focused: false, error: errorMessage(error) }
      }
      await rpc.complete({ requestID: input.requestID, clientID, ...outcome }, options)
    } catch {
      // RPC/source failures must not reject the callback and kill its listener.
      context.ui.toast.show({ message: "Session-tabs request failed; no success was reported.", variant: "error" })
    }
  })
  return () => { disposed = true; stop() }
}
