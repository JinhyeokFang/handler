import { setTimeout as sleep } from "node:timers/promises";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ownHome, environments } from "./own-home.mjs";

export const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
export const tmpRoot = join(root, ".tmp");
export const realHome = homedir();
export const shotRoot = process.env.TEST_SHOTS ?? join(tmpRoot, "shots");
mkdirSync(shotRoot, { recursive: true });

const NAME = /^[a-z0-9][a-z0-9._-]*$/;
const DROP = (key) => key.startsWith("HERDR_") || /^HANDLER?_/.test(key) || key.startsWith("CLAUDE") || key === "CLAUDECODE" || key === "ZDOTDIR";

export function inside(path, dir = tmpRoot) {
  if (!path) return false;
  const child = resolve(path);
  const parent = resolve(dir);
  return child === parent || child.startsWith(parent + sep);
}

function fail(message) {
  console.error(`test stopped: ${message}`);
  process.exit(2);
}

export function cliWrapper(dir) {
  const bin = join(dir, "bin", "handler");
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(bin, `#!/bin/sh\n[ "\${0##*/}" = herdr ] && export HANDLER_AS=herdr || unset HANDLER_AS\nexec node '${join(root, "packages", "cli", "dist", "main.js").replaceAll("'", "'\\''")}' "$@"\n`, { mode: 0o755 });
  mkdirSync(join(dir, "herdr"), { recursive: true });
  rmSync(join(dir, "herdr", "herdr"), { force: true });
  symlinkSync("../bin/handler", join(dir, "herdr", "herdr"));
  return bin;
}

export function packagedApp() {
  const path = join(root, "dist", "Handler.app", "Contents", "MacOS", "Handler");
  return existsSync(path) ? path : null;
}

const BOARD = `import AppKit
let file = URL(fileURLWithPath: CommandLine.arguments[2])
let board = NSPasteboard.general
if CommandLine.arguments[1] == "save" {
  let items = (board.pasteboardItems ?? []).map { item in Dictionary(uniqueKeysWithValues: item.types.compactMap { type in item.data(forType: type).map { (type.rawValue, $0) } }) }
  try! PropertyListSerialization.data(fromPropertyList: items, format: .binary, options: 0).write(to: file)
} else {
  let items = try! PropertyListSerialization.propertyList(from: Data(contentsOf: file), format: nil) as! [[String: Data]]
  board.clearContents()
  board.writeObjects(items.map { entry in
    let item = NSPasteboardItem()
    for (type, data) in entry { item.setData(data, forType: NSPasteboard.PasteboardType(type)) }
    return item
  })
}
`;

export async function borrowClipboard(run) {
  const dir = join(tmpRoot, "clipboard");
  const tool = join(dir, "board");
  const kept = join(dir, "kept.plist");
  const lock = join(dir, "owner");
  mkdirSync(dir, { recursive: true });
  const alive = (pid) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  for (;;) {
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx" });
      break;
    } catch {
      const owner = existsSync(lock) ? Number(readFileSync(lock, "utf8")) : 0;
      if (owner && !alive(owner)) {
        if (existsSync(kept)) execFileSync(tool, ["restore", kept]);
        rmSync(kept, { force: true });
        rmSync(lock, { force: true });
      } else await sleep(300);
    }
  }
  try {
    if (!existsSync(tool)) {
      writeFileSync(`${tool}.swift`, BOARD);
      execFileSync("swiftc", ["-o", tool, `${tool}.swift`]);
    }
    execFileSync(tool, ["save", kept]);
    try {
      return await run();
    } finally {
      execFileSync(tool, ["restore", kept]);
      rmSync(kept, { force: true });
    }
  } finally {
    rmSync(lock, { force: true });
  }
}

export function pasteText(app, text) {
  return borrowClipboard(async () => {
    execFileSync("pbcopy", { input: text });
    if (execFileSync("pbpaste", { encoding: "utf8" }) !== text) throw new Error("not pasted: the clipboard doesn't hold the test text");
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.paste());
    await sleep(400);
  });
}

export const SHOWN = ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"];

function skipOnboarding(dir) {
  const path = join(dir, "config.toml");
  if (existsSync(dir) && !existsSync(path)) writeFileSync(path, "onboarding = false\n");
}

export async function testEnv(name, options = {}) {
  if (!NAME.test(name)) fail(`test name ${name} can only have lowercase letters, digits, and .-_`);
  for (const key of Object.keys(process.env)) if (DROP(key)) delete process.env[key];
  const configDir = join(tmpRoot, name);
  const home = options.home ? resolve(options.home) : join(tmpRoot, `${name}-home`);
  if (!inside(home)) fail(`HOME ${home} is outside ${tmpRoot}`);
  if (options.fresh !== false) rmSync(configDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  if (options.freshHome ?? !options.home) rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  mkdirSync(configDir, { recursive: true });
  mkdirSync(join(home, ".claude", "projects"), { recursive: true });
  process.env.HANDLER_CONFIG_DIR = configDir;
  ownHome(home);
  if (!options.onboarding) skipOnboarding(configDir);
  if (options.zdotdir) process.env.ZDOTDIR = home;
  const bin = cliWrapper(configDir);
  process.env.HANDLER_BIN_PATH = bin;
  const language = options.language === undefined ? "ko" : options.language;
  if (language) process.env.HANDLER_UI_LANGUAGE = language;
  const shared = await import("@handler/shared");
  const problems = [];
  const leaked = Object.keys(process.env).filter((key) => (key.startsWith("HERDR_") || /^HANDLER?_/.test(key)) && key !== "HANDLER_CONFIG_DIR" && key !== "HANDLER_BIN_PATH" && key !== "HANDLER_UI_LANGUAGE");
  if (leaked.length > 0) problems.push(`leftover environment variables ${leaked.join(", ")}`);
  for (const [label, path] of [
    ["HOME", homedir()],
    ["HANDLER_CONFIG_DIR", shared.configDir()],
    ["API socket", shared.apiSocketPath()],
    ["window socket", shared.clientSocketPath()],
    ["session file", shared.sessionPath()],
  ]) {
    if (!inside(path, configDir) && !(label === "HOME" && inside(path))) problems.push(`${label} ${path}`);
  }
  if (problems.length > 0) fail(`points outside ${tmpRoot}: ${problems.join("; ")}`);

  process.env.HANDLER_OPEN_APPROVALS = "1";
  const launched = [];
  const env = {
    root,
    name,
    configDir,
    home,
    bin,
    realHome,
    shared,
    requestOnce: shared.requestOnce,
    work(...parts) {
      const path = join(configDir, ...parts);
      mkdirSync(path, { recursive: true });
      return path;
    },
    seedUsage() {
      const at = Date.now();
      const session = Math.floor(at / 1000) + 3 * 3600;
      const week = Math.floor(at / 1000) + 3 * 86400;
      writeFileSync(join(configDir, "claude-usage.json"), JSON.stringify({ default: { five_hour: { used: 42, resets_at: session, at }, seven_day: { used: 17, resets_at: week, at } } }));
    },
    seedAccount(email = "tester@example.com") {
      const path = join(home, ".claude.json");
      const current = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
      writeFileSync(path, JSON.stringify({ hasCompletedOnboarding: true, ...current, oauthAccount: { emailAddress: email, accountUuid: "00000000-0000-4000-8000-0000000000aa", organizationName: "handler test" } }));
      mkdirSync(join(home, ".claude"), { recursive: true });
      writeFileSync(join(home, ".claude", ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "test-only", refreshToken: "test-only", expiresAt: Date.now() + 86_400_000, scopes: ["user:inference"], subscriptionType: "max" } }), { mode: 0o600 });
    },
    seedSessions(cwd, count = 12) {
      const dir = join(home, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
      mkdirSync(dir, { recursive: true });
      const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
      for (let i = 1; i <= count; i += 1) {
        const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
        const common = { sessionId: id, cwd, version: "2.1.0", gitBranch: "main", isSidechain: false, userType: "external" };
        const lines = [
          { ...common, type: "user", uuid: `${id}-u`, parentUuid: null, timestamp: at(i * 10), origin: { kind: "human" }, message: { role: "user", content: `시험 세션 ${i} 파일을 읽어 줘` } },
          { ...common, type: "assistant", uuid: `${id}-a`, parentUuid: `${id}-u`, timestamp: at(i * 10 - 1), message: { id: `msg_${i}`, type: "message", role: "assistant", model: "claude-fixture", usage: { input_tokens: 10, output_tokens: 12 }, content: [{ type: "text", text: `읽겠습니다 ${i}` }, { type: "tool_use", id: `toolu_${i}`, name: "Read", input: { file_path: "/tmp/fixture.txt" } }] } },
          { ...common, type: "user", uuid: `${id}-r`, parentUuid: `${id}-a`, timestamp: at(i * 10 - 2), message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_${i}`, content: "ok" }] } },
          { ...common, type: "assistant", uuid: `${id}-b`, parentUuid: `${id}-r`, timestamp: at(i * 10 - 3), message: { id: `msg_${i}b`, type: "message", role: "assistant", model: "claude-fixture", usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: "text", text: `다 읽었습니다 ${i}` }] } },
        ];
        writeFileSync(join(dir, `${id}.jsonl`), `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
      }
      return dir;
    },
    async launch(launchOptions = {}) {
      const { _electron } = await import("playwright");
      const target = launchOptions.packaged ? (typeof launchOptions.packaged === "string" ? launchOptions.packaged : packagedApp()) : null;
      if (launchOptions.packaged && !target) fail("dist/Handler.app is missing; run npm run package first");
      const app = await _electron.launch({
        ...(target ? { executablePath: target, args: [`--user-data-dir=${join(configDir, "user-data")}`, ...SHOWN, ...(launchOptions.args ?? [])] } : { args: [`--user-data-dir=${join(configDir, "user-data")}`, ...SHOWN, ...(launchOptions.args ?? []), join(root, "packages", "app")] }),
        env: { ...process.env, ...(launchOptions.env ?? {}) },
        ...(launchOptions.colorScheme !== undefined ? { colorScheme: launchOptions.colorScheme } : {}),
        timeout: launchOptions.timeout ?? 60_000,
      });
      launched.push(app);
      for (const end = Date.now() + 30_000; Date.now() < end; await sleep(100)) {
        if (await shared.requestOnce("ping").then(() => true, () => false)) break;
      }
      return app;
    },
    leftovers() {
      const pids = [];
      for (const [pid, line] of environments()) {
        if (!pid || pid === process.pid) continue;
        if (line.includes(`HANDLER_CONFIG_DIR=${configDir} `) || line.includes(`HOME=${home} `)) pids.push(pid);
      }
      return pids;
    },
    async stop() {
      for (const app of launched.splice(0)) await app.close().catch(() => undefined);
      await shared.requestOnce("server.stop").catch(() => undefined);
      const deadline = Date.now() + 5000;
      let left = env.leftovers();
      while (left.length > 0 && Date.now() < deadline) {
        await new Promise((done) => setTimeout(done, 250));
        left = env.leftovers();
      }
      for (const pid of left) {
        try {
          process.kill(pid, "SIGTERM");
        } catch {}
      }
      return left;
    },
    newest(...paths) {
      return paths.filter((path) => path && existsSync(path)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? null;
    },
    readJson(path) {
      return JSON.parse(readFileSync(path, "utf8"));
    },
  };
  return env;
}

export async function guardedShared() {
  const keepKeys = new Set(["HANDLER_CONFIG_DIR", "HANDLER_BIN_PATH", "HANDLER_STATE_DIR", "HANDLER_SESSION", "HANDLER_UI_LANGUAGE", "HANDLER_OPEN_APPROVALS"]);
  process.env.HANDLER_UI_LANGUAGE ??= "ko";
  process.env.HANDLER_OPEN_APPROVALS = "1";
  for (const key of Object.keys(process.env)) if (key.startsWith("HERDR_") || (/^HANDLER?_/.test(key) && !keepKeys.has(key))) delete process.env[key];
  const shared = await import("@handler/shared");
  const problems = [];
  for (const [label, path] of [
    ["HOME", homedir()],
    ["HANDLER_CONFIG_DIR", process.env.HANDLER_CONFIG_DIR],
    ["API socket", shared.apiSocketPath()],
    ["window socket", shared.clientSocketPath()],
  ]) {
    if (!inside(path)) problems.push(`${label} ${path ?? "(none)"}`);
  }
  if (problems.length > 0) fail(`points outside ${tmpRoot}: ${problems.join("; ")}`);
  skipOnboarding(process.env.HANDLER_CONFIG_DIR);
  return shared;
}
