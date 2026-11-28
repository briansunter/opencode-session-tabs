// Session picker built on the documented custom-JSX dialog API
// (`context.ui.dialog.show`, OpenCode 2.0 docs → Build plugins → CLI) rather
// than the promise-based `dialog.select`. `dialog.select` rebuilds its search
// input every time an action clears and re-shows the dialog (toggle, preview,
// select-shown, save-set), so the query was lost after every keystroke-level
// interaction. Here the picker's Solid state lives in a controller created
// outside the dialog component, and the dialog JSX only reads it reactively:
// query, filtered rows, highlight, selection, and preview all survive footer
// actions, nested host dialogs (save set), and dialog re-shows.
//
// Keyboard scope: the host pushes its exclusive "modal" keymap mode while any
// dialog is shown, and the view registers its bindings in a `mode: "modal"`
// layer created inside the dialog component. The layer is disposed when the
// dialog JSX unmounts, so bindings never leak to the background or into the
// nested prompt/confirm dialogs. Escape is bound last-wins: it closes an open
// preview itself and otherwise returns false ("not handled"), letting the
// host's own dialog layer close the picker.
export * from "./controller.ts"
export * from "./commands.ts"
export * from "./view.tsx"
export * from "./flow.ts"
