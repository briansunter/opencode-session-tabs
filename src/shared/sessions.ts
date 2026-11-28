// ---------------------------------------------------------------------------
// Session identity helpers shared by the server and TUI entrypoints.
// ---------------------------------------------------------------------------

const SESSION_ID = /^ses[\w-]+$/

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
  if (!Array.isArray(sessionIDs) || sessionIDs.length < 1 || sessionIDs.length > 20 ||
      sessionIDs.some(id => typeof id !== "string" || !SESSION_ID.test(id))) {
    throw new Error("Provide between 1 and 20 existing session IDs beginning with ses.")
  }
  return [...new Set(sessionIDs as string[])]
}

// A child/subagent session carries a truthy string parentID; roots leave the
// field absent, null, or empty (the OpenCode client resolves roots the same
// way, walking `while (parentID)`). Child sessions render inside their
// parent's tab — they are not tabs of their own.
export function isChildSession(session: { readonly parentID?: unknown } | null | undefined): session is { readonly parentID: string } {
  return typeof session?.parentID === "string" && session.parentID !== ""
}
