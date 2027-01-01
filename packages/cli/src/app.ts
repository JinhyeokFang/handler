import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { appSocketPath, LineReader, os, readEnv, setEnv, socketToReach } from "@handler/shared";
import { err, out, printResponse, sendRequest } from "./common.js";

const program = os.name === "windows" ? "Handler.exe" : "handler-start";

function folderFromExecPath(): string | null {
  const folder = dirname(process.execPath);
  if (!existsSync(join(folder, "resources", "app", "dist", "main.js"))) return null;
  const current = join(folder, "..", "..", "current");
  return basename(dirname(folder)) === "versions" && existsSync(join(current, program)) ? current : folder;
}

function bundleFromExecPath(): string | null {
  if (os.name !== "macos") return folderFromExecPath();
  const marker = "/Contents/";
  const index = process.execPath.indexOf(marker);
  if (index < 0 || !process.execPath.slice(0, index).endsWith(".app")) return null;
  return process.execPath.slice(0, index);
}

export function launchApp(extraEnv: Record<string, string> = {}, newInstance = false): number {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extraEnv };
  delete env.ELECTRON_RUN_AS_NODE;
  const bundle = readEnv("APP_BUNDLE") ?? bundleFromExecPath();
  if (bundle && os.name !== "macos" && existsSync(join(bundle, program))) {
    spawn(join(bundle, program), [], { detached: true, stdio: "ignore", env }).unref();
    return 0;
  }
  if (bundle && existsSync(bundle)) {
    const args = [...(newInstance ? ["-n"] : []), "-a", bundle];
    const passed: Record<string, string | undefined> = { ...extraEnv };
    const session = readEnv("SESSION", env);
    if (session) setEnv(passed, "SESSION", session);
    for (const [key, value] of Object.entries(passed)) if (value) args.push("--env", `${key}=${value}`);
    const result = spawnSync("open", args, { stdio: "inherit", env });
    return result.status ?? 1;
  }
  const require = createRequire(import.meta.url);
  let appDir: string;
  let electron: string;
  try {
    appDir = dirname(require.resolve("@handler/app/package.json"));
    electron = createRequire(join(appDir, "package.json"))("electron") as unknown as string;
  } catch (e) {
    err(`handler: the Handler app is not installed: ${(e as Error).message}`);
    return 1;
  }
  const child = spawn(electron, [appDir], { detached: true, stdio: "ignore", env });
  child.unref();
  return 0;
}

export async function runAppCommand(args: string[]): Promise<number> {
  const usage = "usage: handler app shot [FILE.png]";
  if (args[0] !== "shot" || args.length > 2) {
    err(usage);
    return 2;
  }
  const path = resolve(process.cwd(), args[1] ?? "handler-shot.png");
  if (!path.endsWith(".png")) {
    err("screenshot path must end in .png");
    return 2;
  }
  const response = await sendRequest("cli:app:shot", "app.shot", { path });
  if (response.error !== undefined) return printResponse(response);
  out(String((response.result as { path?: string } | undefined)?.path ?? path));
  return 0;
}

export function updateApp(): Promise<"done" | "same" | "none"> {
  const bundle = readEnv("APP_BUNDLE") ?? bundleFromExecPath();
  return new Promise((resolve, reject) => {
    const socket = connect(socketToReach(appSocketPath()));
    let answered = false;
    const reader = new LineReader((line) => {
      const answer = JSON.parse(line) as { type: string; message?: string };
      answered = true;
      socket.end();
      if (answer.type === "done" || answer.type === "same") resolve(answer.type);
      else reject(new Error(answer.message ?? "the running app refused the update"));
    });
    socket.on("connect", () => socket.write(`${JSON.stringify({ type: "update", bundle })}\n`));
    socket.on("data", (chunk) => reader.push(chunk));
    socket.on("error", (error: NodeJS.ErrnoException) => {
      if (answered) return;
      answered = true;
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") resolve("none");
      else reject(error);
    });
    socket.on("close", () => {
      if (!answered) reject(new Error("the running app closed before the update finished"));
    });
  });
}
