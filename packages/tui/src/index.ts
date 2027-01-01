import { homedir } from "node:os";
import "@handler/shared";
import type { PastedImage } from "./clipboard.js";
import { setHome } from "@handler/shared/talk/home";

export async function runTui({ clipboard }: { clipboard?: () => Promise<PastedImage | null> } = {}): Promise<{ code: number; message: string | null }> {
  setHome(homedir());
  const { App } = await import("./app.js");
  return await new App({ input: process.stdin, output: process.stdout, env: process.env, ...(clipboard ? { clipboard } : {}) }).run();
}
