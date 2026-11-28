import { openInput } from "../rpc.ts"
import type { OpenTabsInput, OpenTabsResult } from "./bridge.ts"

// ---------------------------------------------------------------------------
// The agent-facing `open_session_tabs` tool. Kept as a pure definition factory
// so its input resolution (explicit IDs vs a saved set) is testable without a
// plugin host.
// ---------------------------------------------------------------------------

export type SessionToolContext = {
  readonly sessionID: string
  readonly signal?: AbortSignal
}

export type SessionToolDeps = {
  open(input: OpenTabsInput, options?: { readonly signal?: AbortSignal }): Promise<OpenTabsResult>
  getWorkspace(name: string): Promise<{ readonly sessionIDs: readonly string[] } | undefined>
}

export type SessionToolDefinition = {
  readonly name: string
  readonly description: string
  readonly input: typeof openInput
  execute(input: unknown, context: SessionToolContext): Promise<{ readonly content: string }>
}

export function createSessionTool({ open, getWorkspace }: SessionToolDeps): SessionToolDefinition {
  return {
    name: "open_session_tabs",
    description: "Open 1–20 existing OpenCode sessions as tabs in the TUI containing this session. " +
      "Pass sessionIDs, or workspace to open a named set saved from the TUI session picker. " +
      "Only top-level sessions can be tabs: child (subagent) sessions appear inside their parent's tab and are rejected with the parent ID. " +
      "Does not send prompts, resume execution, create sessions, or close tabs. " +
      "Preserves focus unless focus=true (focuses the last requested tab). " +
      "Requires this plugin in a connected TUI with tabs enabled; waits for confirmation. " +
      "If this session is open in multiple TUIs, the first responding TUI handles the batch.",
    input: openInput,
    async execute(input, context) {
      const request = input as { sessionIDs?: string[]; focus?: boolean; workspace?: string }
      let sessionIDs: readonly string[] | undefined = request.sessionIDs
      if (request.workspace !== undefined) {
        if (sessionIDs !== undefined) throw new Error("Pass either sessionIDs or workspace, not both.")
        const set = await getWorkspace(request.workspace)
        if (!set) {
          throw new Error(`No saved session set named "${request.workspace}". Save sets from the TUI session picker or workspaces command.`)
        }
        sessionIDs = set.sessionIDs
      } else if (sessionIDs === undefined) {
        throw new Error("Provide sessionIDs or a saved workspace name.")
      }
      const result = await open(
        { sessionIDs: [...sessionIDs], originSessionID: context.sessionID, focus: request.focus },
        { signal: context.signal },
      )
      return { content: JSON.stringify(result) }
    },
  }
}
