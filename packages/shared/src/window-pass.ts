import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { ClientConnection } from "./client.js";

export interface WindowPass {
  window: string;
  key: string;
}

const PASS_WAIT_MS = 5_000;
export const DISPLAY_ENV = ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP", "DBUS_SESSION_BUS_ADDRESS"];
export const STARTUP_ENV = ["XDG_ACTIVATION_TOKEN", "DESKTOP_STARTUP_ID"];

export interface WindowStart {
  opened: boolean;
  pass: WindowPass | null;
}

export function signPass(key: string, side: "daemon" | "window", first: string, second: string): string {
  return createHmac("sha256", Buffer.from(key, "hex")).update(`${side}\0${first}\0${second}`).digest("hex");
}

export function sameProof(given: unknown, wanted: string): boolean {
  return typeof given === "string" && given.length === wanted.length && timingSafeEqual(Buffer.from(given), Buffer.from(wanted));
}

export function newNonce(): string {
  return randomBytes(32).toString("hex");
}

export function windowEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries([...DISPLAY_ENV, ...STARTUP_ENV].flatMap((name) => (env[name] ? [[name, env[name]]] : [])));
}

export function receivePass(): Promise<WindowStart> {
  if (!process.send) return Promise.resolve({ opened: false, pass: null });
  return new Promise((resolve) => {
    const done = (start: WindowStart) => {
      clearTimeout(timer);
      process.off("message", take);
      setImmediate(() => process.connected && process.disconnect());
      resolve(start);
    };
    const take = (message: unknown) => {
      const { window_pass: pass } = message as { window_pass?: WindowPass | null };
      if (pass !== undefined) done({ opened: true, pass });
    };
    const timer = setTimeout(() => done({ opened: true, pass: null }), PASS_WAIT_MS);
    process.on("message", take);
  });
}

export async function proveWindow(connection: ClientConnection, { window, key }: WindowPass): Promise<void> {
  const mine = newNonce();
  const { nonce, proof } = (await connection.request("client.prove", { window, nonce: mine })) as { nonce?: unknown; proof?: unknown };
  if (typeof nonce !== "string" || !sameProof(proof, signPass(key, "daemon", mine, nonce))) throw new Error("this is not the Handler daemon that opened the window");
  await connection.request("client.prove", { window, proof: signPass(key, "window", nonce, mine) });
}
