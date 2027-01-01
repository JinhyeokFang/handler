import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { configPath, loadConfig } from "./config.js";

const NONINTERACTIVE = ["BatchMode=yes", "NumberOfPasswordPrompts=0", "ConnectTimeout=15", "ConnectionAttempts=1"];
const SEALED = ["-a", "-x", "-k", "-o", "PermitLocalCommand=no", "-o", "ClearAllForwardings=yes"];
const KEEPALIVE = ["ServerAliveInterval=15", "ServerAliveCountMax=4"];

let managedConfig: string | null = null;

const options = (values: string[]) => values.flatMap((value) => ["-o", value]);

function manageSshConfig(): boolean {
  try {
    return loadConfig().config.remote.manage_ssh_config;
  } catch {
    return true;
  }
}

export function managedSshConfigText(includes: string[]): string {
  return [...includes.map((path) => `Include "${path}"`), "Host *", "  ServerAliveInterval 15", "  ServerAliveCountMax 4", ""].join("\n");
}

function managedConfigPath(): string {
  if (managedConfig) return managedConfig;
  const dir = mkdtempSync(join(tmpdir(), "handler-ssh-"));
  const path = join(dir, "config");
  const includes = [join(homedir(), ".ssh", "config"), "/etc/ssh/ssh_config"].filter((file) => existsSync(file));
  writeFileSync(path, managedSshConfigText(includes), { mode: 0o600 });
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  managedConfig = path;
  return path;
}

export const REMOTE_PATH = "$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/.cargo/bin:/Applications/Handler.app/Contents/Resources/bin:$HOME/Applications/Handler.app/Contents/Resources/bin";

export function sshFolder(): string {
  const uid = process.getuid?.() ?? 0;
  const dir = join("/tmp", `hdl-${uid}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o077) !== 0) throw new Error(`unsafe SSH control directory ${dir}`);
  return dir;
}

export function sshControlPath(target: string): string {
  return join(sshFolder(), `${createHash("sha256").update(configPath()).update("\0sealed\0").update(target).digest("hex").slice(0, 24)}-%C`);
}

export interface SshArgOptions {
  interactive?: boolean;
  control?: string;
}

export function sshArgs(target: string, { interactive = false, control }: SshArgOptions = {}, manage: boolean = manageSshConfig()): string[] {
  const args = ["-C", ...SEALED];
  if (!interactive) args.push(...options(NONINTERACTIVE));
  if (!interactive && !manage) args.push(...options(KEEPALIVE));
  if (control) args.push("-S", control, ...options(["ControlMaster=yes", "ControlPersist=no"]));
  if (!manage) return args;
  args.push("-F", managedConfigPath());
  if (!control) args.push("-S", sshControlPath(target), ...options(["ControlMaster=auto", "ControlPersist=600"]));
  return args;
}

export function sshForwardArgs(request: "forward" | "cancel", control: string, forwards: [string, string][], target: string): string[] {
  return ["-F", "/dev/null", "-S", control, "-O", request, ...forwards.flatMap(([here, there]) => ["-L", `${here}:${there}`]), target];
}
