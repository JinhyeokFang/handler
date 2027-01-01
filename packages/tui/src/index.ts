import { homedir } from "node:os";
import "@handler/shared";
import { setHome } from "@handler/shared/talk/home";

export async function runTui(): Promise<{ code: number; message: string | null }> {
  setHome(homedir());
  const { App } = await import("./app.js");
  return await new App({ input: process.stdin, output: process.stdout, env: process.env }).run();
}
