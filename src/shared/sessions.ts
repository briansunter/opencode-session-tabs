// ---------------------------------------------------------------------------
// Session identity helpers shared by the server and TUI entrypoints.
// ---------------------------------------------------------------------------

const SESSION_ID = /^ses[\w-]+$/

/** Most sessions one tool call, picker batch, or saved set may hold. */
export const MAX_TAB_SESSIONS = 20

/**
 * Why the cap exists and what to do about it, for every place that enforces
 * it in the TUI. `count` is how many sessions the user tried to use.
 */
export function sessionLimitMessage(count: number, remedy: string): string {
  return `${count} sessions is over the limit of ${MAX_TAB_SESSIONS}: the same cap as open_session_tabs, because more tabs than that at once are not usable. ${remedy}`
}

/**
 * Structural view of a session. Callers may hold a full `SessionInfo`, a wire
 * page entry, or a hand-built test double; only these fields are ever read.
 */
export type SessionLike = {
  readonly id?: string
  readonly parentID?: string | null
  readonly title?: string
  readonly directory?: string | null
  readonly location?: { readonly directory?: string | null } | null
  readonly time?: { readonly updated?: number | null } | null
}

export function validateSessionIDs(sessionIDs: unknown): string[] {
  if (!Array.isArray(sessionIDs) || sessionIDs.length < 1 || sessionIDs.length > MAX_TAB_SESSIONS ||
      sessionIDs.some(id => typeof id !== "string" || !SESSION_ID.test(id))) {
    throw new Error("Provide between 1 and 20 existing session IDs beginning with ses.")
  }
  return [...new Set(sessionIDs as string[])]
}

// A session lookup that failed because the session definitely does not exist.
// The server answers a missing session with HTTP 404 and the tagged body
// { _tag: "SessionNotFoundError", sessionID, message: "Session not found: …" },
// which the client rejects with as a plain object. Anything else — a timeout,
// an abort, a dropped connection, a location error — is NOT proof the session
// is gone, so callers must not treat it as stale (pruning on a transient
// failure would delete valid sessions from a saved set).
export function isSessionNotFound(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false
  const record = error as Record<string, unknown>
  if (record._tag === "SessionNotFoundError" || record.name === "SessionNotFoundError") return true
  return record._tag === undefined && typeof record.message === "string" && /^Session not found\b/i.test(record.message)
}

// A child/subagent session carries a truthy string parentID; roots leave the
// field absent, null, or empty (the OpenCode client resolves roots the same
// way, walking `while (parentID)`). Child sessions render inside their
// parent's tab — they are not tabs of their own.
export function isChildSession(session: { readonly parentID?: unknown } | null | undefined): session is { readonly parentID: string } {
  return typeof session?.parentID === "string" && session.parentID !== ""
}
