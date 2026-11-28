import { validateSessionIDs } from "./sessions.ts"

// ---------------------------------------------------------------------------
// Saved session sets ("workspaces"): durable named lists of session IDs.
// Storage lives with the server plugin; every record is revalidated on read so
// corrupt data degrades to "missing", never to a crash.
// ---------------------------------------------------------------------------

export type WorkspaceRecord = {
  readonly name: string
  readonly sessionIDs: string[]
  readonly createdAt: number
  readonly updatedAt: number
}

export type WorkspaceCollection = {
  workspaces: Record<string, { sessionIDs: string[]; createdAt: number; updatedAt: number }>
}

export type WorkspaceStoreDeps = {
  read(): Promise<unknown>
  write(value: WorkspaceCollection): Promise<void>
  exists(sessionID: string, signal?: AbortSignal): Promise<boolean>
  now?: () => number
}

export type WorkspaceStore = {
  list(): Promise<WorkspaceRecord[]>
  get(name: unknown): Promise<WorkspaceRecord | undefined>
  save(input: { name: unknown; sessionIDs: unknown }, options?: { signal?: AbortSignal }): Promise<WorkspaceRecord>
  remove(input: { name: unknown }): Promise<{ removed: boolean }>
}

export function validateWorkspaceName(name: unknown): string {
  if (typeof name !== "string") throw new Error("Workspace name must be a string.")
  const trimmed = name.trim()
  if (!trimmed) throw new Error("Workspace name cannot be empty.")
  if (trimmed.length > 64) throw new Error("Workspace name must be at most 64 characters.")
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw new Error("Workspace name cannot contain control characters.")
  return trimmed
}

function workspaceTimestamp(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
}

/**
 * Returns the valid records, sorted by most recently updated. Individual
 * corrupt entries are skipped; the next save rewrites clean data.
 */
export function normalizeWorkspaceCollection(value: unknown): WorkspaceRecord[] {
  if (value === undefined || value === null || typeof value !== "object" || Array.isArray(value)) return []
  const list: WorkspaceRecord[] = []
  for (const [name, record] of Object.entries(value)) {
    try {
      if (!record || typeof record !== "object") continue
      const entry = record as Record<string, unknown>
      const sessionIDs = validateSessionIDs(entry.sessionIDs)
      const createdAt = workspaceTimestamp(entry.createdAt)
      const updatedAt = workspaceTimestamp(entry.updatedAt)
      if (createdAt === undefined || updatedAt === undefined) continue
      list.push({ name: validateWorkspaceName(name), sessionIDs, createdAt, updatedAt })
    } catch {
      // Skip the corrupt entry; saving later rewrites the collection without it.
    }
  }
  return list.sort((a, b) => b.updatedAt - a.updatedAt)
}

export function createWorkspaceStore({ read, write, exists, now = () => Date.now() }: WorkspaceStoreDeps): WorkspaceStore {
  async function collection(): Promise<WorkspaceRecord[]> {
    const raw = await read()
    const record = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined
    const map = record?.workspaces !== undefined ? record.workspaces : raw
    return normalizeWorkspaceCollection(map)
  }
  async function persist(list: readonly WorkspaceRecord[]): Promise<void> {
    const map: WorkspaceCollection["workspaces"] = {}
    for (const workspace of list) {
      map[workspace.name] = {
        sessionIDs: workspace.sessionIDs,
        createdAt: workspace.createdAt,
        updatedAt: workspace.updatedAt,
      }
    }
    await write({ workspaces: map })
  }
  return {
    async list() {
      return collection()
    },
    async get(name) {
      const clean = validateWorkspaceName(name)
      return (await collection()).find(workspace => workspace.name === clean)
    },
    async save({ name, sessionIDs }, { signal } = {}) {
      const clean = validateWorkspaceName(name)
      const ids = validateSessionIDs(sessionIDs)
      signal?.throwIfAborted()
      // Refuse to save sessions that do not exist; a saved set must be openable.
      const missing: string[] = []
      for (const id of ids) {
        if (!(await exists(id, signal))) missing.push(id)
      }
      if (missing.length) {
        throw new Error(`Cannot save set "${clean}": ${missing.length} session(s) no longer exist: ${missing.join(", ")}.`)
      }
      signal?.throwIfAborted()
      const list = await collection()
      const previous = list.find(workspace => workspace.name === clean)
      const record: WorkspaceRecord = {
        name: clean,
        sessionIDs: ids,
        createdAt: previous?.createdAt ?? now(),
        updatedAt: now(),
      }
      await persist([...list.filter(workspace => workspace.name !== clean), record])
      return record
    },
    async remove({ name }) {
      const clean = validateWorkspaceName(name)
      const list = await collection()
      if (!list.some(workspace => workspace.name === clean)) return { removed: false }
      await persist(list.filter(workspace => workspace.name !== clean))
      return { removed: true }
    },
  }
}

/**
 * Checks each saved ID against the authoritative server; missing sessions are
 * reported instead of opened, so stale sets degrade gracefully.
 */
export async function resolveExistingSessions({ get, sessionIDs }: {
  readonly get: (sessionID: string) => Promise<unknown>
  readonly sessionIDs: readonly string[]
}): Promise<{ existing: string[]; stale: string[] }> {
  const existing: string[] = []
  const stale: string[] = []
  for (const sessionID of sessionIDs) {
    try {
      await get(sessionID)
      existing.push(sessionID)
    } catch {
      stale.push(sessionID)
    }
  }
  return { existing, stale }
}
