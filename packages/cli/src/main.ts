#!/usr/bin/env node
import { DEFAULT_KEYS, HANDLER_VERSION, HERDR_ENV_PREFIX, HERDR_VERSION, configPath, daemonLogPath, dropEnv, readEnv, setEnv, serverBundleDir } from "@handler/shared";
import { runAgentCommand } from "./agent.js";
import { runApiCommand } from "./api.js";
import { runBrowserCommand } from "./browser.js";
import { launchApp, runAppCommand, updateApp } from "./app.js";
import { CliIoError, err, out, outRaw, readAsset, ReportedError, rustDebugString } from "./common.js";
import { runCompletionCommand } from "./completion.js";
import { runChannelCommand, runConfigCommand } from "./config.js";
import { expandDeclaredOptions, printRequestedHelp } from "./help.js";
import { runImportCommand } from "./import.js";
import { runClaudeSdkCommand } from "./claude-sdk.js";
import { runIntegrationCommand } from "./integration.js";
import { runRemote } from "./remote.js";
import { loadCatalog, parseMachinePrefix, resolveMachine, runMachineCommand, runOnMachine, validateMachineCommand } from "./machine.js";
import { rejectNestedLaunch } from "./nested.js";
import { runNotificationCommand } from "./notification.js";
import { runPaneCommand } from "./pane.js";
import { runPhoneCommand } from "./phone.js";
import { runPluginCommand } from "./plugin.js";
import { pluginCommands, runCommandOfPlugin } from "./plugin-command.js";
import { runServerCommand, runServerForeground } from "./server.js";
import { runSessionCommand, validateSessionName } from "./session.js";
import { runStatusCommand } from "./status.js";
import { runTabCommand } from "./tab.js";
import { runTerminalCommand } from "./terminal.js";
import { noWindowHere } from "@handler/tui/place";
import { runWorkspaceCommand } from "./workspace.js";
import { runWorktreeCommand } from "./worktree.js";

const AGENT_HELP_FOOTER = [
  "Are you an AI? Use these resources ONLY IF your task specifically asks you to:",
  "  Control Handler panes, agents, or workspaces:",
  "    SKIP if a Handler skill is already in your context. Otherwise run: handler --skill",
].join("\n");

class ArgError extends Error {}

function configureSession(args: string[]): string[] {
  if (args[0] === "session" && args[1] === "attach") {
    if (["help", "--help", "-h"].includes(args[2] ?? "")) return args;
    if (args[2] === undefined || args.length !== 3) throw new ArgError("usage: handler session attach <name>");
    applySession(args[2]);
    return [];
  }
  const cleaned: string[] = [];
  let requested: string | null = null;
  for (let i = 0; i < args.length; ) {
    const arg = args[i]!;
    if (arg === "--") {
      cleaned.push(...args.slice(i));
      break;
    }
    if (arg === "--session") {
      const value = args[i + 1];
      if (value === undefined) throw new ArgError("missing value for --session");
      requested = value;
      i += 2;
      continue;
    }
    if (arg.startsWith("--session=")) {
      requested = arg.slice("--session=".length);
      i += 1;
      continue;
    }
    cleaned.push(arg);
    i += 1;
  }
  if (requested !== null) applySession(requested);
  else if (readEnv("SOCKET_PATH") === undefined && readEnv("SESSION") === "default") dropEnv(process.env, "SESSION");
  return cleaned;
}

function applySession(name: string): void {
  if (name === "default") {
    dropEnv(process.env, "SESSION");
  } else {
    const invalid = validateSessionName(name);
    if (invalid !== null) throw new ArgError(invalid);
    setEnv(process.env, "SESSION", name);
  }
  dropEnv(process.env, "SOCKET_PATH");
}

async function printRootHelp(): Promise<void> {
  const added = await pluginCommands();
  out("Handler — terminal workspace manager for AI coding agents");
  out("");
  out("Usage: handler [options]");
  out("       handler --session <name> [options]");
  out("       handler --machine <label-or-id> <command>");
  out("       handler --remote <ssh-target> [--session <name>]");
  out("       handler session attach <name>");
  out("       handler completion zsh");
  out("       handler update [--handoff]");
  out("       handler channel set <stable|preview>");
  out("       handler machine <subcommand> ...");
  out("       handler server stop");
  out("       handler server reload-config");
  out("       handler api <subcommand> ...");
  out("       handler completion <shell>");
  out("       handler config <subcommand> ...");
  out("       handler channel <subcommand> ...");
  out("       handler workspace <subcommand> ...");
  out("       handler worktree <subcommand> ...");
  out("       handler tab <subcommand> ...");
  out("       handler notification <subcommand> ...");
  out("       handler browser <subcommand> ...");
  out("       handler agent <subcommand> ...");
  out("       handler pane <subcommand> ...");
  out("       handler session <subcommand> ...");
  out("       handler integration <subcommand> ...");
  out("       handler import herdr [options]");
  out("       handler phone <on|off|status>");
  for (const { name } of added) out(`       handler ${name} ...`);
  out("");
  out("Common commands:");
  for (const [command, description] of [
    ["handler", "Launch or attach to the persistent session"],
    ["handler status [server|client]", "Show local client and running server status"],
    ["handler update", "Download and install the latest version"],
    ["handler completion zsh", "Generate shell completions for zsh"],
    ["handler server stop", "Stop the running server via the API socket"],
    ["handler channel set <stable|preview>", "Choose the stable or preview update channel"],
    ["handler server reload-config", "Reload config.toml in the running server"],
    ["handler config reset-keys", "Back up config.toml and remove custom keybindings"],
    ["handler channel <subcommand>", "Manage the stable or preview update channel"],
    ["handler machine <subcommand>", "Manage saved SSH machines"],
    ["handler api <subcommand>", "Inspect socket API metadata and live runtime state"],
    ["handler workspace <subcommand>", "Workspace helpers over the socket API"],
    ["handler worktree <subcommand>", "Git worktree helpers over the socket API"],
    ["handler tab <subcommand>", "Tab helpers over the socket API"],
    ["handler notification <subcommand>", "Notification helpers over the socket API"],
    ["handler browser <subcommand>", "Open a web page for a tool inside Handler"],
    ["handler agent <subcommand>", "Agent/terminal helpers over the socket API"],
    ["handler pane <subcommand>", "Pane control helpers over the socket API"],
    ["handler session <subcommand>", "Manage named persistent sessions"],
    ["handler integration <subcommand>", "Manage built-in agent integrations"],
    ["handler claude-sdk <status|install>", "Download the Agent SDK that Claude conversations need"],
    ["handler import herdr", "Choose what to bring over from herdr"],
    ["handler phone <on|off|status>", "Let the herdr phone app use Handler over ssh"],
    ...added.map(({ name, help }) => [`handler ${name}`, help]),
  ])
    out(`  ${command!.padEnd(33)} ${description}`);
  out("");
  out("Advanced commands:");
  out(`  ${"handler server".padEnd(33)} Run as headless server`);
  out("");
  out("Options:");
  out("  --session <name>    Use or create a named persistent session");
  out("  --machine <label-or-id>  Run an API command on a saved SSH machine");
  out("  --remote <target>   Attach through SSH to a remote Handler server");
  out("  --remote-keybindings <local|server>");
  out("                      Keybindings for --remote app attach (default: local)");
  out("  --tui               Open in this terminal instead of the window (always over SSH)");
  out("  --handoff           Opt into live handoff for update or remote attach");
  out("  --default-config    Print default configuration and exit");
  out("  --skill             Print the agent skill file and exit");
  out("  --version, -V       Print version and exit");
  out("  --help, -h          Show this help");
  out("");
  out(`Config: ${configPath()}`);
  out(`Logs:   ${daemonLogPath()}`);
  out("Env:    HANDLER_CONFIG_PATH overrides config file path");
  out("");
  out(AGENT_HELP_FOOTER);
}

const COMMANDS: Record<string, (args: string[]) => Promise<number> | number> = {
  api: runApiCommand,
  app: runAppCommand,
  browser: runBrowserCommand,
  status: runStatusCommand,
  completion: runCompletionCommand,
  completions: runCompletionCommand,
  config: runConfigCommand,
  channel: runChannelCommand,
  machine: runMachineCommand,
  workspace: runWorkspaceCommand,
  worktree: runWorktreeCommand,
  tab: runTabCommand,
  notification: runNotificationCommand,
  agent: runAgentCommand,
  terminal: runTerminalCommand,
  pane: runPaneCommand,
  phone: runPhoneCommand,
  plugin: runPluginCommand,
  import: runImportCommand,
  integration: runIntegrationCommand,
  "claude-sdk": runClaudeSdkCommand,
  session: runSessionCommand,
};

const HERDR_NAMES = ["ENV", "SOCKET_PATH", "SESSION", "CONFIG_PATH", "WORKSPACE_ID", "TAB_ID", "PANE_ID"];
const asHerdr = process.env.HANDLER_AS === "herdr";
delete process.env.HANDLER_AS;
if (asHerdr) {
  for (const name of HERDR_NAMES) {
    const value = process.env[HERDR_ENV_PREFIX + name];
    if (value !== undefined) setEnv(process.env, name, value);
  }
}

const KNOWN_FLAGS = ["--tui", "--session", "--machine", "--remote", "--remote-keybindings", "--version", "-V", "--default-config", "--skill", "--help", "-h"];

function extractRemote(args: string[]): { args: string[]; remote: string | null } {
  const cleaned: string[] = [];
  let remote: string | null = null;
  for (let i = 0; i < args.length; ) {
    const arg = args[i]!;
    if (arg === "--") {
      cleaned.push(...args.slice(i));
      break;
    }
    if (arg === "--remote" || arg === "--remote-keybindings") {
      const value = args[i + 1];
      if (value === undefined) throw new ArgError(`missing value for ${arg}`);
      if (arg === "--remote") remote = value;
      else if (value !== "local" && value !== "server") throw new ArgError(`invalid value for --remote-keybindings: ${value}`);
      i += 2;
      continue;
    }
    if (arg.startsWith("--remote=")) {
      remote = arg.slice("--remote=".length);
      i += 1;
      continue;
    }
    if (arg === "--handoff" && cleaned[0] !== "update") {
      i += 1;
      continue;
    }
    cleaned.push(arg);
    i += 1;
  }
  return { args: cleaned, remote };
}

async function runTerminalScreen(): Promise<number> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    err("handler: no window can open here, and this is not a terminal");
    return 1;
  }
  const { runTui } = await import("@handler/tui");
  const { code, message } = await runTui();
  if (message !== null) err(`handler: ${message}`);
  return code;
}

async function main(raw: string[]): Promise<number> {
  const machine = parseMachinePrefix(raw);
  if (typeof machine === "string") {
    err(`error: ${machine}`);
    return 2;
  }
  if (machine !== null) {
    const invalid = validateMachineCommand(machine.args);
    if (invalid !== null) {
      err(`error: ${invalid}`);
      return 2;
    }
    if (printRequestedHelp(machine.args)) return 0;
    const found = resolveMachine(loadCatalog().ssh, machine.selector);
    if (typeof found === "string") {
      err(`error: ${found}`);
      return 2;
    }
    return runOnMachine(found, machine.args);
  }
  let args: string[];
  let remote: string | null;
  try {
    args = configureSession(raw);
    ({ args, remote } = extractRemote(args));
  } catch (e) {
    if (e instanceof ArgError) {
      err(`error: ${e.message}`);
      err("run 'handler --help' for usage");
      return 2;
    }
    throw e;
  }
  args = expandDeclaredOptions(args);
  const command = args[0];
  if (remote !== null && command !== undefined && !args.some((a) => ["--help", "-h", "--version", "-V", "--default-config", "--skill"].includes(a))) {
    err("error: --remote can only be used with the default launch command");
    err("run 'handler --help' for usage");
    return 2;
  }
  if (command !== undefined && printRequestedHelp(args)) return 0;
  if (command === "update") {
    const rest = args.slice(1);
    if (rest.length === 1 && ["help", "--help", "-h"].includes(rest[0]!)) {
      err("usage: handler update [--handoff]");
      return 0;
    }
    if (rest.some((a) => a !== "--handoff")) {
      err(`unknown option: ${rest.find((a) => a !== "--handoff")}`);
      err("usage: handler update [--handoff]");
      return 2;
    }
    if (serverBundleDir() !== null) return (await import("./service.js")).runServiceCommand(["update"]);
    if (rest.includes("--handoff")) {
      try {
        const app = await updateApp();
        if (app === "done") {
          err("windows handed off to the installed app's version");
          return 0;
        }
        const { upgradeDaemon } = await import("@handler/shared");
        err((await upgradeDaemon()) ? "daemon handed off to this app's version" : "daemon already runs this app's version, or cannot hand off");
        return 0;
      } catch (e) {
        err(`handoff failed: ${(e as Error).message}`);
        return 1;
      }
    }
    err("update failed: Handler has no self-update path; install the new Handler.app instead");
    return 1;
  }
  if (command !== undefined) {
    if (printRequestedHelp(args)) return 0;
    if (command === "server") {
      const code = await runServerCommand(args.slice(1));
      if (code !== null) return code;
      return runServerForeground();
    }
    const handler = COMMANDS[command];
    if (handler) return await handler(args.slice(1));
    const code = command.startsWith("-") ? null : await runCommandOfPlugin(command, args.slice(1));
    if (code !== null) return code;
  }
  if (args.some((a) => a === "--help" || a === "-h")) {
    await printRootHelp();
    return 0;
  }
  if (args.some((a) => a === "--version" || a === "-V")) {
    out(asHerdr ? `herdr ${HERDR_VERSION}` : `handler ${HANDLER_VERSION}`);
    return 0;
  }
  if (args.includes("--default-config")) {
    outRaw(readAsset("default-config.toml").replace('"cmd+1..9"', JSON.stringify(DEFAULT_KEYS.switch_workspace)));
    return 0;
  }
  if (args.includes("--skill")) {
    const names = (await pluginCommands()).map(({ name }) => `handler ${name}\n`).join("");
    outRaw(readAsset("skill.md").replace("handler browser\n", `handler browser\n${names}`));
    return 0;
  }
  for (const arg of args) {
    const name = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
    if (arg.startsWith("-") && !KNOWN_FLAGS.includes(name)) {
      err(`unknown option: ${arg}`);
      err("run 'handler --help' for usage");
      return 2;
    }
    if (!arg.startsWith("-") && !["server", "client", "update", "status", "config", "channel", "machine", "workspace", "worktree", "pane", "session", "integration"].includes(arg)) {
      err(`unknown command: ${arg}`);
      err("run 'handler --help' for usage");
      return 2;
    }
  }
  if (remote !== null) return runRemote(remote);
  if (rejectNestedLaunch()) return 1;
  if (args.includes("--tui") || serverBundleDir() !== null || noWindowHere(process.env)) return runTerminalScreen();
  return launchApp();
}

function exitAfterFlush(code: number): void {
  let pending = 2;
  const done = () => {
    pending -= 1;
    if (pending === 0) process.exit(code);
  };
  process.stdout.write("", done);
  process.stderr.write("", done);
}

main(process.argv.slice(2)).then(
  (code) => exitAfterFlush(code),
  (e: unknown) => {
    if (e instanceof ReportedError) {
      if (e.response) err(JSON.stringify(e.response));
      exitAfterFlush(1);
      return;
    }
    if (e instanceof CliIoError) {
      err(`Error: Custom { kind: ${e.kind}, error: ${rustDebugString(e.message)} }`);
      exitAfterFlush(1);
      return;
    }
    err(`Error: ${(e as Error).message}`);
    exitAfterFlush(1);
  },
);
