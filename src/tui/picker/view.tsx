import { CliRenderEvents, TextAttributes, type InputRenderable, type ScrollBoxRenderable } from "@opentui/core"
import type { JSX } from "@opentui/solid"
import { useRenderer, useTerminalDimensions } from "@opentui/solid"
import type { KeymapLayer } from "@opencode/plugin/tui/context"
import { createEffect, createMemo, For, Show, untrack } from "solid-js"
import type { PickerController } from "./controller.ts"
import { FOOTER_ACTIONS, pickerCommands } from "./commands.ts"

// ---------------------------------------------------------------------------
// View: a thin Solid component that reads the controller reactively. All
// state lives in the controller, so re-showing the dialog (which remounts
// this component) loses nothing.
// ---------------------------------------------------------------------------
function pickerPalette(themeMode: string | undefined) {
  const light = themeMode === "light"
  return {
    base: light ? "#1f2328" : "#e6edf3",
    muted: light ? "#59636e" : "#8b949e",
    accent: light ? "#0969da" : "#58a6ff",
    check: light ? "#1a7f37" : "#3fb950",
    error: light ? "#cf222e" : "#f85149",
  }
}

export function SessionPickerDialog(props: {
  readonly controller: PickerController
  /** Scoped keymap registration: the plugin's context.keymap.layer. */
  readonly layer: (factory: () => KeymapLayer) => void
  readonly shortcut?: (id: string) => readonly string[] | undefined
  readonly themeMode?: string
}): JSX.Element {
  const c = props.controller
  const colors = pickerPalette(props.themeMode)
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()

  // Bindings live only while this dialog component is mounted: the plugin
  // keymap layer API disposes the layer with the owning reactive scope.
  props.layer(() => ({
    mode: "modal",
    commands: pickerCommands(c) as KeymapLayer["commands"],
  }))

  // Focus the search input after mount, once layout settles — the same
  // pattern the host's own dialogs use. The value restores the persisted
  // query when the dialog is re-shown (it is read untracked so typing never
  // rewrites the buffer or moves the cursor).
  let inputRef: InputRenderable | undefined
  const attachInput = (node: InputRenderable) => {
    inputRef = node
    setTimeout(() => {
      if (inputRef === node && !node.isDestroyed) node.focus()
    }, 1)
  }

  let scroll: ScrollBoxRenderable | undefined
  let scrollScheduled = false
  function followHighlight() {
    if (!scroll || scroll.isDestroyed) return
    const index = c.rows().findIndex(row => row.active)
    if (index < 0) return
    const target = scroll.getChildren()[index]
    if (!target) return
    // Rows are two lines (title + description): bring the whole row into the
    // viewport, not just its first line. A row taller than the viewport is
    // aligned to its top.
    const viewport = scroll.viewport
    const top = target.y - viewport.y
    const bottom = top + target.height
    if (top < 0 || target.height > viewport.height) scroll.scrollBy(top)
    else if (bottom > viewport.height) scroll.scrollBy(bottom - viewport.height)
  }
  function scheduleScroll() {
    if (scrollScheduled) return
    scrollScheduled = true
    renderer.once(CliRenderEvents.FRAME, () => {
      scrollScheduled = false
      followHighlight()
    })
    renderer.requestRender()
  }
  createEffect(() => {
    c.highlightedId()
    c.rows()
    // Closing a preview remounts the list at offset 0: scroll back to the
    // highlighted row. (Opening one hides the list; nothing to scroll.)
    if (!c.previewOpen()) scheduleScroll()
  })

  const listHeight = createMemo(() => {
    const lines = c.rows().length * 2 + 1
    return Math.max(3, Math.min(lines, Math.floor(dimensions().height / 2) - 4))
  })

  const keyFor = (action: { readonly id: string; readonly bind: string }) =>
    props.shortcut?.(action.id)?.[0] ?? action.bind

  return (
    <box flexDirection="column" gap={1} paddingBottom={1} paddingLeft={3} paddingRight={3}>
      <text attributes={TextAttributes.BOLD} fg={colors.base}>
        {c.titleLine()}
      </text>
      <input
        ref={attachInput}
        value={untrack(c.query)}
        onInput={value => c.setQuery(value)}
        placeholder="Search title, directory, session ID, or previewed text…"
        placeholderColor={colors.muted}
      />
      <box flexGrow={1} flexShrink={1} paddingLeft={1} paddingRight={1}>
        <Show
          when={c.previewOpen()}
          fallback={
            <Show
              when={c.rows().length > 0}
              fallback={
                <text fg={colors.muted}>
                  {c.query() ? `No sessions match "${c.query()}".` : "No sessions available."}
                </text>
              }
            >
              <scrollbox
                ref={(node: ScrollBoxRenderable) => {
                  scroll = node
                }}
                maxHeight={listHeight()}
                paddingLeft={1}
                paddingRight={1}
              >
                <For each={c.rows()}>
                  {row => (
                    <box
                      flexDirection="column"
                      onMouseUp={() => {
                        c.toggleAt(row.id)
                      }}
                    >
                      <box flexDirection="row" gap={1}>
                        <text flexShrink={0} fg={row.active ? colors.accent : undefined}>
                          {row.active ? "›" : " "}
                        </text>
                        <text
                          flexShrink={0}
                          fg={row.selected ? colors.check : undefined}
                          attributes={row.selected ? TextAttributes.BOLD : undefined}
                        >
                          {row.selected ? "✓" : " "}
                        </text>
                        <text
                          flexGrow={1}
                          overflow="hidden"
                          wrapMode="none"
                          fg={row.active ? colors.accent : colors.base}
                          attributes={row.active ? TextAttributes.BOLD : undefined}
                        >
                          {row.title}
                        </text>
                        <text flexShrink={0} fg={colors.muted} wrapMode="none">
                          {row.updated}
                        </text>
                      </box>
                      <box paddingLeft={2}>
                        <text fg={colors.muted} overflow="hidden" wrapMode="none">
                          {row.description}
                        </text>
                      </box>
                    </box>
                  )}
                </For>
              </scrollbox>
            </Show>
          }
        >
          <box flexDirection="column" gap={1}>
            <text attributes={TextAttributes.BOLD} fg={colors.base}>
              {c.previewHeader() ?? ""}
            </text>
            <Show when={!c.previewLoading()} fallback={<text fg={colors.muted}>Loading preview…</text>}>
              <Show
                when={c.previewError() === undefined}
                fallback={
                  <text fg={colors.error} wrapMode="word">
                    {`Could not load preview: ${c.previewError()}\nctrl+r twice retries.`}
                  </text>
                }
              >
                <text fg={colors.base} wrapMode="word">
                  {c.previewBody() || "No messages in this session yet."}
                </text>
              </Show>
            </Show>
            <text fg={colors.muted}>ctrl+r or escape closes the preview</text>
          </box>
        </Show>
      </box>
      <box flexDirection="row" flexWrap="wrap" columnGap={2} rowGap={1} flexShrink={0}>
        <For each={FOOTER_ACTIONS}>
          {action => (
            <text fg={colors.base} wrapMode="none" flexShrink={0}>
              {action.title} <span style={{ fg: colors.muted }}>{keyFor(action)}</span>
            </text>
          )}
        </For>
      </box>
    </box>
  )
}
