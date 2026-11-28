import { isChildSession } from "../shared/sessions.ts"
import type { SessionLike } from "../shared/sessions.ts"

// ---------------------------------------------------------------------------
// Global session discovery. The TUI's data.session.list() cache only holds
// sessions this particular UI has already loaded, so the picker asks the
// server directly through client.session.list. Scope is deliberately global:
// passing no directory/project/subpath filter returns every session the
// connected server manages, across all locations and projects — the picker
// exists to open cross-directory tabs. Child/subagent sessions are filtered
// out client-side (truthy string parentID): tabs are roots only, and the
// server's parentID filter is not relied upon because its null/undefined
// semantics are ambiguous — a wrong guess would either drop roots or show an
// empty list. Pages follow the documented cursor contract
// ({ data, cursor: { next } }) and are capped so a server that keeps
// returning cursors cannot loop forever; entries are deduplicated by ID so a
// repeating page also stays bounded.
// ---------------------------------------------------------------------------

const DISCOVER_PAGE_SIZE = 100
const DISCOVER_MAX_PAGES = 10

export type SessionPage = {
  readonly data?: readonly SessionLike[]
  readonly cursor?: { readonly next?: string | null } | null
}

export type SessionList = (
  input: { readonly limit?: number; readonly order?: "asc" | "desc"; readonly cursor?: string },
  requestOptions?: { readonly signal?: AbortSignal },
) => Promise<SessionPage>

export type DiscoveryResult = {
  readonly sessions: SessionLike[]
  readonly pages: number
  readonly truncated: boolean
}

/**
 * Discovers top-level (root) sessions globally through cursor-paginated
 * `client.session.list` calls; child/subagent sessions (truthy string
 * `parentID`) are excluded because they appear inside their parent's tab,
 * not as tabs of their own. Newest-first pages, up to `pageSize` * `maxPages`
 * sessions (1000 by default); `truncated` reports that the cap cut the list
 * short. Pages that contain only children still advance the cursor, so roots
 * on later pages are never lost.
 */
export async function discoverSessions({ list, pageSize = DISCOVER_PAGE_SIZE, maxPages = DISCOVER_MAX_PAGES, signal }: {
  readonly list?: SessionList
  readonly pageSize?: number
  readonly maxPages?: number
  readonly signal?: AbortSignal
} = {}): Promise<DiscoveryResult> {
  if (typeof list !== "function") throw new Error("A client session list function is required for discovery.")
  if (!Number.isInteger(pageSize) || pageSize < 1 || !Number.isInteger(maxPages) || maxPages < 1) {
    throw new Error("Discovery pageSize and maxPages must be positive integers.")
  }
  const sessions: SessionLike[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  let more = false
  let pages = 0
  while (pages < maxPages) {
    const input: { limit: number; order: "asc" | "desc"; cursor?: string } = { limit: pageSize, order: "desc" }
    if (cursor !== undefined) input.cursor = cursor
    // Page failures reject: callers must report them instead of silently
    // showing a partial list as if it were complete.
    const page = await list(input, { signal })
    pages += 1
    const data = Array.isArray(page?.data) ? page.data : []
    for (const session of data) {
      if (!session || typeof session.id !== "string" || seen.has(session.id)) continue
      // Roots only: children live inside their parent's tab, and opening a
      // child ID can never produce the tab the user expects.
      if (isChildSession(session)) continue
      seen.add(session.id)
      sessions.push(session)
    }
    const next = typeof page?.cursor?.next === "string" && page.cursor.next ? page.cursor.next : undefined
    if (next === undefined || data.length === 0) {
      more = false
      break
    }
    cursor = next
    more = true
  }
  return { sessions, pages, truncated: more }
}
