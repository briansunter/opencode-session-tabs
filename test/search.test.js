import test from "node:test"
import assert from "node:assert/strict"
import { summarizeSessions } from "../src/shared/format.ts"
import { filterSessions } from "../src/shared/search.ts"
import { NOW } from "./helpers/fixtures.js"

test("summaries order by recency, default titles, shorten directories, and mark open tabs", () => {
  const summaries = summarizeSessions(
    [
      { id: "ses_old", title: "Older", location: { directory: "/code/app" }, time: { updated: NOW - 10 } },
      { id: "ses_new", location: { directory: "/code/docs" }, time: { updated: NOW - 1 } },
      { id: "ses_open", title: "Open one", directory: "/code/app", time: { updated: NOW - 5 } },
    ],
    { now: NOW, openIDs: ["ses_open"], formatPath: value => value.replace("/code", "~") },
  )
  assert.deepEqual(summaries.map(summary => summary.id), ["ses_new", "ses_open", "ses_old"])
  assert.equal(summaries[0].title, "Untitled session")
  assert.equal(summaries[0].directory, "~/docs")
  assert.equal(summaries[0].updated, "just now")
  assert.equal(summaries[1].open, true)
  assert.equal(summaries[2].open, false)
})

test("filtering requires every whitespace-separated term across previewable fields", () => {
  const summaries = [
    { id: "ses_a", title: "Fix login", directory: "~/app", preview: "You: oauth token expired" },
    { id: "ses_b", title: "Write docs", directory: "~/docs", preview: "" },
  ]
  assert.deepEqual(filterSessions("login", summaries), [summaries[0]])
  assert.deepEqual(filterSessions("fix  app", summaries), [summaries[0]])
  assert.deepEqual(filterSessions("oauth", summaries), [summaries[0]]) // searches preview text
  assert.deepEqual(filterSessions("ses_b", summaries), [summaries[1]]) // searches IDs
  assert.deepEqual(filterSessions("login docs", summaries), [])
  assert.deepEqual(filterSessions("", summaries), summaries)
  assert.deepEqual(filterSessions(undefined, summaries), summaries)
})
