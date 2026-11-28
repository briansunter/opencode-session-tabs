// Shared test fixtures: a fixed clock, a microtask settle helper, and the
// canonical open request used by tab and bridge tests.
export const NOW = 1_700_000_000_000

export const settle = ms => new Promise(resolve => setTimeout(resolve, ms))

export const openInput = { originSessionID: "ses_origin", sessionIDs: ["ses_one", "ses_two"] }
