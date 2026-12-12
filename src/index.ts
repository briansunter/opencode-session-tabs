import { Plugin } from "@opencode/plugin"
import { SessionTabs } from "./rpc.ts"
import { createBridge } from "./server/bridge.ts"
import type { RequestedEvent } from "./server/bridge.ts"
import { createRpcHandlers } from "./server/handlers.ts"
import { createSessionTool } from "./server/tool.ts"
import { isSessionNotFound } from "./shared/sessions.ts"
import { createWorkspaceStore } from "./shared/workspaces.ts"

export default Plugin.define({
  id: "local.session-tabs",
  async setup(ctx) {
    let emit: (data: RequestedEvent) => Promise<void>
    const bridge = createBridge({
      getSession: (sessionID: string, signal?: AbortSignal) => ctx.session.get({ sessionID }, { signal }),
      emit: data => emit(data),
    })
    // Saved session sets live in plugin storage and are revalidated on every
    // read; corrupt entries degrade to missing instead of failing the plugin.
    const workspaces = createWorkspaceStore({
      read: () => ctx.storage.get("workspaces"),
      write: value => ctx.storage.set("workspaces", value),
      exists: async (sessionID: string, signal?: AbortSignal) => {
        try {
          await ctx.session.get({ sessionID }, { signal })
          return true
        } catch (error) {
          // Only a definite not-found means "missing"; other failures (abort,
          // timeout, storage/location errors) surface as themselves.
          if (isSessionNotFound(error)) return false
          throw error
        }
      },
    })
    const registration = await ctx.rpc.register(SessionTabs, createRpcHandlers({ bridge, workspaces }))
    emit = data => registration.events.emit("requested", data)

    await ctx.tool.transform(editor => {
      editor.add(createSessionTool({
        open: (input, options) => bridge.open(input, options),
        getWorkspace: name => workspaces.get(name),
      }))
    })
    return () => bridge.dispose()
  },
})
