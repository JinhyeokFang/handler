import type { OsName } from "@handler/shared/os-name";

export interface KeyPress {
  code: string;
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

export interface KeyPlace {
  terminal: boolean;
  typing: boolean;
  chat: boolean;
  selected: boolean;
}

const EVERYWHERE = new Set(["Comma", "Equal", "Minus", "NumpadAdd", "NumpadSubtract", "Backquote"]);
const IN_TERMINAL = new Set(["KeyC", "KeyV", "KeyA", "KeyF"]);
const IN_PAGES = new Set(["KeyA", "KeyV", "KeyZ", "KeyF", "Enter", "NumpadEnter", "Slash"]);
const WITH_SHIFT = new Set(["KeyZ", "KeyK", "Enter", "NumpadEnter"]);

const command = ({ code, key }: KeyPress, also: Partial<KeyPress> = {}): KeyPress => ({ code, key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: true, ...also });

export function commandPress(press: KeyPress, place: KeyPlace, os: OsName): KeyPress | null {
  const { code, ctrlKey, altKey, shiftKey, metaKey } = press;
  if (os === "macos" || metaKey) return null;
  const arrow = code === "ArrowUp" || code === "ArrowDown";
  if (!ctrlKey) return altKey && !shiftKey && place.chat && arrow ? command(press, { altKey: true }) : null;
  if (altKey) {
    if (place.terminal) return shiftKey && code === "KeyC" ? command(press, { altKey: true }) : null;
    return code === "KeyF" ? command(press, { altKey: true }) : null;
  }
  if (EVERYWHERE.has(code)) return command(press, { shiftKey });
  if (shiftKey) {
    if (code === "KeyN") return command(press, { key: "n" });
    if (!place.terminal) return WITH_SHIFT.has(code) ? command(press, { shiftKey: true }) : null;
    if (arrow) return command(press, { altKey: true });
    return IN_TERMINAL.has(code) ? command(press, { key: press.key.toLowerCase() }) : null;
  }
  if (place.terminal) return os === "windows" && (code === "KeyV" || (code === "KeyC" && place.selected)) ? command(press) : null;
  if (IN_PAGES.has(code)) return command(press);
  if (code === "KeyS") return place.chat ? null : command(press);
  if (code === "KeyC" || code === "KeyX") return place.selected || !place.chat ? command(press) : null;
  if (code === "KeyY") return place.chat ? null : command(press, { code: "KeyZ", key: "z", shiftKey: true });
  if (code === "Backspace") return place.typing ? null : command(press);
  return null;
}

export function readAsCommand(event: KeyboardEvent, place: () => KeyPlace, os: OsName): boolean {
  if (os === "macos" || event.getModifierState("AltGraph")) return false;
  const read = commandPress(event, place(), os);
  if (!read) return false;
  for (const name of ["code", "key", "ctrlKey", "altKey", "shiftKey", "metaKey"] as const) Object.defineProperty(event, name, { value: read[name], configurable: true });
  return true;
}
