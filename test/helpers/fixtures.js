// Shared test fixtures: a fixed clock, a microtask settle helper, and the
// canonical open request used by tab and bridge tests.
export const NOW = 1_700_000_000_000

export const settle = ms => new Promise(resolve => setTimeout(resolve, ms))

// The rejection the OpenCode client produces for a missing session: the
// server's 404 body, a plain tagged object (not an Error instance).
export const sessionNotFound = sessionID => ({
  _tag: "SessionNotFoundError",
  sessionID,
  message: `Session not found: ${sessionID}`,
})

export const openInput = { originSessionID: "ses_origin", sessionIDs: ["ses_one", "ses_two"] }
