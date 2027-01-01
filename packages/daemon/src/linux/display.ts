import { execFile } from "node:child_process";
import { DISPLAY_ENV } from "@handler/shared";

const LOOKUP_MS = 2_000;

export type Ask = (file: string, args: string[]) => Promise<string>;

const ask: Ask = (file, args) => new Promise((resolve) => execFile(file, args, { timeout: LOOKUP_MS, encoding: "utf8" }, (error, stdout) => resolve(error ? "" : stdout)));

function pairs(text: string): Record<string, string> {
  return Object.fromEntries(text.split("\n").flatMap((line) => {
    const at = line.indexOf("=");
    return at > 0 && !line.startsWith("$'", at + 1) ? [[line.slice(0, at), line.slice(at + 1)]] : [];
  }));
}

export async function sessionDisplay(uid = process.getuid!(), run: Ask = ask): Promise<Record<string, string> | null> {
  const user = pairs(await run("systemctl", ["--user", "show-environment"]));
  const known = Object.fromEntries(DISPLAY_ENV.flatMap((name) => (user[name] ? [[name, user[name]]] : [])));
  if (known.DISPLAY || known.WAYLAND_DISPLAY) return known;
  const session = pairs(await run("loginctl", ["show-user", String(uid), "--property=Display"])).Display;
  if (!session) return null;
  const { Type, Display } = pairs(await run("loginctl", ["show-session", session, "--property=Type", "--property=Display"]));
  return Type === "x11" && Display ? { DISPLAY: Display, XDG_SESSION_TYPE: Type, DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${uid}/bus` } : null;
}
