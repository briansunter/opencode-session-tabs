/**
 * Every whitespace-separated term must match title, directory, id, or any
 * preview text loaded so far. Case-insensitive; an empty query matches all.
 */
export type SearchableSummary = {
  readonly id?: string
  readonly title?: string
  readonly directory?: string
  readonly updated?: string
  readonly open?: boolean
  readonly preview?: string
}

export function filterSessions<Summary extends SearchableSummary>(
  query: unknown,
  summaries: readonly Summary[],
): Summary[] {
  const terms = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return [...summaries]
  return summaries.filter(summary => {
    const haystack =
      `${summary.title ?? ""}\n${summary.directory ?? ""}\n${summary.id ?? ""}\n${summary.preview ?? ""}`.toLowerCase()
    return terms.every(term => haystack.includes(term))
  })
}
