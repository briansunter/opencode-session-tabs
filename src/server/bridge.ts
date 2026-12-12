import { randomUUID } from "node:crypto"
import { validateSessionIDs } from "../shared/sessions.ts"

// ---------------------------------------------------------------------------
// Server-side request bridge. A tool call validates its sessions, then emits a
// "requested" event and waits for exactly one TUI to claim and acknowledge the
// batch. State is scoped to one server plugin location; no files, sockets, or
// credentials.
// ---------------------------------------------------------------------------

export type OpenTabsInput = {
  readonly originSessionID: string
  readonly sessionIDs: string[]
  readonly focus?: boolean
}

export type OpenTabsResult = {
  readonly opened: string[]
  readonly alreadyOpen: string[]
  readonly focused: boolean
}

export type RequestedEvent = {
  readonly requestID: string
  readonly originSessionID: string
  readonly sessionIDs: string[]
  readonly focus: boolean
}

export type ClaimInput = {
  readonly requestID: string
  readonly clientID: string
}

export type CompleteInput = ClaimInput & {
  readonly opened: string[]
  readonly alreadyOpen: string[]
  readonly focused: boolean
  readonly error?: string
}

export type BridgeDeps = {
  getSession(sessionID: string, signal?: AbortSignal): Promise<unknown>
  emit(data: RequestedEvent): void | Promise<void>
  /** How long an unclaimed request waits for a TUI to claim it. */
  timeoutMs?: number
  /** How long a claimed request may take to open its tabs, from the claim. */
  claimedTimeoutMs?: number
}

export type Bridge = {
  open(input: OpenTabsInput, options?: { signal?: AbortSignal }): Promise<OpenTabsResult>
  claim(input: ClaimInput): { claimed: boolean }
  complete(input: CompleteInput): { accepted: boolean }
  dispose(): void
}

type PendingRequest = {
  readonly sessionIDs: string[]
  finish(error?: Error, value?: OpenTabsResult): void
  /** Restarts the deadline; used once a TUI has claimed the batch. */
  rearm(ms: number): void
  clientID: string | undefined
}

export function createBridge({ getSession, emit, timeoutMs = 10000, claimedTimeoutMs = 30000 }: BridgeDeps): Bridge {
  const pending = new Map<string, PendingRequest>()
  let disposed = false

  async function open(input: OpenTabsInput, { signal }: { signal?: AbortSignal } = {}): Promise<OpenTabsResult> {
    if (disposed) throw new Error("Session-tabs plugin was unloaded.")
    const sessionIDs = validateSessionIDs(input.sessionIDs)
    if (typeof input.originSessionID !== "string" || !/^ses[\w-]+$/.test(input.originSessionID)) {
      throw new Error("An originating session is required to select the correct TUI.")
    }
    if (input.focus !== undefined && typeof input.focus !== "boolean") {
      throw new Error("focus must be a boolean.")
    }
    signal?.throwIfAborted()
    // Validate everything before emitting: a typo must not open a partial batch.
    for (const sessionID of new Set([input.originSessionID, ...sessionIDs])) {
      await getSession(sessionID, signal)
    }
    signal?.throwIfAborted()
    if (disposed) throw new Error("Session-tabs plugin was unloaded.")
    const requestID = randomUUID()
    return new Promise<OpenTabsResult>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>
      const finish = (error?: Error, value?: OpenTabsResult) => {
        clearTimeout(timer)
        signal?.removeEventListener("abort", abort)
        pending.delete(requestID)
        if (error) reject(error)
        else resolve(value as OpenTabsResult)
      }
      const abort = () => finish(new Error("Tab-opening request cancelled; any tabs already opened are left intact."))
      const expire = () => finish(new Error(
        pending.get(requestID)?.clientID
          // A TUI claimed the batch but did not acknowledge it in time: it was
          // reached, so the load/keep-open advice would be misleading.
          ? "A TUI accepted the request but did not confirm it in time. Some tabs may have opened; " +
            "retrying the same IDs is safe and skips tabs that are already open."
          : "No TUI confirmation received. Load this plugin in the TUI and keep the originating session open. " +
            "The request has expired; any tabs already opened are left intact."
      ))
      const rearm = (ms: number) => {
        clearTimeout(timer)
        timer = setTimeout(expire, ms)
      }
      pending.set(requestID, { sessionIDs, finish, rearm, clientID: undefined })
      signal?.addEventListener("abort", abort, { once: true })
      timer = setTimeout(expire, timeoutMs)
      Promise.resolve().then(() => emit({
        requestID,
        originSessionID: input.originSessionID,
        sessionIDs,
        focus: input.focus === true,
      })).catch((error: unknown) => finish(error instanceof Error ? error : new Error(String(error))))
    })
  }

  return {
    open,
    claim({ requestID, clientID }) {
      const request = pending.get(requestID)
      if (!request || request.clientID) return { claimed: false }
      request.clientID = clientID
      // The claiming TUI now preloads and opens up to 20 tabs, which can take
      // longer than discovery did: give it a fresh, longer deadline.
      request.rearm(claimedTimeoutMs)
      return { claimed: true }
    },
    complete({ requestID, clientID, opened, alreadyOpen, focused, error }) {
      const request = pending.get(requestID)
      if (!request || !request.clientID || request.clientID !== clientID) return { accepted: false }
      if (!Array.isArray(opened) || !Array.isArray(alreadyOpen) ||
          [...opened, ...alreadyOpen].some(id => !request.sessionIDs.includes(id))) {
        request.finish(new Error("TUI returned an invalid tab acknowledgement."))
      } else if (error) {
        request.finish(new Error(`TUI: ${error} Confirmed opened: ${opened.join(", ") || "none"}.`))
      } else if (!request.sessionIDs.every(id => opened.includes(id) || alreadyOpen.includes(id))) {
        request.finish(new Error("TUI did not confirm every requested tab."))
      } else {
        request.finish(undefined, { opened, alreadyOpen, focused })
      }
      return { accepted: true }
    },
    dispose() {
      disposed = true
      for (const request of pending.values()) request.finish(new Error("Session-tabs plugin was unloaded."))
    },
  }
}
