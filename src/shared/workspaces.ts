import { isSessionNotFound, validateSessionIDs } from "./sessions.ts"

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
  /** Serializes read-modify-write cycles. Defaults to a process-wide lock. */
  lock?: WorkspaceLock
}

export type WorkspaceLock = <T>(task: () => Promise<T>) => Promise<T>

/**
 * A FIFO mutex: each task starts after the previous one settles, and a
 * rejection never blocks the queue.
 */
export function createWorkspaceLock(): WorkspaceLock {
  let tail: Promise<unknown> = Promise.resolve()
  return task => {
    const run = tail.then(task, task)
    tail = run.then(() => undefined, () => undefined)
    return run
  }
}

// Every saved set lives under one storage key, so save/remove are
// read-modify-write cycles. The server loads one plugin instance per location
// and they all share the plugin's storage; without a shared lock two
// overlapping writes (two TUIs, the agent tool and a prune) would each rewrite
// the collection from a stale read and silently drop the other's change. The
// lock is kept on globalThis so instances, and module copies loaded across
// plugin reloads, in this process all queue on the same one.
const SHARED_LOCK = Symbol.for("opencode-session-tabs.workspace-lock")
function sharedWorkspaceLock(): WorkspaceLock {
  const holder = globalThis as typeof globalThis & { [SHARED_LOCK]?: WorkspaceLock }
  holder[SHARED_LOCK] ??= createWorkspaceLock()
  return holder[SHARED_LOCK]
}

export type WorkspaceStore = {
  list(): Promise<WorkspaceRecord[]>
  get(name: unknown): Promise<WorkspaceRecord | undefined>
  save(input: { name: unknown; sessionIDs: unknown }, options?: { signal?: AbortSignal }): Promise<WorkspaceRecord>
  remove(input: { name: unknown }, options?: { signal?: AbortSignal }): Promise<{ removed: boolean }>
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

export function createWorkspaceStore({
  read,
  write,
  exists,
  now = () => Date.now(),
  lock = sharedWorkspaceLock(),
}: WorkspaceStoreDeps): WorkspaceStore {
  async function collection(): Promise<WorkspaceRecord[]> {
    const raw = await read()
    const record = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined
    const map = record?.workspaces !== undefined ? record.workspaces : raw
    return normalizeWorkspaceCollection(map)
  }
  async function persist(list: readonly WorkspaceRecord[]): Promise<void> {
    const map: WorkspaceCollection["workspaces"] = {}
    for (const workspace of list) {
      // defineProperty, not assignment: a set named "__proto__" must become an
      // own key rather than a prototype assignment that is dropped on write.
      Object.defineProperty(map, workspace.name, {
        value: {
          sessionIDs: workspace.sessionIDs,
          createdAt: workspace.createdAt,
          updatedAt: workspace.updatedAt,
        },
        enumerable: true,
        writable: true,
        configurable: true,
      })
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
      // Lookup failures other than "not found" reject from `exists` and
      // surface as themselves rather than as missing sessions.
      const present = await Promise.all(ids.map(id => exists(id, signal)))
      const missing = ids.filter((_, index) => !present[index])
      if (missing.length) {
        throw new Error(`Cannot save set "${clean}": ${missing.length} session(s) no longer exist: ${missing.join(", ")}.`)
      }
      signal?.throwIfAborted()
      return lock(async () => {
        // A request cancelled while queued behind another write must not write.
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
      })
    },
    async remove({ name }, { signal } = {}) {
      const clean = validateWorkspaceName(name)
      signal?.throwIfAborted()
      return lock(async () => {
        // A delete the caller gave up on while queued must not happen later.
        signal?.throwIfAborted()
        const list = await collection()
        if (!list.some(workspace => workspace.name === clean)) return { removed: false }
        await persist(list.filter(workspace => workspace.name !== clean))
        return { removed: true }
      })
    },
  }
}

/**
 * Checks each saved ID against the authoritative server, in parallel, keeping
 * the saved order. Only a definite "session not found" marks an ID stale; any
 * other lookup failure (timeout, abort, connection loss) rejects, because
 * reporting a live session as stale would let a prune delete it from the set.
 */
export async function resolveExistingSessions({ get, sessionIDs }: {
  readonly get: (sessionID: string) => Promise<unknown>
  readonly sessionIDs: readonly string[]
}): Promise<{ existing: string[]; stale: string[] }> {
  const found = await Promise.all(sessionIDs.map(async sessionID => {
    try {
      await get(sessionID)
      return true
    } catch (error) {
      if (isSessionNotFound(error)) return false
      throw error
    }
  }))
  return {
    existing: sessionIDs.filter((_, index) => found[index]),
    stale: sessionIDs.filter((_, index) => !found[index]),
  }
}
