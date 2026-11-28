// Local directory plugins are loaded from the checkout root: the host probes
// index.ts and tui.ts before consulting package.json exports. Keep these shims
// so a symlinked checkout loads exactly like the published package, whose
// entrypoints live under src/.
export { default } from "./src/index.ts"
