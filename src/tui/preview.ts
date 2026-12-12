import { recentSessionText } from "../shared/format.ts"
import type { PreviewMessage } from "../shared/format.ts"

// ---------------------------------------------------------------------------
// Session previews: a race-safe text loader and the two-source text fetcher.
// All inputs are documented SessionMessageInfo shapes; only text is read.
// ---------------------------------------------------------------------------

export type PreviewLoader = {
  peek(sessionID: string): string | undefined
  load(sessionID: string): Promise<string | null>
}

// Only the most recently started load may cache and report; slower, older
// loads resolve to null so a fast-moving cursor never shows stale previews.
// A failed newest load rejects (uncached) so the caller can show an error
// state instead of mistaking the failure for an empty session.
export function createPreviewLoader({ load }: { readonly load: (sessionID: string) => Promise<string> }): PreviewLoader {
  let generation = 0
  const cache = new Map<string, string>()
  return {
    peek(sessionID) {
      return cache.get(sessionID)
    },
    async load(sessionID) {
      // Every load, cached or not, supersedes the ones before it.
      const token = ++generation
      const cached = cache.get(sessionID)
      if (cached !== undefined) return cached
      let text: string
      try {
        text = await load(sessionID)
      } catch (error) {
        if (token !== generation) return null
        throw error
      }
      if (token !== generation) return null
      const value = typeof text === "string" ? text.trim() : ""
      if (value) cache.set(sessionID, value)
      return value
    },
  }
}

export type PreviewSources = {
  sync(sessionID: string): Promise<unknown>
  cached(sessionID: string): readonly PreviewMessage[] | undefined
  listMessages(sessionID: string): Promise<{ readonly data?: readonly PreviewMessage[] }>
}

/**
 * Builds the preview-text loader: the TUI data cache is keyed by sessionID and
 * serves sessions from any location (message.sync/message.list take no
 * location), so it is tried first; a direct client message fetch backs it up
 * when that path fails or holds nothing — e.g. a cross-location session this
 * TUI never loaded. Both return the same SessionMessageInfo wire shape.
 */
export function createPreviewSource({ sync, cached, listMessages }: PreviewSources): (sessionID: string) => Promise<string> {
  return async sessionID => {
    let messages: readonly PreviewMessage[] | undefined
    try {
      await sync(sessionID)
      messages = cached(sessionID)
    } catch {
      messages = undefined
    }
    if (!Array.isArray(messages) || messages.length === 0) {
      const page = await listMessages(sessionID)
      messages = Array.isArray(page?.data) ? page.data : []
    }
    return recentSessionText(messages)
  }
}
