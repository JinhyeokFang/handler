interface ToolUseResult {
  type?: string;
  file?: { base64?: string };
  originalFile?: string | null;
}

export function withoutCopies(message: unknown): unknown {
  const result = (message as { tool_use_result?: ToolUseResult | null } | null)?.tool_use_result;
  if (!result || typeof result !== "object") return message;
  const image = result.type === "image" && result.file?.base64;
  if (!image && !result.originalFile) return message;
  const { originalFile: _original, ...kept } = result;
  if (image) {
    const { base64: _copy, ...file } = result.file!;
    kept.file = file;
  }
  return { ...(message as object), tool_use_result: kept };
}
