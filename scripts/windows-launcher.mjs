import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { root } from "./node-bundle.mjs";

const COMPILER = join(process.env.SystemRoot ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
const SOURCE = join(root, "packages", "daemon", "shell", "windows", "launcher.cs");

export function buildLauncher(exe) {
  mkdirSync(dirname(exe), { recursive: true });
  execFileSync(COMPILER, ["/nologo", "/target:exe", "/platform:anycpu", "/optimize+", `/out:${exe}`, SOURCE], { stdio: "inherit" });
  return exe;
}

export function placeLauncher(built, exe, { program, script = "", before = "", env = {} }) {
  mkdirSync(dirname(exe), { recursive: true });
  if (built !== exe) copyFileSync(built, exe);
  writeFileSync(exe.replace(/\.exe$/, ".launch"), `${[program, script, before, ...Object.entries(env).map(([name, value]) => `${name}=${value}`)].join("\n")}\n`);
}
