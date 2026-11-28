import type { SessionLike } from "./sessions.ts"

// ---------------------------------------------------------------------------
// Presentation helpers over documented session and message wire shapes.
// Everything here is pure: no clock reads, no client calls.
// ---------------------------------------------------------------------------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

export function formatRelativeTime(now: number, then: unknown): string {
  if (typeof then !== "number" || !Number.isFinite(then) || then <= 0) return "unknown"
  const seconds = Math.max(0, Math.round((now - then) / 1000))
  if (seconds < 45) return "just now"
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days}d ago`
  const date = new Date(then)
  const label = `${MONTHS[date.getMonth()]} ${date.getDate()}`
  return date.getFullYear() === new Date(now).getFullYear() ? label : `${label}, ${date.getFullYear()}`
}

export type SessionSummary = {
  readonly id: string
  readonly title: string
  readonly directory: string
  readonly updated: string
  readonly updatedMs: number
  readonly open: boolean
  preview?: string
}

export type SummarizeOptions = {
  readonly now: number
  readonly openIDs?: readonly string[]
  readonly formatPath?: (value: string) => string
}

/**
 * Builds display summaries for the picker: newest first, with titles,
 * directories (shortened through `formatPath`), relative update times, and a
 * tab-open flag per session.
 */
export function summarizeSessions(
  sessions: readonly SessionLike[],
  { now, openIDs = [], formatPath = (value: string) => value }: SummarizeOptions,
): SessionSummary[] {
  const open = new Set(openIDs)
  return sessions
    .map(session => {
      const rawDirectory = session?.location?.directory ?? session?.directory ?? ""
      const directory = typeof rawDirectory === "string" && rawDirectory ? formatPath(rawDirectory) : ""
      const updated = session?.time?.updated
      return {
        id: session?.id ?? "",
        title: (typeof session?.title === "string" && session.title.trim()) || "Untitled session",
        directory,
        updated: formatRelativeTime(now, updated),
        updatedMs: typeof updated === "number" && Number.isFinite(updated) ? updated : 0,
        open: open.has(session?.id ?? ""),
      }
    })
    .sort((left, right) => right.updatedMs - left.updatedMs)
}

function clip(text: string, limit: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim()
  return collapsed.length > limit ? `${collapsed.slice(0, limit - 1).trimEnd()}…` : collapsed
}

export function singleLine(text: string, limit: number): string {
  return clip(text.split("\n").join(" "), limit)
}

export type PreviewMessagePart = {
  readonly type?: string
  readonly text?: string
}

/** Structural view of a message; only text-bearing fields are read. */
export type PreviewMessage = {
  readonly type?: string
  readonly text?: string
  readonly content?: readonly PreviewMessagePart[]
}

/** Last user prompt and last assistant text, each on one line. */
export function recentSessionText(
  messages: readonly PreviewMessage[] | null | undefined,
  { maxChars = 220 }: { readonly maxChars?: number } = {},
): string {
  if (!Array.isArray(messages)) return ""
  let user: string | undefined
  let assistant: string | undefined
  for (let index = messages.length - 1; index >= 0 && (!user || !assistant); index--) {
    const message = messages[index]
    if (!assistant && message?.type === "assistant") {
      const parts = Array.isArray(message.content) ? (message.content as readonly PreviewMessagePart[]) : []
      const text = parts.filter(part => part?.type === "text").map(part => part.text).join(" ").trim()
      if (text) assistant = text
    } else if (!user && message?.type === "user") {
      const text = typeof message?.text === "string" ? message.text.trim() : ""
      if (text) user = text
    }
  }
  const limit = Math.max(40, Math.floor(maxChars / 2))
  return [
    user ? `You: ${clip(user, limit)}` : "",
    assistant ? `Agent: ${clip(assistant, limit)}` : "",
  ].filter(Boolean).join("\n")
}
