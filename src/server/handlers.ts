import type { WorkspaceRecord, WorkspaceStore } from "../shared/workspaces.ts"
import type { Bridge, ClaimInput, CompleteInput, OpenTabsInput, OpenTabsResult } from "./bridge.ts"

// ---------------------------------------------------------------------------
// RPC method handlers for the SessionTabs definition. The JSON-Schema
// definition erases payload types, so each handler casts at this boundary;
// tests assert the handler set matches the definition's methods.
// ---------------------------------------------------------------------------

export type RpcCallContext = {
  readonly signal?: AbortSignal
}

export type ServerRpcHandlers = {
  open(input: unknown, context: RpcCallContext): Promise<OpenTabsResult>
  claim(input: unknown): Promise<{ readonly claimed: boolean }>
  complete(input: unknown): Promise<{ readonly accepted: boolean }>
  workspaceList(): Promise<{ readonly workspaces: WorkspaceRecord[] }>
  workspaceSave(input: unknown, context: RpcCallContext): Promise<WorkspaceRecord>
  workspaceRemove(input: unknown, context: RpcCallContext): Promise<{ readonly removed: boolean }>
}

export function createRpcHandlers({ bridge, workspaces }: {
  readonly bridge: Bridge
  readonly workspaces: WorkspaceStore
}): ServerRpcHandlers {
  return {
    open: (input, context) => bridge.open(input as OpenTabsInput, { signal: context.signal }),
    claim: async input => bridge.claim(input as ClaimInput),
    complete: async input => bridge.complete(input as CompleteInput),
    workspaceList: async () => ({ workspaces: await workspaces.list() }),
    workspaceSave: async (input, context) =>
      workspaces.save(input as { name: string; sessionIDs: string[] }, { signal: context.signal }),
    workspaceRemove: async (input, context) => workspaces.remove(input as { name: string }, { signal: context?.signal }),
  }
}
