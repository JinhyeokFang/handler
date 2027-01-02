import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { farQuoted as shellQuote, HANDLER_VERSION, machineCatalogPath, readMachineCatalog, REMOTE_PATH, sharesSshConnection, sshArgs, sshProblem, sshProgram, type MachineCatalog, type SavedMachine } from "@handler/shared";
import { tr } from "@handler/shared/i18n";
import { CliIoError, err, expandEqualsArgs, out } from "./common.js";
import { validateSessionName } from "./session.js";

const HELP = `Usage:
  handler machine list [--json]
  handler machine status [<label-or-id>] [--json]
  handler machine reconnect <label-or-id>
  handler machine add <ssh-target> [--label <label>] [--remote-session <name>]
  handler machine rename <profile-id> --label <label>
  handler machine remove <profile-id>
  handler machine enable <profile-id>
  handler machine disable <profile-id>

Add prepares the remote Handler installation and starts its server before saving.
Missing or incompatible installations require approval in an interactive terminal.
Changes apply automatically to open local Handler clients.
Removing or disabling a machine leaves its remote sessions running.
Saved machines contain only a label, SSH target, explicit Handler session, and enabled state.
SSH credentials and key material remain owned by OpenSSH.`;

const MAX_PROFILES = 64;
const MAX_LABEL_BYTES = 128;
const MAX_TARGET_BYTES = 512;

export const REMOTE_COMMAND = `"$(PATH="${REMOTE_PATH}"; command -v handler || command -v herdr || echo "$HOME/.local/bin/handler")"`;

export function loadCatalog(): MachineCatalog {
  try {
    return readMachineCatalog();
  } catch (e) {
    throw new CliIoError((e as Error).message);
  }
}

function storeCatalog(catalog: MachineCatalog): void {
  const path = machineCatalogPath();
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(catalog, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

function generateId(): string {
  return createHash("sha256").update(`${process.pid}:${process.hrtime.bigint()}:${Math.random()}`).digest("hex").slice(0, 32);
}

function validateProfileId(raw: string): string | null {
  return /^[0-9a-f]{32}$/.test(raw) ? null : "endpoint profile id must be 32 lowercase hexadecimal characters";
}

function validateMachine(machine: SavedMachine): string | null {
  const label = machine.label.trim();
  if (label.length === 0) return "SSH endpoint label cannot be empty";
  if (Buffer.byteLength(label) > MAX_LABEL_BYTES || /\p{Cc}/u.test(label)) return `SSH endpoint label must be at most ${MAX_LABEL_BYTES} bytes and contain no control characters`;
  if (Buffer.byteLength(machine.target) > MAX_TARGET_BYTES || /\p{Cc}/u.test(machine.target)) return `SSH target must be at most ${MAX_TARGET_BYTES} bytes and contain no control characters`;
  if (machine.target.trim().length === 0 || machine.target.startsWith("-") || /\s/.test(machine.target)) return `invalid SSH target: ${machine.target}`;
  const authority = machine.target.startsWith("ssh://") ? machine.target.slice(6) : machine.target;
  const at = authority.lastIndexOf("@");
  if (at >= 0 && authority.slice(0, at).includes(":")) return "SSH target must not contain a password";
  return validateSessionName(machine.session);
}

export function resolveMachine(machines: SavedMachine[], selector: string): SavedMachine | string {
  let machine = machines.find((m) => m.id === selector);
  if (!machine) {
    const matches = machines.filter((m) => m.label === selector);
    if (matches.length === 0) return `unknown machine '${selector}'; use \`handler machine list\``;
    if (matches.length > 1) return `machine label '${selector}' is ambiguous; use its profile ID`;
    machine = matches[0]!;
  }
  if (!machine.enabled) return `machine '${selector}' is disabled`;
  return machine;
}

function ssh(target: string, remote: string[], interactive = false): { status: number; stdout: string; stderr: string } {
  const args = [...sshArgs(target, { interactive }), target, "--", ...remote];
  const result = spawnSync(sshProgram(), args, { encoding: "utf8", stdio: interactive ? "inherit" : ["ignore", "pipe", "pipe"] });
  if (result.error) throw new CliIoError(sharesSshConnection() ? result.error.message : sshProblem(result.error.message));
  return { status: result.status ?? 255, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

export function remoteHandlerReady(target: string, { herdr = true } = {}): string | null {
  const probe = ssh(target, ["sh", "-lc", shellQuote(`${REMOTE_COMMAND} --version`)]);
  if (probe.status === 255) return (sharesSshConnection() ? probe.stderr.trim() : sshProblem(probe.stderr)) || `ssh to ${target} failed`;
  if (probe.status !== 0 || (probe.stdout.trim() !== `handler ${HANDLER_VERSION}` && !(herdr && probe.stdout.startsWith("herdr ")))) return "matching Handler is not ready; install or update";
  return null;
}

export function runOnMachine(machine: SavedMachine, args: string[]): number {
  const ready = remoteHandlerReady(machine.target);
  if (ready !== null) throw new CliIoError(`machine '${machine.label}': ${ready}`);
  const command = [REMOTE_COMMAND, ...["--session", machine.session, ...args].map(shellQuote)].join(" ");
  const result = spawnSync(sshProgram(), [...sshArgs(machine.target), machine.target, "--", "sh", "-lc", shellQuote(command)], { stdio: "inherit" });
  if (result.error) throw new CliIoError(`machine '${machine.label}': ${result.error.message}`);
  return result.status ?? 1;
}

const MACHINE_COMMANDS: Record<string, (sub: string, rest: string[]) => boolean> = {
  workspace: () => true,
  worktree: () => true,
  tab: () => true,
  pane: () => true,
  notification: () => true,
  agent: (sub, rest) => sub !== "attach" && !(sub === "explain" && rest.some((a) => a === "--file" || a.startsWith("--file="))),
  api: (sub) => sub === "snapshot",
  status: (sub) => sub === "server",
  plugin: (sub) => ["link", "unlink", "enable", "disable", "list", "action", "log", "logs", "pane"].includes(sub),
  server: (sub) => ["stop", "reload-config", "agent-manifests", "reload-agent-manifests"].includes(sub),
};

export function parseMachinePrefix(args: string[]): { selector: string; args: string[] } | string | null {
  let index = 0;
  let machine: string | null = null;
  let otherPrefix = false;
  while (index < args.length) {
    const arg = args[index]!;
    if (arg === "--machine" || arg.startsWith("--machine=")) {
      if (machine !== null) return "--machine can only be specified once";
      let value: string;
      if (arg.startsWith("--machine=")) value = arg.slice("--machine=".length);
      else {
        index += 1;
        const next = args[index];
        if (next === undefined) return "missing value for --machine";
        value = next;
      }
      if (value.trim().length === 0 || value.startsWith("-")) return "--machine requires a saved machine label or profile ID";
      machine = value;
    } else if (arg.startsWith("-") && arg !== "--") {
      otherPrefix = true;
      if (["--session", "--remote", "--remote-keybindings"].includes(arg)) index += 1;
    } else break;
    index += 1;
  }
  if (machine === null) return null;
  if (otherPrefix) return "--machine cannot be combined with other launch options; it uses the saved machine's session";
  if (index >= args.length || args[index] === "--") return "usage: handler --machine <label-or-id> <command>";
  return { selector: machine, args: args.slice(index) };
}

export function validateMachineCommand(args: string[]): string | null {
  const command = args[0] ?? "";
  const sub = args[1] ?? "";
  const check = MACHINE_COMMANDS[command];
  return check && check(sub, args.slice(2)) ? null : `\`${command} ${sub}\` is not an API-backed machine command; --machine does not run local management commands or attach a TUI`;
}

function defaultLabel(target: string, session: string): string {
  const url = target.startsWith("ssh://") ? target.slice(6).replace(/\/+$/, "") : null;
  const authority = url ?? target;
  const at = authority.lastIndexOf("@");
  let host = at >= 0 ? authority.slice(at + 1) : authority;
  if (url !== null) host = host.startsWith("[") ? (host.slice(1).split("]")[0] ?? host) : host.split(":")[0]!;
  return session === "default" ? host : `${host}/${session}`;
}

function profileArg(args: string[], usage: string): string | null {
  if (args.length !== 1) {
    err(usage);
    return null;
  }
  const invalid = validateProfileId(args[0]!);
  if (invalid !== null) {
    err(`error: ${invalid}`);
    return null;
  }
  return args[0]!;
}

export function runMachineCommand(args: string[]): number {
  const rest = args.slice(1);
  switch (args[0]) {
    case "list": {
      if (!(rest.length === 0 || (rest.length === 1 && rest[0] === "--json"))) {
        err("usage: handler machine list [--json]");
        return 2;
      }
      const catalog = loadCatalog();
      const rows = catalog.ssh.map((m) => ({ id: m.id, label: m.label, target: m.target, session: m.session, enabled: m.enabled, selected: catalog.selected_profile === m.id }));
      if (rest.length === 1) {
        out(JSON.stringify(rows, null, 2));
        return 0;
      }
      if (rows.length === 0) {
        out("No saved SSH machines.");
        return 0;
      }
      for (const row of rows) out(`${row.id}\t${row.label}\t${row.target}\t${row.session}\t${row.enabled ? "enabled" : "disabled"}`);
      return 0;
    }
    case "status": {
      let json = false;
      let selector: string | null = null;
      for (const arg of rest) {
        if (arg === "--json" && !json) json = true;
        else if (!arg.startsWith("-") && selector === null) selector = arg;
        else {
          err("usage: handler machine status [<label-or-id>] [--json]");
          return 2;
        }
      }
      const catalog = loadCatalog();
      let machines = catalog.ssh;
      if (selector !== null) {
        const found = resolveMachine(catalog.ssh, selector);
        if (typeof found === "string") {
          err(found);
          return 2;
        }
        machines = [found];
      }
      const rows = machines.map((m) => {
        if (!m.enabled) return { id: m.id, label: m.label, status: "disabled", error: null as string | null };
        const problem = remoteHandlerReady(m.target);
        if (problem === null) return { id: m.id, label: m.label, status: "reachable", error: null };
        const auth = /permission denied|host key verification failed|authentication/i.test(problem);
        return { id: m.id, label: m.label, status: auth ? "auth required" : "error", error: problem };
      });
      if (json) out(JSON.stringify(rows, null, 2));
      else {
        for (const row of rows) {
          out(`${row.id}\t${row.label}\t${row.status}`);
          if (row.error !== null) out(`  ${row.error.replace(/\p{Cc}/gu, (sign) => JSON.stringify(sign).slice(1, -1))}`);
        }
        if (rows.length === 0) out("No saved SSH machines.");
      }
      return rows.some((r) => r.error !== null) ? 1 : 0;
    }
    case "reconnect": {
      if (rest.length !== 1) {
        err("usage: handler machine reconnect <label-or-id>");
        return 2;
      }
      const found = resolveMachine(loadCatalog().ssh, rest[0]!);
      if (typeof found === "string") {
        err(found);
        return 2;
      }
      if (!process.stdin.isTTY) {
        err("reconnect requires an interactive terminal; use handler machine status for noninteractive checks");
        return 2;
      }
      if (!sharesSshConnection()) err(tr("app.ssh_keys_only"));
      if (ssh(found.target, ["true"], true).status !== 0) {
        err("SSH authentication failed; the saved machine was not changed.");
        return 1;
      }
      const problem = remoteHandlerReady(found.target);
      if (problem !== null) throw new CliIoError(problem);
      out(`Machine ${found.id} is reachable. Open Handler clients retry within 30 seconds.`);
      return 0;
    }
    case "add":
      return machineAdd(rest);
    case "rename": {
      const parsed = expandEqualsArgs(rest, ["--label"]);
      if (parsed.length !== 3 || parsed[1] !== "--label") {
        err("usage: handler machine rename <profile-id> --label <label>");
        return 2;
      }
      const invalid = validateProfileId(parsed[0]!);
      if (invalid !== null) {
        err(`error: ${invalid}`);
        return 2;
      }
      const catalog = loadCatalog();
      const machine = catalog.ssh.find((m) => m.id === parsed[0]);
      if (!machine) {
        err(`machine profile ${parsed[0]} was not found`);
        return 1;
      }
      const renamed = { ...machine, label: parsed[2]! };
      const problem = validateMachine(renamed);
      if (problem !== null) {
        err(`error: ${problem}`);
        return 2;
      }
      catalog.ssh = catalog.ssh.map((m) => (m.id === machine.id ? renamed : m));
      storeCatalog(catalog);
      out(`Renamed SSH machine ${machine.id}.`);
      return 0;
    }
    case "remove": {
      const id = profileArg(rest, "usage: handler machine remove <profile-id>");
      if (id === null) return 2;
      const catalog = loadCatalog();
      if (!catalog.ssh.some((m) => m.id === id)) {
        err(`machine profile ${id} was not found`);
        return 1;
      }
      catalog.ssh = catalog.ssh.filter((m) => m.id !== id);
      if (catalog.selected_profile === id) catalog.selected_profile = null;
      storeCatalog(catalog);
      out(`Removed SSH machine ${id}.`);
      return 0;
    }
    case "enable":
    case "disable": {
      const id = profileArg(rest, `usage: handler machine ${args[0]} <profile-id>`);
      if (id === null) return 2;
      const catalog = loadCatalog();
      const machine = catalog.ssh.find((m) => m.id === id);
      if (!machine) {
        err(`machine profile ${id} was not found`);
        return 1;
      }
      machine.enabled = args[0] === "enable";
      if (!machine.enabled && catalog.selected_profile === id) catalog.selected_profile = null;
      storeCatalog(catalog);
      out(`${machine.enabled ? "Enabled" : "Disabled"} SSH machine ${id}.`);
      return 0;
    }
    case "help":
    case "--help":
    case "-h":
      out(HELP);
      return 0;
    default:
      err(HELP);
      return 2;
  }
}

function machineAdd(raw: string[]): number {
  const args = expandEqualsArgs(raw, ["--label", "--remote-session"]);
  let target: string | null = null;
  let label: string | null = null;
  let session: string | null = null;
  for (let i = 0; i < args.length; ) {
    const arg = args[i]!;
    if (arg === "--label" || arg === "--remote-session") {
      const value = args[i + 1];
      if (value === undefined) {
        err(`missing value for ${arg}`);
        return 2;
      }
      if (arg === "--label") {
        if (label !== null) {
          err("--label can only be specified once");
          return 2;
        }
        label = value;
      } else {
        if (session !== null) {
          err("--remote-session can only be specified once");
          return 2;
        }
        session = value;
      }
      i += 2;
    } else if (!arg.startsWith("-") && target === null) {
      target = arg;
      i += 1;
    } else {
      err(`unknown machine add option: ${arg}`);
      return 2;
    }
  }
  if (target === null) {
    err("usage: handler machine add <ssh-target> [--label <label>] [--remote-session <name>]");
    return 2;
  }
  const sessionName = session ?? "default";
  const labelIsDefault = label === null;
  const finalLabel = label ?? defaultLabel(target, sessionName);
  const catalog = loadCatalog();
  if (labelIsDefault) {
    if (Buffer.byteLength(finalLabel) > MAX_LABEL_BYTES) {
      err(`error: default machine name '${finalLabel}' is longer than ${MAX_LABEL_BYTES} bytes; pass --label to choose a name`);
      return 2;
    }
    if (catalog.ssh.some((m) => m.label === finalLabel)) {
      err(`error: a machine named '${finalLabel}' already exists; pass --label to choose another name`);
      return 2;
    }
  }
  if (catalog.ssh.length >= MAX_PROFILES) {
    err(`error: at most ${MAX_PROFILES} SSH endpoints can be saved`);
    return 2;
  }
  const machine: SavedMachine = { id: generateId(), label: finalLabel, target, session: sessionName, enabled: true };
  const problem = validateMachine(machine);
  if (problem !== null) {
    err(`error: ${problem}`);
    return 2;
  }
  const ready = remoteHandlerReady(target);
  if (ready !== null) {
    err(`error: ${ready}; machine was not saved`);
    return 1;
  }
  const start = ssh(target, ["sh", "-lc", shellQuote(`${REMOTE_COMMAND} --session ${shellQuote(sessionName)} server >/dev/null 2>&1 &`)]);
  if (start.status !== 0) {
    err(`error: ${start.stderr.trim() || "remote server did not start"}; machine was not saved`);
    return 1;
  }
  const fresh = loadCatalog();
  fresh.ssh.push(machine);
  storeCatalog(fresh);
  out(`Saved SSH machine ${machine.id}. Remote server is ready.`);
  out("Open Handler clients connect automatically.");
  return 0;
}
