import { batch, createEffect, createMemo, createRoot, createSignal, untrack } from "solid-js"
import { errorMessage } from "../../shared/errors.ts"
import { singleLine, summarizeSessions } from "../../shared/format.ts"
import { filterSessions } from "../../shared/search.ts"
import { MAX_TAB_SESSIONS, sessionLimitMessage } from "../../shared/sessions.ts"
import type { SessionLike } from "../../shared/sessions.ts"
import { createPreviewLoader } from "../preview.ts"

// ---------------------------------------------------------------------------
// Controller: reactive picker state without any rendering. Created once per
// picker invocation, outside the dialog component, so nothing here resets
// when the dialog is replaced, closed, or re-shown.
// ---------------------------------------------------------------------------

export type PickerRequest =
  | { readonly type: "open"; readonly focus: boolean; readonly fallback: string | undefined }
  | { readonly type: "save" }

export type PickerRow = {
  readonly id: string
  readonly title: string
  readonly directory: string
  readonly updated: string
  readonly open: boolean
  readonly preview: string
  readonly description: string
  readonly selected: boolean
  readonly active: boolean
}

export type PickerControllerOptions = {
  readonly sessions: readonly SessionLike[]
  readonly truncated: boolean
  readonly loadPreviewText: (sessionID: string) => Promise<string>
  readonly openTabIDs?: () => readonly string[]
  readonly formatPath?: (value: string) => string
  readonly now?: () => number
  readonly toast?: (options: { message: string; variant?: "info" | "success" | "warning" | "error" }) => void
}

export type PickerController = {
  // Reactive state read by the view (and tests).
  query(): string
  setQuery(value: string): void
  titleLine(): string
  rows(): readonly PickerRow[]
  highlightedId(): string | undefined
  selectedIds(): readonly string[]
  selectedCount(): number
  truncated(): boolean
  // Inline preview state.
  previewOpen(): boolean
  previewLoading(): boolean
  previewBody(): string | undefined
  /** Set when the highlighted preview failed to load; never cached. */
  previewError(): string | undefined
  previewHeader(): string | undefined
  togglePreview(): void
  closePreview(): void
  // Commands bound to keys (and mouse) by the view.
  move(delta: number): void
  moveFirst(): void
  moveLast(): void
  toggle(): void
  toggleAt(id: string): void
  selectShown(): void
  open(focus: boolean): void
  saveSet(): void
  // Flow plumbing: footer actions that need the flow's attention resolve the
  // current request promise; everything else mutates signals in place.
  takeRequest(): Promise<PickerRequest>
  resetRequests(): void
  dispose(): void
}

/** What to do with an oversized picker selection, per action. */
export function limitRemedy(action: "open" | "save"): string {
  const deselect = "Deselect some with Enter or ctrl+t (ctrl+a clears the shown rows)"
  return action === "save"
    ? `Split them into two sets: ${deselect}, save, then select the rest and save again.`
    : `${deselect}, then open the rest as a second batch.`
}

export function createSessionPickerController(options: PickerControllerOptions): PickerController {
  let disposeRoot: (() => void) | undefined
  const controller = createRoot(dispose => {
    disposeRoot = dispose
    const sessions = options.sessions
    const truncated = options.truncated === true
    const loadPreviewText = options.loadPreviewText
    const openTabIDs = options.openTabIDs ?? (() => [])
    const formatPath = options.formatPath ?? ((value: string) => value)
    const now = options.now ?? (() => Date.now())
    const toast = options.toast ?? (() => {})
    const previews = createPreviewLoader({ load: loadPreviewText })

    const [query, setQuerySignal] = createSignal("")
    const [highlight, setHighlight] = createSignal<string | undefined>(undefined)
    const [selected, setSelected] = createSignal<readonly string[]>([])
    const [previewId, setPreviewId] = createSignal<string | undefined>(undefined)
    const [previewBody, setPreviewBody] = createSignal<string | undefined>(undefined)
    const [previewLoading, setPreviewLoading] = createSignal(false)
    const [previewError, setPreviewError] = createSignal<string | undefined>(undefined)
    // Bumped when a preview load fills the loader cache so search, which also
    // matches previewed text, re-runs for the newly searchable rows.
    const [previewVersion, setPreviewVersion] = createSignal(0)

    const summaries = createMemo(() => {
      previewVersion()
      const list = summarizeSessions(sessions, {
        now: now(),
        openIDs: openTabIDs() as string[],
        formatPath,
      })
      for (const summary of list) {
        const cached = previews.peek(summary.id)
        if (cached !== undefined) summary.preview = cached
      }
      return list
    })

    const selectedSet = createMemo(() => new Set(selected()))
    const lastHighlightIndex = { value: 0 }

    const rows = createMemo<readonly PickerRow[]>(() => {
      const active = highlight()
      const chosen = selectedSet()
      return filterSessions(query(), summaries()).map(summary => ({
        id: summary.id,
        title: summary.title,
        directory: summary.directory,
        updated: summary.updated ?? "",
        open: summary.open === true,
        preview: typeof summary.preview === "string" ? summary.preview : "",
        description: [
          summary.directory || "unknown directory",
          summary.updated,
          summary.open ? "tab open" : "",
          summary.preview ? singleLine(summary.preview, 64) : "",
        ]
          .filter(Boolean)
          .join(" · "),
        selected: chosen.has(summary.id),
        active: summary.id === active,
      }))
    })

    // Stable highlight fallback: when the filtered rows change and the
    // highlighted row disappears, keep the nearest position (its previous
    // index clamped into the new list) instead of jumping unpredictably.
    createEffect(() => {
      const current = rows()
      untrack(() => {
        const wanted = highlight()
        if (current.length === 0) return
        if (wanted !== undefined && current.some(row => row.id === wanted)) return
        setHighlight(current[Math.min(lastHighlightIndex.value, current.length - 1)].id)
      })
    })
    createEffect(() => {
      const index = rows().findIndex(row => row.id === highlight())
      if (index >= 0) lastHighlightIndex.value = index
    })

    const highlightedRow = () => rows().find(row => row.active)

    function moveToIndex(index: number) {
      const current = rows()
      if (!current.length) return
      const clamped = Math.max(0, Math.min(index, current.length - 1))
      lastHighlightIndex.value = clamped
      setHighlight(current[clamped].id)
    }

    function move(delta: number) {
      const current = rows()
      if (!current.length) return
      const index = current.findIndex(row => row.active)
      const base = index < 0 ? 0 : index + delta
      const next = ((base % current.length) + current.length) % current.length
      lastHighlightIndex.value = next
      setHighlight(current[next].id)
    }

    function toggleAt(id: string) {
      const current = selected()
      setSelected(current.includes(id) ? current.filter(entry => entry !== id) : [...current, id])
    }

    function toggle() {
      const row = highlightedRow()
      if (row) toggleAt(row.id)
    }

    function selectShown() {
      const shown = rows().map(row => row.id)
      if (!shown.length) return
      const chosen = selectedSet()
      if (shown.every(id => chosen.has(id))) {
        const remove = new Set(shown)
        setSelected(selected().filter(id => !remove.has(id)))
      } else {
        setSelected([...new Set([...selected(), ...shown])])
      }
    }

    function closePreview() {
      batch(() => {
        setPreviewId(undefined)
        setPreviewBody(undefined)
        setPreviewError(undefined)
        setPreviewLoading(false)
      })
    }

    async function openPreview(id: string) {
      batch(() => {
        setPreviewId(id)
        setPreviewBody(undefined)
        setPreviewError(undefined)
        setPreviewLoading(true)
      })
      let text: string | null
      try {
        text = await previews.load(id)
      } catch (error) {
        if (untrack(previewId) !== id) return
        batch(() => {
          setPreviewError(errorMessage(error))
          setPreviewLoading(false)
        })
        return
      }
      // Newest-wins: a newer preview request, a close, or disposal (null from
      // the loader's generation guard) supersedes this load.
      if (untrack(previewId) !== id || text === null) return
      batch(() => {
        setPreviewBody(text)
        setPreviewLoading(false)
      })
      if (previews.peek(id) !== undefined) setPreviewVersion(version => version + 1)
    }

    function togglePreview() {
      // ctrl+r always closes an open preview, even when the query now
      // filters out every row (the preview's own hint promises it).
      const open = untrack(previewId)
      const row = highlightedRow()
      if (open !== undefined && (!row || open === row.id)) closePreview()
      else if (row) void openPreview(row.id)
    }

    let queued: PickerRequest | undefined
    let waiter: ((request: PickerRequest) => void) | undefined

    function request(value: PickerRequest) {
      if (waiter) {
        const resolve = waiter
        waiter = undefined
        resolve(value)
      } else {
        queued = value
      }
    }

    function takeRequest() {
      if (queued !== undefined) {
        const value = queued
        queued = undefined
        return Promise.resolve(value)
      }
      return new Promise<PickerRequest>(resolve => {
        waiter = resolve
      })
    }

    function resetRequests() {
      queued = undefined
      waiter = undefined
    }

    // Batches are capped (tool, RPC schema, and saved sets all allow at most
    // MAX_TAB_SESSIONS). Refuse an oversized selection in place so the picker
    // stays open with the query and selection intact, instead of closing and
    // then failing validation.
    function withinLimit(action: "open" | "save"): boolean {
      const count = selected().length
      if (count <= MAX_TAB_SESSIONS) return true
      toast({ message: sessionLimitMessage(count, limitRemedy(action)), variant: "warning" })
      return false
    }

    function open(focus: boolean) {
      if (!withinLimit("open")) return
      request({ type: "open", focus, fallback: highlightedRow()?.id })
    }

    function saveSet() {
      if (!selected().length) {
        toast({ message: "Select sessions first: Enter or ctrl+t toggles selection.", variant: "warning" })
        return
      }
      if (!withinLimit("save")) return
      request({ type: "save" })
    }

    function titleLine() {
      const count = selected().length
      const limit = count > MAX_TAB_SESSIONS ? ` (max ${MAX_TAB_SESSIONS})` : ""
      return `Open sessions as tabs — ${count} selected${limit}${truncated ? ` · newest ${sessions.length} shown` : ""}`
    }

    function previewHeader() {
      const id = previewId()
      if (id === undefined) return undefined
      const summary = summaries().find(entry => entry.id === id)
      return `${summary?.title ?? id}${summary?.directory ? ` — ${summary.directory}` : ""}${summary?.updated ? ` (${summary.updated})` : ""}`
    }

    return {
      query: () => query(),
      setQuery: (value: string) => setQuerySignal(String(value ?? "")),
      titleLine,
      rows,
      highlightedId: () => highlight(),
      selectedIds: () => [...selected()],
      selectedCount: () => selected().length,
      truncated: () => truncated,
      previewOpen: () => previewId() !== undefined,
      previewLoading: () => previewLoading(),
      previewBody: () => previewBody(),
      previewError: () => previewError(),
      previewHeader,
      togglePreview,
      closePreview,
      move,
      moveFirst: () => moveToIndex(0),
      moveLast: () => moveToIndex(rows().length - 1),
      toggle,
      toggleAt,
      selectShown,
      open,
      saveSet,
      takeRequest,
      resetRequests,
    }
  })
  return { ...controller, dispose: () => disposeRoot?.() }
}
