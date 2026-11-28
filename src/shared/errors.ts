// ---------------------------------------------------------------------------
// Error rendering. Rejections that cross an RPC boundary arrive as plain
// objects (e.g. { _tag: "RpcError", type, message, data }), not Error
// instances, so String(error) renders "[object Object]". Extract only
// known-safe string fields; the rest of the object is never serialized —
// an RpcError's `data` payload can carry request contents that must not
// be dumped into a toast or dialog.
// ---------------------------------------------------------------------------
export function errorMessage(error: unknown): string {
  if (typeof error === "string") return error.trim() || "Unknown error."
  if (error !== null && typeof error === "object") {
    const record = error as Record<string, unknown>
    const message = typeof record.message === "string" ? record.message.trim() : ""
    if (message) return message
    const tag = ["_tag", "type", "code"].find(
      field => typeof record[field] === "string" && (record[field] as string).trim(),
    )
    return tag ? `${(record[tag] as string).trim()} (no message).` : "Unknown error."
  }
  if (error === undefined || error === null) return "Unknown error."
  return String(error) || "Unknown error."
}
