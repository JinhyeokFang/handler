import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { root } from "./test-env.mjs";

const COMMAND = join(root, "packages", "daemon", "shell", "bin", "handler.cmd");
const LIMIT_MS = 180_000;

const SHOT = [
  "Add-Type -AssemblyName System.Windows.Forms, System.Drawing",
  "$shown = Start-Process conhost.exe -ArgumentList ('cmd.exe /c \"' + $env:SHOT_SCRIPT + '\"') -PassThru -WindowStyle Maximized",
  "Start-Sleep -Seconds 4",
  "$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds",
  "$image = New-Object System.Drawing.Bitmap $screen.Width, $screen.Height",
  "[System.Drawing.Graphics]::FromImage($image).CopyFromScreen($screen.Location, [System.Drawing.Point]::Empty, $screen.Size)",
  "$image.Save($env:SHOT_FILE)",
  "Stop-Process -Id $shown.Id -Force",
].join("; ");

export function windowsRun(name) {
  const out = join(root, "out", "ci", name);
  const home = mkdtempSync(join(tmpdir(), "handler-win-"));
  const config = join(home, ".config", "handler");
  mkdirSync(config, { recursive: true });
  mkdirSync(out, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(HANDLER?|HERDR)_/.test(key)));
  Object.assign(env, { USERPROFILE: home, HANDLER_CONFIG_DIR: config, HANDLER_UI_LANGUAGE: "ko" });
  const results = [];

  const handler = (...args) => {
    const line = [COMMAND, ...args].map((word) => `"${word}"`).join(" ");
    const { status, stdout, stderr } = spawnSync(process.env.ComSpec, ["/d", "/s", "/c", `"${line}"`], { env, encoding: "utf8", windowsVerbatimArguments: true, timeout: 20_000 });
    if (status !== 0) throw new Error(`handler ${args.join(" ")} → ${status}\n${stdout}\n${stderr}`);
    return stdout;
  };
  const answer = (...args) => JSON.parse(handler(...args)).result;
  const read = (pane) => handler("pane", "read", pane, "--source", "recent", "--lines", "200");
  const shot = (name, title, pane) => {
    const script = join(home, `${name}.cmd`);
    writeFileSync(script, `@echo off\r\nchcp 65001 >nul\r\ntitle ${title}\r\nver\r\necho ^> handler pane read ${pane}\r\ncall "${COMMAND}" pane read ${pane} --source recent --lines 30\r\npause >nul\r\n`);
    console.log(powershell(SHOT, { ...env, SHOT_SCRIPT: script, SHOT_FILE: join(out, `${name}.png`) }));
  };
  const until = async (what, look, timeoutMs = 20_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = await look();
      if (found) return found;
      await sleep(300);
    }
    throw new Error(`did not come: ${what}`);
  };
  const step = async (title, run) => {
    const started = Date.now();
    try {
      await run();
      results.push(`passed ${title} (${Date.now() - started}ms)`);
    } catch (error) {
      results.push(`failed ${title}\n${error.stack}`);
    }
    console.log(results.at(-1));
  };
  const finish = () => {
    for (const file of ["daemon.log", "errors.jsonl"]) if (existsSync(join(config, file))) cpSync(join(config, file), join(out, file));
    if (existsSync(join(config, "daemon.log"))) console.log(readFileSync(join(config, "daemon.log"), "utf8").slice(-6000));
    writeFileSync(join(out, "result.txt"), `${results.join("\n")}\n`);
    console.log(results.join("\n"));
    process.exit(results.some((line) => line.startsWith("failed")) ? 1 : 0);
  };
  setTimeout(() => {
    results.push("failed: not finished within 3 minutes");
    finish();
  }, LIMIT_MS);
  return { out, home, config, env, handler, answer, read, until, step, shot, finish };
}

export function powershell(command, env = {}) {
  return execFileSync("powershell.exe", ["-NoProfile", "-Command", command], { encoding: "utf8", env: { ...process.env, ...env } }).trim();
}
