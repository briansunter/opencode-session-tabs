import test from "node:test"
import assert from "node:assert/strict"
import { createWorkspaceLock, createWorkspaceStore, normalizeWorkspaceCollection } from "../src/shared/workspaces.ts"
import { settle } from "./helpers/fixtures.js"

function memoryStorage(initial) {
  let value = initial
  return {
    read: async () => value,
    write: async next => {
      value = next
    },
    snapshot: () => value,
  }
}

const storeDeps = ({ existing = ["ses_a", "ses_b"], storage } = {}) => {
  const memory = storage ?? memoryStorage()
  return {
    memory,
    existsCalls: [],
    store: createWorkspaceStore({
      read: memory.read,
      write: memory.write,
      exists: async id => {
        return existing.includes(id)
      },
    }),
  }
}

test("normalization keeps valid sets, skips corrupt ones, and sorts by recency", () => {
  const list = normalizeWorkspaceCollection({
    fresh: { sessionIDs: ["ses_a"], createdAt: 2, updatedAt: 20 },
    "older set": { sessionIDs: ["ses_b", "ses_b"], createdAt: 1, updatedAt: 10 },
    bad_ids: { sessionIDs: ["nope"], createdAt: 1, updatedAt: 99 },
    bad_time: { sessionIDs: ["ses_c"], createdAt: "x", updatedAt: 99 },
    bad_shape: "not an object",
  })
  assert.deepEqual(list.map(entry => entry.name), ["fresh", "older set"])
  assert.deepEqual(list[1].sessionIDs, ["ses_b"]) // deduplicated
  for (const garbage of [undefined, null, 7, "x", [], [{}]]) {
    assert.deepEqual(normalizeWorkspaceCollection(garbage), [])
  }
})

test("saving validates names and deduplicates bounded session lists", async () => {
  const { store, memory } = storeDeps()
  const record = await store.save({ name: " review ", sessionIDs: ["ses_a", "ses_b", "ses_a"] })
  assert.equal(record.name, "review")
  assert.deepEqual(record.sessionIDs, ["ses_a", "ses_b"])
  const saved = memory.snapshot().workspaces.review
  assert.equal(saved.createdAt, record.createdAt)
  const again = await store.save({ name: "review", sessionIDs: ["ses_b"] })
  assert.equal(again.createdAt, record.createdAt, "overwrites keep createdAt")
  assert.deepEqual((await store.list()).map(entry => entry.name), ["review"])
})

test("saving refuses sessions that do not exist, listing every missing ID", async () => {
  const { store, memory } = storeDeps({ existing: ["ses_a"] })
  await assert.rejects(
    store.save({ name: "broken", sessionIDs: ["ses_a", "ses_x", "ses_y"] }),
    /ses_x, ses_y/,
  )
  assert.equal(memory.snapshot(), undefined, "nothing is persisted on failure")
})

test("get and remove validate names and only remove what exists", async () => {
  const { store, memory } = storeDeps()
  await store.save({ name: "daily", sessionIDs: ["ses_a"] })
  assert.deepEqual((await store.get(" daily ")).sessionIDs, ["ses_a"])
  assert.equal(await store.get("missing"), undefined)
  assert.deepEqual(await store.remove({ name: "missing" }), { removed: false })
  assert.deepEqual(await store.remove({ name: "daily" }), { removed: true })
  assert.deepEqual(await store.list(), [])
  assert.equal(memory.snapshot().workspaces.daily, undefined)
})

test("saving rewrites the collection without corrupt entries", async () => {
  const storage = memoryStorage({ workspaces: { corrupt: { sessionIDs: [] }, fine: { sessionIDs: ["ses_a"], createdAt: 1, updatedAt: 1 } } })
  const { store } = storeDeps({ storage })
  await store.save({ name: "new", sessionIDs: ["ses_b"] })
  const names = Object.keys(storage.snapshot().workspaces)
  assert.deepEqual(names.sort(), ["fine", "new"])
})

test("concurrent saves and removes never drop each other's changes", async () => {
  // Regression: save/remove were unserialized read-modify-write cycles over
  // one storage key, so overlapping writes rewrote the collection from a
  // stale read and lost the other set. Slow storage widens the race window.
  let value
  const storage = {
    read: async () => {
      const snapshot = value
      await settle(5)
      return snapshot
    },
    write: async next => {
      await settle(5)
      value = next
    },
    snapshot: () => value,
  }
  // Two stores sharing one storage, like two location-scoped plugin instances.
  const deps = { read: storage.read, write: storage.write, exists: async () => true }
  const first = createWorkspaceStore(deps)
  const second = createWorkspaceStore(deps)
  await first.save({ name: "keep", sessionIDs: ["ses_k"] })
  await Promise.all([
    first.save({ name: "alpha", sessionIDs: ["ses_a"] }),
    second.save({ name: "beta", sessionIDs: ["ses_b"] }),
    first.save({ name: "gamma", sessionIDs: ["ses_c"] }),
    second.remove({ name: "keep" }),
  ])
  assert.deepEqual(Object.keys(storage.snapshot().workspaces).sort(), ["alpha", "beta", "gamma"])
})

test("the workspace lock runs tasks in order and survives a rejected task", async () => {
  const lock = createWorkspaceLock()
  const order = []
  const slow = lock(async () => {
    await settle(10)
    order.push("slow")
  })
  const failing = lock(async () => {
    order.push("failing")
    throw new Error("boom")
  })
  const after = lock(async () => {
    order.push("after")
    return 7
  })
  await slow
  await assert.rejects(failing, /boom/)
  assert.equal(await after, 7)
  assert.deepEqual(order, ["slow", "failing", "after"])
})

test("lookup failures during save surface as themselves, not as missing sessions", async () => {
  const memory = memoryStorage()
  const store = createWorkspaceStore({
    read: memory.read,
    write: memory.write,
    exists: async id => {
      if (id === "ses_b") throw new Error("connection reset")
      return true
    },
  })
  await assert.rejects(store.save({ name: "net", sessionIDs: ["ses_a", "ses_b"] }), error => {
    assert.equal(error.message, "connection reset")
    return true
  })
  assert.equal(memory.snapshot(), undefined, "nothing is persisted on failure")
})

test("a set named __proto__ is stored as an own key, not dropped", async () => {
  const { store, memory } = storeDeps()
  await store.save({ name: "__proto__", sessionIDs: ["ses_a"] })
  const roundTrip = JSON.parse(JSON.stringify(memory.snapshot()))
  assert.deepEqual(Object.keys(roundTrip.workspaces), ["__proto__"])
  const reread = createWorkspaceStore({ read: async () => roundTrip, write: async () => {}, exists: async () => true })
  assert.deepEqual((await reread.list()).map(set => set.name), ["__proto__"])
})

test("a save cancelled while queued behind another write never writes", async () => {
  const lock = createWorkspaceLock()
  const memory = memoryStorage()
  const deps = { read: memory.read, write: memory.write, exists: async () => true, lock }
  const store = createWorkspaceStore(deps)
  let release
  const blocker = lock(() => new Promise(resolve => { release = resolve }))
  const controller = new AbortController()
  const queued = store.save({ name: "late", sessionIDs: ["ses_a"] }, { signal: controller.signal })
  await settle(1)
  controller.abort()
  release()
  await blocker
  await assert.rejects(queued)
  assert.equal(memory.snapshot(), undefined)
})

test("a remove cancelled while queued behind another write never deletes", async () => {
  const lock = createWorkspaceLock()
  const memory = memoryStorage({ workspaces: { review: { sessionIDs: ["ses_a"], createdAt: 1, updatedAt: 1 } } })
  const store = createWorkspaceStore({ read: memory.read, write: memory.write, exists: async () => true, lock })
  let release
  const blocker = lock(() => new Promise(resolve => { release = resolve }))
  const controller = new AbortController()
  const queued = store.remove({ name: "review" }, { signal: controller.signal })
  await settle(1)
  controller.abort()
  release()
  await blocker
  await assert.rejects(queued)
  assert.deepEqual((await store.list()).map(set => set.name), ["review"])
})
