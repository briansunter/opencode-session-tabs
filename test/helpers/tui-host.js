// Minimal TUI plugin context for tab and subscriber tests. Mirrors the host
// surfaces the TUI-side code reads: session sync/get, tabs
// list/open/focus/enabled, router.current(), and toast.show().
export function fakeTuiHost({ enabled = true, failSync, failOpen } = {}) {
  const ids = ["ses_origin"]
  const synced = []
  let focused = "ses_origin"
  const context = {
    data: { session: { sync: async id => { if (id === failSync) throw new Error("Missing session"); synced.push(id) } } },
    ui: {
      tabs: {
        enabled: () => enabled,
        list: () => ids.map(sessionID => ({ sessionID, title: sessionID, active: sessionID === focused })),
        open: id => { if (id === failOpen) return; if (!ids.includes(id)) ids.push(id) },
        focus: id => { focused = id },
      },
      router: { current: () => ({ type: "session", sessionID: "ses_origin" }) },
      toast: { show() {} },
    },
  }
  return { context, ids, synced, focused: () => focused }
}
