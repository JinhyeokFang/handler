import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { fileName, matchFiles, os, type FileName } from "@handler/shared";
import { findClaudeExecutable } from "../agent/runtime/executable.js";
import { ApiFailure } from "../state.js";
import { str, type Params } from "./host.js";

const MOST = 2000;
const MOST_WALKED = 200_000;
const SKIPPED = new Set([".git", "node_modules"]);
const THREADS = "4";
const ARGS = ["--no-config", "--no-messages", "--files", "--hidden", "-j", THREADS, "-g", "!.git", "-g", "!node_modules"];

let current: AbortController | null = null;

export async function walk(root: string, signal: AbortSignal, onPath: (path: string) => void): Promise<void> {
  const folders = [""];
  let left = MOST_WALKED;
  for (let folder = folders.pop(); folder !== undefined && left > 0 && !signal.aborted; folder = folders.pop()) {
    for (const entry of await readdir(join(root, folder), { withFileTypes: true }).catch(() => [])) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name)) folders.push(path);
      } else if ((left -= 1) >= 0) onPath(path);
    }
  }
}

async function eachPath(root: string, signal: AbortSignal, onPath: (path: string) => void): Promise<void> {
  const claude = findClaudeExecutable();
  if (!claude) return walk(root, signal, onPath);
  const child = spawn(realpathSync(claude), ARGS, { cwd: root, argv0: "rg", stdio: ["ignore", "pipe", "ignore"], signal });
  let answered = false;
  const ended = new Promise<number | null>((done) => {
    child.once("error", () => done(null));
    child.once("close", (code) => done(code));
  });
  child.stdout.setEncoding("utf8");
  let rest = "";
  child.stdout.on("data", (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop()!;
    answered ||= lines.length > 0;
    lines.forEach(onPath);
  });
  if ((await ended) !== 0 && !answered && !signal.aborted && os.name === "windows") await walk(root, signal, onPath);
}

export async function fsFind(params: Params) {
  const root = resolve(str(params, "root"));
  const words = Array.isArray(params.words) ? params.words.filter((word): word is string => typeof word === "string" && word !== "").map((word) => word.normalize("NFC").toLowerCase()) : [];
  if (words.length === 0) throw new ApiFailure("invalid_params", "missing words");
  current?.abort();
  const controller = new AbortController();
  current = controller;
  const found: FileName[] = [];
  await eachPath(root, controller.signal, (each) => {
    const file = fileName(sep === "/" ? each : each.replaceAll(sep, "/"));
    if (words.every((word) => file.whole.includes(word))) found.push(file);
  });
  if (current === controller) current = null;
  return { type: "ext_fs_find", root, files: controller.signal.aborted ? [] : matchFiles(found, words).slice(0, MOST), cancelled: controller.signal.aborted };
}
