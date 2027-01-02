import type { Input } from "electron";

export function isSafeKey(input: Pick<Input, "type" | "code" | "shift" | "alt" | "meta" | "control">, mac: boolean): boolean {
  return input.type === "keyDown" && input.code === "KeyP" && input.shift && input.alt && (mac ? input.meta && !input.control : input.control && !input.meta);
}
