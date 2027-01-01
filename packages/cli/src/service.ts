import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { apiSocketPath, configDir, daemonLogPath, daemonPidPath, dropEnv, ensureDaemon, HANDLER_VERSION, isDaemonRunning, loadConfig, readEnv, sessionDataDir, setEnv, stateHome, upgradeDaemon } from "@handler/shared";
import { download, fileFor, newestRelease } from "@handler/shared/release";
import { hasUserSystemd, MANAGER_WAIT_MS, SERVICE_UNIT, serviceEnvironment, serviceUnitPath } from "@handler/shared/server-service";
import { err, out } from "./common.js";
import { stopSocket } from "./server.js";
import { listSessions } from "./session.js";

const LABEL = "local.handler.server";
const START_WAIT_MS = 30_000;

export const installedDir = (): string => join(homedir(), ".local", "share", "handler", "server");
const commandLink = (): string => join(homedir(), ".local", "bin", "handler");
const installedCommand = (): string => join(installedDir(), "bin", "handler");
const agentPath = (): string => join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
const bootPath = (): string => join(dirname(installedDir()), `${LABEL}.plist`);
const lingerNote = (): string => join(dirname(installedDir()), "starts-at-boot");
const systemPath = `/Library/LaunchDaemons/${LABEL}.plist`;

export function systemdUnit(command: string, pidFile: string, configDir: string | null): string {
  const quoted = `"${command.replace(/[\\"]/g, "\\$&").replaceAll("%", "%%").replaceAll("$", "$$$$")}"`;
  return `[Unit]
Description=Handler

[Service]
Type=forking
PIDFile=${pidFile.replaceAll("%", "%%")}
${[["HANDLER_SERVICE", "1"], ...(configDir ? [["HANDLER_CONFIG_DIR", configDir]] : [])].map(([name, value]) => serviceEnvironment(name!, value!)).join("\n")}
ExecStart=${quoted} server start
KillMode=process
Restart=on-failure
RestartSec=2
TimeoutStartSec=60
TimeoutStopSec=30

[Install]
WantedBy=default.target
`;
}

const xml = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function launchdJob(command: string, home: string, log: string, userName: string | null, configDir: string | null): string {
  const owner = userName === null ? "" : `  <key>UserName</key>\n  <string>${xml(userName)}</string>\n`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
${owner}  <key>ProgramArguments</key>
  <array>
    <string>${xml(command)}</string>
    <string>server</string>
    <string>start</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${xml(home)}</string>
${configDir ? `    <key>HANDLER_CONFIG_DIR</key>\n    <string>${xml(configDir)}</string>\n` : ""}  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>AbandonProcessGroup</key>
  <true/>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
</dict>
</plist>
`;
}

function runs(command: string, args: string[]): boolean {
  return spawnSync(command, args, { stdio: "ignore" }).status === 0;
}

function must(command: string, args: string[]): void {
  const done = spawnSync(command, args, { encoding: "utf8" });
  if (done.status !== 0) throw new Error(`${command} ${args.join(" ")}: ${done.error?.message ?? (done.stderr.trim() || `exit ${done.status}`)}`);
}

function writeText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export function registeredFolder(text: string): string | null {
  const unit = /^Environment="HANDLER_CONFIG_DIR=(.*)"$/m.exec(text)?.[1];
  if (unit !== undefined) return unit.replaceAll("%%", "%").replace(/\\([\\"])/g, "$1");
  const job = /<key>HANDLER_CONFIG_DIR<\/key>\s*<string>([^<]*)<\/string>/.exec(text)?.[1];
  return job?.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&") ?? null;
}

export function folderOfSocket(socket: string, usual: string): string | null {
  const folder = dirname(socket).replace(/\/sessions\/[^/]+$/, "");
  return folder === usual ? null : folder;
}

function keepRegisteredFolder(): void {
  if (readEnv("CONFIG_DIR")) return;
  const registered = [serviceUnitPath(), systemPath, bootPath(), agentPath()].find((path) => statSync(path, { throwIfNoEntry: false })?.isFile());
  const folder = registered && registeredFolder(readFileSync(registered, "utf8"));
  const socket = readEnv("SOCKET_PATH");
  const chosen = folder || (socket && folderOfSocket(socket, configDir()));
  if (chosen) setEnv(process.env, "CONFIG_DIR", chosen);
}

export function macStart(atBoot: boolean, installed: boolean, prepared: boolean): "running at boot" | "boot" | "login" {
  if (installed) return "running at boot";
  return atBoot || prepared ? "boot" : "login";
}

async function register(atBoot: boolean): Promise<string[]> {
  const configDir = readEnv("CONFIG_DIR") || null;
  if (process.platform === "darwin") {
    const when = macStart(atBoot, existsSync(systemPath), existsSync(bootPath()));
    if (when === "running at boot") {
      rmSync(agentPath(), { force: true });
      return ["Handler starts when this Mac turns on."];
    }
    writeText(agentPath(), launchdJob(installedCommand(), homedir(), daemonLogPath(), null, configDir));
    if (when === "boot") {
      writeText(bootPath(), launchdJob(installedCommand(), homedir(), daemonLogPath(), userInfo().username, configDir));
      return [
        "For now, Handler starts when you log in to this Mac. To start it when this Mac turns on, before anyone logs in, run these as an administrator:",
        `  sudo install -o root -g wheel -m 644 '${bootPath()}' ${systemPath}`,
        `  sudo launchctl bootstrap system ${systemPath}`,
      ];
    }
    return ["Handler starts when you log in to this Mac. To start it before anyone logs in, install again with --at-boot."];
  }
  const { username } = userInfo();
  const lingered = existsSync(`/var/lib/systemd/linger/${username}`);
  const lingering = existsSync("/run/systemd/system") && runs("loginctl", ["enable-linger", username]);
  if (lingering && !lingered) writeText(lingerNote(), "");
  if (!(await hasUserSystemd(lingering ? MANAGER_WAIT_MS : 0))) return [`This computer has no systemd for your account, so Handler does not start by itself. Run this when the computer starts: ${installedCommand()} server start`];
  writeText(serviceUnitPath(), systemdUnit(installedCommand(), daemonPidPath(), configDir));
  must("systemctl", ["--user", "daemon-reload"]);
  must("systemctl", ["--user", "enable", SERVICE_UNIT]);
  return [lingering ? "Handler starts when this computer turns on." : "Handler starts when you log in. To start it when the computer turns on, run: sudo loginctl enable-linger $USER"];
}

async function unregister(stop: boolean): Promise<void> {
  if (existsSync(serviceUnitPath())) {
    const systemd = await hasUserSystemd();
    if (systemd) runs("systemctl", ["--user", "disable", ...(stop ? ["--now"] : []), SERVICE_UNIT]);
    rmSync(serviceUnitPath());
    if (systemd) runs("systemctl", ["--user", "daemon-reload"]);
  }
  for (const path of [agentPath(), bootPath()]) rmSync(path, { force: true });
}

function linkCommand(): string | null {
  const link = commandLink();
  const found = lstatSync(link, { throwIfNoEntry: false });
  if (found && !(found.isSymbolicLink() && readlinkSync(link) === installedCommand())) return `${link} already exists and was left as it is. Handler is at ${installedCommand()}`;
  if (!found) {
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(installedCommand(), link);
  }
  return (process.env.PATH ?? "").split(":").includes(dirname(link)) ? null : `Add ${dirname(link)} to your PATH to run handler.`;
}

function putInPlace(source: string): () => boolean {
  const target = installedDir();
  const before = `${target}.before`;
  const fresh = `${target}.new`;
  mkdirSync(dirname(target), { recursive: true });
  for (const path of [before, fresh]) rmSync(path, { recursive: true, force: true });
  cpSync(source, fresh, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
  if (existsSync(target)) renameSync(target, before);
  renameSync(fresh, target);
  return () => {
    rmSync(target, { recursive: true, force: true });
    if (!existsSync(before)) return false;
    renameSync(before, target);
    return true;
  };
}

function releaseName(folder: string): string {
  const { version, build } = JSON.parse(readFileSync(join(folder, "release.json"), "utf8")) as { version: string; build: string };
  return `${version} (${build})`;
}

async function install(source: string, atBoot: boolean): Promise<void> {
  if (!existsSync(join(source, "release.json"))) throw new Error("run install.sh from an unpacked server bundle");
  const undo = putInPlace(source);
  for (const folder of readEnv("CONFIG_DIR") ? [sessionDataDir()] : [sessionDataDir(), stateHome()]) {
    mkdirSync(folder, { recursive: true });
    chmodSync(folder, 0o700);
  }
  const running = await isDaemonRunning();
  let notes: string[];
  try {
    notes = await register(atBoot);
    if (spawnSync(installedCommand(), ["server", "start", "--replace"], { stdio: "inherit" }).status !== 0) throw new Error(`Handler did not start; see ${daemonLogPath()}`);
  } catch (error) {
    if (undo()) throw new Error(`${(error as Error).message}. The version before it was put back`);
    await unregister(true);
    throw error;
  }
  for (const { name } of (await listSessions()).filter((session) => session.running && !session.default)) {
    if (!runs(installedCommand(), ["--session", name, "server", "start", "--replace"])) notes.push(`Session ${name} could not move to the new version and still runs the one before.`);
  }
  rmSync(`${installedDir()}.before`, { recursive: true, force: true });
  out(`Handler ${releaseName(installedDir())} is ${running ? "updated; running sessions were kept" : "installed and running"}.`);
  const talks = runs(installedCommand(), ["claude-sdk", "status"]) ? null : "For Claude conversations, run this once: handler claude-sdk install";
  for (const line of [linkCommand(), ...notes, talks]) if (line) out(line);
}

function holdsPrograms(sessionDir: string): boolean {
  const path = join(sessionDir, "holder.pid");
  if (!existsSync(path)) return false;
  try {
    return process.kill(Number(readFileSync(path, "utf8")), 0);
  } catch {
    return false;
  }
}

async function uninstall(own: string): Promise<void> {
  if (!existsSync(installedDir())) throw new Error(`Handler is not installed in ${installedDir()}`);
  for (const { name, running, session_dir } of await listSessions()) {
    if (!running && holdsPrograms(session_dir)) must(installedCommand(), ["--session", name, "server", "start"]);
  }
  await unregister(false);
  const link = commandLink();
  if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() && readlinkSync(link) === installedCommand()) rmSync(link);
  rmSync(installedDir(), { recursive: true, force: true });
  out(`Handler is removed. Your settings and sessions are still in ${sessionDataDir()}`);
  if (process.platform === "darwin" && existsSync(systemPath)) out(`Remove the start-up job as an administrator: sudo launchctl bootout system ${systemPath}; sudo rm ${systemPath}`);
  if (existsSync(lingerNote())) {
    rmSync(lingerNote());
    out(`Installing let this account's programs start before anyone logs in. To undo that as well: loginctl disable-linger ${userInfo().username}`);
  }
  const running = (await listSessions()).filter((session) => session.running);
  for (const { name, socket_path: socket } of running.sort((one, other) => Number(one.socket_path === own) - Number(other.socket_path === own))) {
    const failure = await stopSocket(socket, [socket, socket.replace(/\.sock$/, "-client.sock")], `session ${name}`);
    if (failure !== null) throw new Error(failure);
  }
}

export function nothingToUpdate(releases: string): string {
  const why = releases ? `no newer server bundle at ${releases}` : "no address to update from; set releases under [update] in config.toml";
  return `Handler ${HANDLER_VERSION}: ${why}. To update from a bundle you built, unpack it and run its install.sh.`;
}

async function update(): Promise<void> {
  if (!existsSync(join(installedDir(), "release.json"))) throw new Error(`Handler is not installed in ${installedDir()}`);
  const { releases, channel } = loadConfig().config.update;
  const release = releases ? await newestRelease(releases, channel, HANDLER_VERSION) : null;
  const file = release && fileFor(release, "server");
  if (!release || !file) {
    out(nothingToUpdate(releases));
    return;
  }
  const work = mkdtempSync(join(dirname(installedDir()), "update-"));
  try {
    const archive = join(work, file.name);
    await download(file, archive);
    must("tar", ["-xzf", archive, "-C", work]);
    if (spawnSync(join(work, "handler-server", "install.sh"), { stdio: "inherit" }).status !== 0) throw new Error(`could not update to ${release.version}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export async function runServiceCommand([command, ...rest]: string[]): Promise<number> {
  const allowed: Record<string, string | null> = { install: "--at-boot", start: "--replace", uninstall: null, update: null };
  if (command === undefined || !(command in allowed) || rest.some((arg) => arg !== allowed[command])) {
    err("usage: install.sh [--at-boot] | handler server start | handler server uninstall");
    return 2;
  }
  try {
    keepRegisteredFolder();
    const own = apiSocketPath();
    if (command !== "start") for (const name of ["SOCKET_PATH", "SESSION"]) dropEnv(process.env, name);
    if (command === "install") await install(join(import.meta.dirname, "..", ".."), rest.length > 0);
    else if (command === "uninstall") await uninstall(own);
    else if (command === "update") await update();
    else {
      if (rest.length > 0 && (await isDaemonRunning())) await upgradeDaemon();
      await ensureDaemon(START_WAIT_MS);
    }
    return 0;
  } catch (error) {
    err(`error: ${(error as Error).message}`);
    return 1;
  }
}
