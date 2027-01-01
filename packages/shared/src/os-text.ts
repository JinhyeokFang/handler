import { osName, type OsName } from "./os-name.js";

const SIGN_WORDS: Record<string, string> = { "⌃": "Ctrl", "⌘": "Ctrl", "⌥": "Alt", "⇧": "Shift", "⌫": "Backspace", "⌦": "Delete" };
const SIGN_ORDER = ["Ctrl", "Alt", "Shift"];
const OTHER_KEYS: Record<string, string> = { "⌘0": "Alt+0", "⌥⌘↑": "Alt+↑", "⌥⌘↓": "Alt+↓" };
const SIGNED = /([⌃⌥⇧⌘]+)(-(?=[a-z])|Enter|Tab|Esc|Space|[↑↓←→⌫⌦]|[\x21-\x7e])?|[⌫⌦]/g;

export function keySigns(text: string, os: OsName = osName): string {
  if (os === "macos") return text;
  return text.replace(SIGNED, (whole: string, mods: string | undefined, key: string | undefined) => {
    if (!mods) return SIGN_WORDS[whole]!;
    if (OTHER_KEYS[whole]) return OTHER_KEYS[whole];
    const words = SIGN_ORDER.filter((word) => [...mods].some((sign) => SIGN_WORDS[sign] === word)).join("+");
    if (!key || key === "-") return `${words}${key ?? ""}`;
    return `${words}+${SIGN_WORDS[key] ?? key}`;
  });
}

export function messagesFor(messages: Record<string, string>, os: OsName = osName): Record<string, string> {
  const shared: Record<string, string> = {};
  const own: Record<string, string> = {};
  for (const [key, message] of Object.entries(messages)) {
    const [name, system] = key.split("@") as [string, string | undefined];
    if (!system) shared[name] = keySigns(message, os);
    else if (system === os || (system === "other" && os !== "macos" && !(`${name}@${os}` in messages))) own[name] = message;
  }
  return { ...shared, ...own };
}
