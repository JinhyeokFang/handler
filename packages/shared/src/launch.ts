import { execFile, spawn } from "node:child_process";
import { existsSync, fchmodSync, mkdirSync, openSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { dropEnv, envName, readEnv, setEnv } from "./env.js";
import { os } from "./os/index.js";
import { launchPastLogout, outlivesLogout } from "./os/windows-launch.js";
import { daemonLogPath, sessionDataDir } from "./paths.js";
import { requestOnce } from "./client.js";
import { startService } from "./server-service.js";

export const DAEMON_STRIPPED_ENV_KEYS = [
  "CLAUDECODE",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SSE_PORT",
  "CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CODEX_THREAD_ID",
  "OMPCODE",
];

export function daemonEntryPath(): string {
  const bundled = join(dirname(fileURLToPath(import.meta.url)), "daemon.js");
  if (existsSync(bundled)) return bundled;
  const require = createRequire(import.meta.url);
  return require.resolve("@handler/daemon");
}

function electronHelperPath(): string {
  const exe = process.execPath;
  const name = basename(exe);
  const helper = join(dirname(exe), "..", "Frameworks", `${name} Helper.app`, "Contents", "MacOS", `${name} Helper`);
  return existsSync(helper) ? helper : exe;
}

export interface NodeRuntime {
  command: string;
  electronAsNode: boolean;
}

export function nodeRuntime(): NodeRuntime {
  const override = readEnv("NODE");
  if (override) return { command: override, electronAsNode: false };
  if (!process.versions.electron) return { command: process.execPath, electronAsNode: false };
  if (process.env.ELECTRON_RUN_AS_NODE) return { command: process.execPath, electronAsNode: true };
  return { command: electronHelperPath(), electronAsNode: true };
}

export function serverBundleDir(): string | null {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  return existsSync(join(root, "release.json")) ? root : null;
}

export function throughCurrent(path: string): string {
  const shown = path.replace(/([\\/])versions\1[^\\/]+(?=\1resources\1)/, "$1current");
  return existsSync(shown) ? shown : path;
}

export function bundledCliPath(): string | null {
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const root = resources ?? serverBundleDir();
  if (!root) return null;
  const names = os.name === "windows" ? ["handler.exe", os.commandFile] : [os.commandFile];
  const cli = names.map((name) => join(root, "bin", name)).find((each) => existsSync(each));
  return cli ? throughCurrent(cli) : null;
}

const ANSWER_POLL_MS = 25;
const FIRST_START_MS = 60_000;
const AFTER_EXIT_MS = 2_000;
const SHELL_GROWN_KEYS = ["FPATH", "INFOPATH"];
const LOGIN_ENV_KEPT_KEYS = new Set(["HOME", "USER", "LOGNAME", "TMPDIR", "PWD", "OLDPWD", "SHLVL", "_", "TERM", "TERM_PROGRAM", "TERM_PROGRAM_VERSION", "TERM_SESSION_ID", "COLORTERM", "ZDOTDIR", ...DAEMON_STRIPPED_ENV_KEYS]);
let loginEnvironment: Promise<boolean> | null = null;

export function dropOwnTheme(env: NodeJS.ProcessEnv): void {
  if (!readEnv("DARK_MENUS", env)) return;
  dropEnv(env, "DARK_MENUS");
  delete env.GTK_THEME;
}

export function adoptLoginShellEnvironment(timeoutMs = 5_000): Promise<boolean> {
  if (os.name === "windows") return (loginEnvironment ??= Promise.resolve(true));
  loginEnvironment ??= new Promise((resolve) => {
    let shell = process.env.SHELL;
    if (!shell) {
      try {
        shell = userInfo().shell ?? undefined;
      } catch {
        shell = undefined;
      }
    }
    const env = { ...process.env };
    dropOwnTheme(env);
    for (const key of ["ZDOTDIR", ...SHELL_GROWN_KEYS]) delete env[key];
    execFile(shell || "/bin/zsh", ["-ilc", "command env -0"], { env, cwd: process.env.HOME, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" }, (error, stdout) => {
      if (error ? !stdout.endsWith("\0") : !stdout.includes("\0")) {
        console.error(`login shell environment: ${error?.killed ? `no answer within ${timeoutMs / 1000}s` : (error?.message.trim() ?? "no output")}`);
        resolve(false);
        return;
      }
      for (const entry of stdout.split("\0")) {
        const at = entry.indexOf("=");
        if (at <= 0) continue;
        const key = entry.slice(0, at).split("\n").at(-1)!;
        if (LOGIN_ENV_KEPT_KEYS.has(key) || envName(key) !== null || key.startsWith("HERDR_")) continue;
        process.env[key] = entry.slice(at + 1);
      }
      if (!process.env.SHELL && shell) process.env.SHELL = shell;
      resolve(true);
    });
  });
  return loginEnvironment;
}

export async function isDaemonRunning(): Promise<boolean> {
  try {
    await requestOnce("ping");
    return true;
  } catch {
    return false;
  }
}

export function openDaemonLog(): number {
  const log = openSync(daemonLogPath(), "a", 0o600);
  fchmodSync(log, 0o600);
  return log;
}

export function usesFarDaemon(): boolean {
  return !!readEnv("REMOTE");
}

export async function ensureDaemon(timeoutMs = FIRST_START_MS): Promise<void> {
  if (usesFarDaemon()) return;
  if (await isDaemonRunning()) return;
  if (serverBundleDir() !== null && (await startService())) return;
  const adopted = await loginEnvironment;
  mkdirSync(sessionDataDir(), { recursive: true });
  const runtime = nodeRuntime();
  const env = { ...process.env };
  dropOwnTheme(env);
  for (const key of DAEMON_STRIPPED_ENV_KEYS) delete env[key];
  if (runtime.electronAsNode) env.ELECTRON_RUN_AS_NODE = "1";
  else delete env.ELECTRON_RUN_AS_NODE;
  if (adopted) setEnv(env, "LOGIN_ENV", "1");
  const cli = bundledCliPath();
  if (cli) {
    setEnv(env, "BIN_PATH", readEnv("BIN_PATH", env) || cli);
    setEnv(env, "SHELL_BIN", readEnv("SHELL_BIN", env) || dirname(cli));
  }
  let deadline = Date.now() + timeoutMs;
  if (outlivesLogout(env)) launchPastLogout(runtime.command, daemonEntryPath(), env, homedir(), daemonLogPath());
  else {
    const log = openDaemonLog();
    const child = spawn(runtime.command, [daemonEntryPath()], {
      detached: true,
      stdio: ["ignore", log, log],
      env,
      cwd: homedir(),
    });
    child.once("error", () => (deadline = 0));
    child.once("exit", () => (deadline = Math.min(deadline, Date.now() + AFTER_EXIT_MS)));
    child.unref();
  }
  while (Date.now() < deadline) {
    if (await isDaemonRunning()) return;
    await new Promise((resolve) => setTimeout(resolve, ANSWER_POLL_MS));
  }
  throw new Error(`Handler daemon did not start; see ${daemonLogPath()}`);
}

function entryBuildId(entry: string): string | null {
  try {
    const info = statSync(entry);
    return `${info.size}:${Math.floor(info.mtimeMs)}`;
  } catch {
    return null;
  }
}

export async function upgradeDaemon(timeoutMs = 40_000): Promise<boolean> {
  if (usesFarDaemon()) return false;
  const entry = daemonEntryPath();
  const expected = entryBuildId(entry);
  const pong = await requestOnce("ping");
  const capabilities = pong.capabilities as { live_handoff?: boolean } | undefined;
  if (!expected || typeof pong.build !== "string" || pong.build === expected || capabilities?.live_handoff !== true) return false;
  const runtime = nodeRuntime();
  await requestOnce("server.live_handoff", { entry, runtime: runtime.command, electron_as_node: runtime.electronAsNode });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await requestOnce("ping")).build === expected) return true;
    } catch {
      void 0;
    }
    await new Promise((resolve) => setTimeout(resolve, ANSWER_POLL_MS));
  }
  throw new Error(`new Handler daemon did not answer within ${timeoutMs / 1000}s; see ${daemonLogPath()}`);
}
