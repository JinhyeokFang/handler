import { spawnSync } from "node:child_process";
import { accessSync, chmodSync, constants, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { os } from "@handler/shared";
import { ApiFailure } from "../state.js";
import { windowsHook, windowsHookCommand, windowsHookName, withPipeName } from "../windows/agent-hook.js";
import { BUNDLED_CLAUDE_HOOK } from "./bundled.js";
import { INTEGRATION_ASSETS } from "./bundled-integrations.js";
import {
  addEntry,
  addGroup,
  addPlugin,
  checkConfig,
  checkPluginList,
  codexConfig,
  dropEntries,
  dropGroup,
  dropPlugin,
  hasPlugin,
  hermesPlugin,
  hookCommand,
  hooksOf,
  IntegrationError,
  objectAt,
  quoted,
  readJson,
  withKimi,
  withoutKimi,
  writeConfig,
  writeJson,
  type Json,
} from "./integration-edit.js";

const hookName = (name: string) => (os.name === "windows" ? windowsHookName(name) : name);
const STATE_HOOK = hookName("handler-agent-state.sh");
const SESSION_HOOK = hookName("handler-agent-session.sh");
const SESSION_START_MATCHER = "^(startup|resume|clear|compact|fork)$";
const KIMI_MIN_VERSION = "0.14.0";
const OPENCODE_TUI = "./handler-tui-session.js";
const OPENCODE_CLI = "./handler-opencode";
const HOOK_ACTIONS = ["session", "working", "blocked", "idle", "release"];

interface Target {
  target: string;
  label: string;
  commands: string[];
  version: number;
  path(): string;
  install(): string[];
  uninstall(): string[];
  sound?(path: string): boolean;
  hidden?: boolean;
}

function expanded(path: string): string {
  return path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path;
}

function folder(variable: string | null, ...fallback: string[]): string {
  const set = variable === null ? undefined : process.env[variable];
  return set ? expanded(set) : join(homedir(), ...fallback);
}

const piDir = () => join(folder("PI_CODING_AGENT_DIR", ".pi", "agent"), "extensions");
const ompDir = () => (process.env.PI_CODING_AGENT_DIR ? piDir() : join(homedir(), process.env.PI_CONFIG_DIR || ".omp", "agent", "extensions"));
const claudeDir = () => folder("CLAUDE_CONFIG_DIR", ".claude");
const codexDir = () => folder("CODEX_HOME", ".codex");
const devinDir = () => (os.name === "windows" && process.env.APPDATA ? join(process.env.APPDATA, "devin") : process.env.XDG_CONFIG_HOME ? join(expanded(process.env.XDG_CONFIG_HOME), "devin") : join(homedir(), ".config", "devin"));
const opencodeDir = () => join(homedir(), ".config", "opencode");
const opencodeState = () => (process.env.XDG_STATE_HOME ? join(expanded(process.env.XDG_STATE_HOME), "opencode") : join(homedir(), ".local", "state", "opencode"));
const kiloDir = () => join(homedir(), ".config", "kilo");
const hermesDir = () => folder("HERMES_HOME", ".hermes");
const grokDir = () => (process.env.GROK_CONFIG_DIR ? expanded(process.env.GROK_CONFIG_DIR) : folder("GROK_HOME", ".grok"));

function isDir(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

function needDir(dir: string, what: string, first: string): void {
  if (!isDir(dir)) throw new IntegrationError(`${what} not found at ${dir}. install ${first} first`);
}

function put(path: string, asset: keyof typeof INTEGRATION_ASSETS | "claude", executable = false): void {
  mkdirSync(dirname(path), { recursive: true });
  if (path.endsWith(".ps1")) writeFileSync(path, windowsHook(asset.split("/")[0]!));
  else {
    const text = asset === "claude" ? BUNDLED_CLAUDE_HOOK : INTEGRATION_ASSETS[asset];
    writeFileSync(path, os.name === "windows" ? withPipeName(text) : text);
  }
  if (executable) chmodSync(path, 0o755);
}

function remove(path: string): boolean {
  const there = existsSync(path);
  rmSync(path, { recursive: true, force: true });
  return there;
}

const said = (done: boolean, yes: string, no: string): string => (done ? yes : no);

function dropActions(hooks: Json, path: string, events: string[]): boolean {
  let removed = false;
  for (const event of events) for (const action of HOOK_ACTIONS) if (dropGroup(hooks, event, hookCommand(path, action))) removed = true;
  return removed;
}

interface GroupHooks {
  label: string;
  dir: () => string;
  missing: string;
  first: string;
  hook: string;
  asset: keyof typeof INTEGRATION_ASSETS;
  file: string;
  name: string;
  events: string[];
  old: string[];
  timeout: number;
  matcher: string | null;
  installed: string;
}

function groupHooks(rule: GroupHooks): Pick<Target, "path" | "install" | "uninstall"> {
  const hookPath = () => join(rule.dir(), rule.hook);
  const settingsPath = () => join(rule.dir(), rule.file);
  return {
    path: hookPath,
    install() {
      const settings = settingsPath();
      checkConfig(settings);
      needDir(rule.dir(), rule.missing, rule.first);
      put(hookPath(), rule.asset, true);
      const root = objectAt(readJson(settings, {}), settings, rule.name);
      const hooks = hooksOf(root, settings, rule.name, true)!;
      dropActions(hooks, hookPath(), [...rule.old, ...rule.events]);
      for (const event of rule.events) addGroup(hooks, event, hookCommand(hookPath(), "session"), rule.timeout, rule.matcher);
      writeJson(settings, root);
      return [`installed ${rule.label} integration hook to ${hookPath()}`, `ensured ${rule.label} ${rule.installed} at ${settings}`];
    },
    uninstall() {
      const settings = settingsPath();
      checkConfig(settings);
      let updated = false;
      if (existsSync(settings)) {
        const root = objectAt(readJson(settings, {}), settings, rule.name);
        const hooks = hooksOf(root, settings, rule.name, false);
        updated = hooks !== null && dropActions(hooks, hookPath(), [...rule.old, ...rule.events]);
        if (updated) writeJson(settings, root);
      }
      return removedHook(rule.label, hookPath(), settings, updated);
    },
  };
}

function removedHook(label: string, hookPath: string, settings: string, updated: boolean): string[] {
  return [
    said(remove(hookPath), `removed ${label} hook at ${hookPath}`, `no ${label} hook found at ${hookPath}`),
    said(updated, `removed handler ${label} hook entries from ${settings}`, `no handler ${label} hook entries found in ${settings}`),
  ];
}

const LIFECYCLE = ["UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionRequest", "Notification", "Stop", "Interrupt", "SubagentStart", "SubagentStop", "PreCompact", "SessionEnd"];

const claude: Pick<Target, "path" | "install" | "uninstall"> = {
  path: () => join(claudeDir(), "hooks", STATE_HOOK),
  install() {
    const dir = claudeDir();
    const settings = join(dir, "settings.json");
    checkConfig(settings);
    needDir(dir, "claude directory", "claude code");
    const hookPath = join(dir, "hooks", STATE_HOOK);
    put(hookPath, "claude", true);
    const before = existsSync(settings) ? readFileSync(settings, "utf8") : "{}";
    const root = objectAt(readJson(settings, {}), settings, "claude settings");
    const hooks = hooksOf(root, settings, "claude settings", true)!;
    dropActions(hooks, join(dir, "hooks", STATE_HOOK), [...LIFECYCLE, "SessionStart"]);
    addGroup(hooks, "SessionStart", hookCommand(hookPath, "session"), 10, SESSION_START_MATCHER);
    if (JSON.stringify(JSON.parse(before)) !== JSON.stringify(root)) writeJson(settings, root, "\n");
    return [`installed claude integration hook to ${hookPath}`, `ensured claude settings at ${settings}`];
  },
  uninstall() {
    const dir = claudeDir();
    const settings = join(dir, "settings.json");
    checkConfig(settings);
    let updated = false;
    if (existsSync(settings)) {
      const root = objectAt(readJson(settings, {}), settings, "claude settings");
      const hooks = hooksOf(root, settings, "claude settings", false);
      if (hooks && dropActions(hooks, join(dir, "hooks", STATE_HOOK), [...LIFECYCLE, "SessionStart"])) updated = true;
      if (updated) writeJson(settings, root, "\n");
    }
    return removedHook("claude", join(dir, "hooks", STATE_HOOK), settings, updated);
  },
};

const codex: Pick<Target, "path" | "install" | "uninstall"> = {
  path: () => join(codexDir(), STATE_HOOK),
  install() {
    const dir = codexDir();
    const file = join(dir, "hooks.json");
    const config = join(dir, "config.toml");
    checkConfig(file);
    checkConfig(config);
    needDir(dir, "codex config directory", "codex");
    const hookPath = join(dir, STATE_HOOK);
    put(hookPath, "codex/handler-agent-state.sh", true);
    const root = objectAt(readJson(file, {}), file, "codex hooks file");
    const hooks = hooksOf(root, file, "codex hooks file", true)!;
    dropActions(hooks, hookPath, [...LIFECYCLE, "SessionStart"]);
    addGroup(hooks, "SessionStart", hookCommand(hookPath, "session"), 10, null);
    writeJson(file, root);
    const before = existsSync(config) ? readFileSync(config, "utf8") : "";
    const after = codexConfig(before);
    if (after !== before) writeConfig(config, after);
    return [`installed codex integration hook to ${hookPath}`, `ensured codex hooks at ${file}`, `ensured codex config at ${config}`];
  },
  uninstall() {
    const dir = codexDir();
    const file = join(dir, "hooks.json");
    checkConfig(file);
    const hookPath = join(dir, STATE_HOOK);
    let updated = false;
    if (existsSync(file)) {
      const root = objectAt(readJson(file, {}), file, "codex hooks file");
      const hooks = hooksOf(root, file, "codex hooks file", false);
      updated = hooks !== null && dropActions(hooks, hookPath, [...LIFECYCLE, "SessionStart"]);
      if (updated) writeJson(file, root);
    }
    return [...removedHook("codex", hookPath, file, updated), `left codex config unchanged at ${join(dir, "config.toml")}`];
  },
};

const COPILOT_OLD = ["UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "Stop", "agentStop", "SessionEnd", "notification", "sessionStart"];
const copilotDir = () => folder("COPILOT_HOME", ".copilot");
const copilotRuns = (command: string) => (entry: Json) => entry.type === "command" && [entry.command, entry.bash, entry.powershell].includes(command);

const copilot: Pick<Target, "path" | "install" | "uninstall"> = {
  path: () => join(copilotDir(), "hooks", STATE_HOOK),
  install() {
    const settings = join(copilotDir(), "settings.json");
    checkConfig(settings);
    needDir(copilotDir(), "copilot config directory", "github copilot cli");
    const hookPath = join(copilotDir(), "hooks", STATE_HOOK);
    put(hookPath, "copilot/handler-agent-state.sh", true);
    const root = objectAt(readJson(settings, {}), settings, "copilot settings");
    const hooks = hooksOf(root, settings, "copilot settings", true)!;
    const command = hookCommand(hookPath, null);
    for (const event of [...COPILOT_OLD, "SessionStart"]) dropEntries(hooks, event, copilotRuns(command));
    addEntry(hooks, "SessionStart", { type: "command", [os.name === "windows" ? "powershell" : "bash"]: command, timeoutSec: 10 }, copilotRuns(command));
    writeJson(settings, root);
    return [`installed copilot integration hook to ${hookPath}`, `ensured copilot settings at ${settings}`];
  },
  uninstall() {
    const settings = join(copilotDir(), "settings.json");
    checkConfig(settings);
    const hookPath = join(copilotDir(), "hooks", STATE_HOOK);
    let updated = false;
    if (existsSync(settings)) {
      const root = objectAt(readJson(settings, {}), settings, "copilot settings");
      const hooks = hooksOf(root, settings, "copilot settings", false);
      if (hooks) for (const event of ["SessionStart", ...COPILOT_OLD]) if (dropEntries(hooks, event, copilotRuns(hookCommand(hookPath, null)))) updated = true;
      if (updated) writeJson(settings, root);
    }
    return removedHook("copilot", hookPath, settings, updated);
  },
};

const droidDir = () => join(homedir(), ".factory");
const droidSettings = groupHooks({ label: "droid", dir: droidDir, missing: "droid config directory", first: "droid", hook: join("hooks", STATE_HOOK), asset: "droid/handler-agent-state.sh", file: "settings.json", name: "droid settings", events: ["SessionStart"], old: LIFECYCLE, timeout: 10, matcher: null, installed: "hooks" });

function dropOldDroidHooks(): boolean {
  const file = join(droidDir(), "hooks.json");
  checkConfig(file);
  if (!existsSync(file)) return false;
  const root = objectAt(readJson(file, {}), file, "droid hooks file");
  const hooks = hooksOf(root, file, "droid hooks file", false);
  const updated = hooks !== null && dropActions(hooks, droidSettings.path(), [...LIFECYCLE, "SessionStart"]);
  if (updated) writeJson(file, root);
  return updated;
}

const droid: Pick<Target, "path" | "install" | "uninstall"> = {
  path: droidSettings.path,
  install() {
    const messages = droidSettings.install();
    return dropOldDroidHooks() ? [...messages, `removed legacy handler droid hook entries from ${join(droidDir(), "hooks.json")}`] : messages;
  },
  uninstall() {
    const file = join(droidDir(), "hooks.json");
    const old = dropOldDroidHooks();
    const [hook, settings] = droidSettings.uninstall();
    return [hook!, said(old, `removed legacy handler droid hook entries from ${file}`, `no legacy handler droid hook entries found in ${file}`), settings!];
  },
};

const kimiDir = () => folder("KIMI_CODE_HOME", ".kimi-code");

function versionOf(text: string): number[] | null {
  for (const word of text.split(/\s+/)) {
    const match = /^v*(\d+)\.(\d+)(?:\.(\d*))?/.exec(word);
    if (match) return [Number(match[1]), Number(match[2]), Number(match[3] || 0)];
  }
  return null;
}

function kimiWarning(): string | null {
  const kimi = os.program("kimi", ["--version"]);
  const asked = spawnSync(kimi.file, kimi.args, { ...kimi.options, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 });
  if (asked.status !== 0) return `warning: could not run \`kimi --version\` to verify the installed version; hooks require kimi code ${KIMI_MIN_VERSION} or newer`;
  const found = versionOf(asked.stdout);
  if (!found) return `warning: could not parse the kimi code version from \`kimi --version\` output; hooks require kimi code ${KIMI_MIN_VERSION} or newer`;
  const wanted = versionOf(KIMI_MIN_VERSION)!;
  const at = found.findIndex((part, index) => part !== wanted[index]);
  if (at >= 0 && found[at]! < wanted[at]!) throw new IntegrationError(`kimi code ${found.join(".")} is too old: handler hooks require kimi code ${KIMI_MIN_VERSION} or newer. upgrade kimi code, then re-run install`);
  return null;
}

const kimi: Pick<Target, "path" | "install" | "uninstall"> = {
  path: () => join(kimiDir(), "hooks", STATE_HOOK),
  install() {
    const warning = kimiWarning();
    const config = join(kimiDir(), "config.toml");
    checkConfig(config);
    needDir(kimiDir(), "kimi code config directory", "kimi code");
    const hookPath = join(kimiDir(), "hooks", STATE_HOOK);
    put(hookPath, "kimi/handler-agent-state.sh", true);
    const before = existsSync(config) ? readFileSync(config, "utf8") : "";
    const after = withKimi(before, hookPath);
    if (after !== before) writeConfig(config, after);
    return [`installed kimi integration hook to ${hookPath}`, `ensured kimi config at ${config}`, `requires kimi code ${KIMI_MIN_VERSION} or newer`, ...(warning ? [warning] : [])];
  },
  uninstall() {
    const config = join(kimiDir(), "config.toml");
    checkConfig(config);
    const before = existsSync(config) ? readFileSync(config, "utf8") : "";
    const after = withoutKimi(before);
    if (after !== before) writeConfig(config, after);
    return removedHook("kimi", join(kimiDir(), "hooks", STATE_HOOK), config, after !== before);
  },
};

const tuiConfigs = () => ["tui.jsonc", "tui.json"].map((name) => join(opencodeDir(), name));
const cliConfig = () => join(opencodeDir(), "cli.json");

const opencode: Pick<Target, "path" | "install" | "uninstall" | "sound"> = {
  path: () => join(opencodeDir(), "plugins", "handler-agent-state.js"),
  sound(path) {
    const dir = dirname(dirname(path));
    const current = (file: string) => (installedVersion(file) ?? 0) >= OPENCODE_VERSION;
    return current(join(dir, OPENCODE_TUI)) && tuiConfigs().some((file) => hasPlugin(file, "plugin", OPENCODE_TUI)) && (!existsSync(cliConfig()) || (hasPlugin(cliConfig(), "plugins", OPENCODE_CLI) && current(join(dir, OPENCODE_CLI, "tui.js"))));
  },
  install() {
    const dir = opencodeDir();
    for (const file of [...tuiConfigs(), cliConfig()]) checkConfig(file);
    needDir(dir, "opencode config directory", "opencode");
    for (const file of tuiConfigs()) checkPluginList(file, "plugin");
    checkPluginList(cliConfig(), "plugins");
    const tui = join(dir, "handler-tui-session.js");
    put(opencode.path(), "opencode/handler-agent-state.js");
    put(tui, "opencode/handler-tui-session.js");
    const config = tuiConfigs().find((file) => hasPlugin(file, "plugin", OPENCODE_TUI)) ?? tuiConfigs()[0]!;
    addPlugin(config, "plugin", OPENCODE_TUI);
    put(join(dir, OPENCODE_CLI, "tui.js"), "opencode/tui.js");
    const waiting = !existsSync(cliConfig()) && (existsSync(join(dir, "tui.json")) || existsSync(join(opencodeState(), "kv.json")));
    if (!waiting) addPlugin(cliConfig(), "plugins", OPENCODE_CLI);
    return [
      `installed opencode integration plugin to ${opencode.path()}`,
      `installed opencode tui integration plugin to ${tui}`,
      `ensured opencode tui plugin config at ${config}`,
      ...(waiting ? ["to enable OpenCode V2, start opencode2 once, then reinstall this integration"] : []),
    ];
  },
  uninstall() {
    const dir = opencodeDir();
    const tui = join(dir, "handler-tui-session.js");
    dropPlugin(cliConfig(), "plugins", OPENCODE_CLI);
    remove(join(dir, OPENCODE_CLI));
    const updated = tuiConfigs().filter((file) => dropPlugin(file, "plugin", OPENCODE_TUI));
    return [
      said(remove(opencode.path()), `removed opencode integration plugin at ${opencode.path()}`, `no opencode integration plugin found at ${opencode.path()}`),
      said(remove(tui), `removed opencode tui integration plugin at ${tui}`, `no opencode tui integration plugin found at ${tui}`),
      ...updated.map((file) => `removed handler opencode plugin entry from ${file}`),
    ];
  },
};

const hermesPluginDir = () => join(hermesDir(), "plugins", "handler-agent-state");

const hermes: Pick<Target, "path" | "install" | "uninstall"> = {
  path: () => join(hermesPluginDir(), "__init__.py"),
  install() {
    const config = join(hermesDir(), "config.yaml");
    checkConfig(config);
    needDir(hermesDir(), "hermes config directory", "hermes agent");
    put(join(hermesPluginDir(), "plugin.yaml"), "hermes/plugin.yaml");
    put(join(hermesPluginDir(), "__init__.py"), "hermes/__init__.py");
    const before = existsSync(config) ? readFileSync(config, "utf8") : "";
    const after = hermesPlugin(before, true);
    if (after !== before) writeConfig(config, after);
    return [`installed hermes integration plugin to ${hermesPluginDir()}`, `enabled hermes plugin in ${config}`];
  },
  uninstall() {
    const config = join(hermesDir(), "config.yaml");
    checkConfig(config);
    const removed = remove(hermesPluginDir());
    const before = existsSync(config) ? readFileSync(config, "utf8") : "";
    const after = hermesPlugin(before, false);
    if (after !== before) writeConfig(config, after);
    return [
      said(removed, `removed hermes integration plugin at ${hermesPluginDir()}`, `no hermes integration plugin found at ${hermesPluginDir()}`),
      said(after !== before, `disabled hermes plugin in ${config}`, `no hermes plugin entry found in ${config}`),
    ];
  },
};

const cursorDir = () => folder("CURSOR_CONFIG_DIR", ".cursor");
const CURSOR_OLD = ["beforeSubmitPrompt", "beforeShellExecution", "beforeMCPExecution", "stop", "sessionEnd"];

const cursor: Pick<Target, "path" | "install" | "uninstall"> = {
  path: () => join(cursorDir(), STATE_HOOK),
  install() {
    const file = join(cursorDir(), "hooks.json");
    checkConfig(file);
    needDir(cursorDir(), "cursor config directory", "cursor agent cli");
    const command = hookCommand(cursor.path(), "session");
    put(cursor.path(), "cursor/handler-agent-state.sh", true);
    const root = objectAt(readJson(file, { version: 1 }), file, "cursor hooks file");
    root.version ??= 1;
    const hooks = hooksOf(root, file, "cursor hooks file", true)!;
    for (const event of CURSOR_OLD) dropEntries(hooks, event, (entry) => entry.command === command);
    addEntry(hooks, "sessionStart", { command }, (entry) => entry.command === command);
    writeJson(file, root);
    return [`installed cursor integration hook to ${cursor.path()}`, `updated cursor hooks at ${file}`];
  },
  uninstall() {
    const file = join(cursorDir(), "hooks.json");
    checkConfig(file);
    const command = hookCommand(cursor.path(), "session");
    let updated = false;
    if (existsSync(file)) {
      const root = objectAt(readJson(file, {}), file, "cursor hooks file");
      const hooks = hooksOf(root, file, "cursor hooks file", false);
      if (hooks) for (const event of ["sessionStart", ...CURSOR_OLD]) if (dropEntries(hooks, event, (entry) => entry.command === command)) updated = true;
      if (updated) writeJson(file, root);
    }
    return removedHook("cursor", cursor.path(), file, updated);
  },
};

const mastracodeDir = () => join(homedir(), ".mastracode");
const MASTRACODE_HOOKS: [string, string][] = [
  ["SessionStart", "session"],
  ["UserPromptSubmit", "working"],
  ["AgentStart", "working"],
  ["PreToolUse", "working"],
  ["PermissionRequest", "blocked"],
  ["PermissionResult", "working"],
  ["SubagentStart", "working"],
  ["SubagentEnd", "working"],
  ["Interrupt", "idle"],
  ["AgentEnd", "idle"],
  ["Stop", "idle"],
];
const flatRuns = (command: string) => (entry: Json) => entry.type === "command" && entry.command === command;

function dropMastracode(hooks: Json): boolean {
  let updated = false;
  for (const [event, action] of [...MASTRACODE_HOOKS, ["SessionStart", "idle"], ["SessionEnd", "release"]] as [string, string][]) if (dropEntries(hooks, event, flatRuns(hookCommand(mastracode.path(), action)))) updated = true;
  return updated;
}

const mastracode: Pick<Target, "path" | "install" | "uninstall"> = {
  path: () => join(mastracodeDir(), "hooks", STATE_HOOK),
  install() {
    const file = join(mastracodeDir(), "hooks.json");
    checkConfig(file);
    put(mastracode.path(), "mastracode/handler-agent-state.sh", true);
    const hooks = objectAt(readJson(file, {}), file, "mastracode hooks file");
    dropMastracode(hooks);
    for (const [event, action] of MASTRACODE_HOOKS) {
      const command = hookCommand(mastracode.path(), action);
      addEntry(hooks, event, { type: "command", command, timeout: 10_000, description: "Report MastraCode agent state to Handler" }, flatRuns(command));
    }
    writeJson(file, hooks);
    return [`installed mastracode integration hook to ${mastracode.path()}`, `ensured mastracode hooks at ${file}`];
  },
  uninstall() {
    const file = join(mastracodeDir(), "hooks.json");
    checkConfig(file);
    let updated = false;
    if (existsSync(file)) {
      const hooks = objectAt(readJson(file, {}), file, "mastracode hooks file");
      updated = dropMastracode(hooks);
      if (updated) writeJson(file, hooks);
    }
    return removedHook("mastracode", mastracode.path(), file, updated);
  },
};

const antigravityDir = () => folder("ANTIGRAVITY_CLI_CONFIG_DIR", ".gemini", "config");

const antigravity: Pick<Target, "path" | "install" | "uninstall"> = {
  path: () => join(antigravityDir(), "hooks", STATE_HOOK),
  install() {
    const file = join(antigravityDir(), "hooks.json");
    checkConfig(file);
    needDir(antigravityDir(), "antigravity cli config directory", "antigravity cli");
    put(antigravity.path(), "antigravity_cli/handler-agent-state.sh", true);
    const hooks = objectAt(readJson(file, {}), file, "antigravity cli hooks file");
    hooks.handler = { PreInvocation: [{ type: "command", command: hookCommand(antigravity.path(), "session"), timeout: 10 }] };
    writeJson(file, hooks);
    return [`installed antigravity-cli integration hook to ${antigravity.path()}`, `ensured antigravity-cli hooks at ${file}`];
  },
  uninstall() {
    const file = join(antigravityDir(), "hooks.json");
    checkConfig(file);
    const hooks = existsSync(file) ? objectAt(readJson(file, {}), file, "antigravity cli hooks file") : {};
    const updated = "handler" in hooks;
    if (updated) {
      delete hooks.handler;
      writeJson(file, hooks);
    }
    return removedHook("antigravity-cli", antigravity.path(), file, updated);
  },
};

const grokConfig = () => join(grokDir(), "hooks", "handler.json");
const grokHooks = (path: string) => ({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: os.name === "windows" ? windowsHookCommand(path, "session") : `sh ${quoted(path)} session`, timeout: 10 }] }] } });

const grok: Pick<Target, "path" | "install" | "uninstall" | "sound"> = {
  path: () => join(grokDir(), "hooks", STATE_HOOK),
  sound(path) {
    try {
      return JSON.stringify(JSON.parse(readFileSync(grokConfig(), "utf8"))) === JSON.stringify(grokHooks(path));
    } catch {
      return false;
    }
  },
  install() {
    needDir(grokDir(), "grok config directory", "grok cli");
    put(grok.path(), "grok/handler-agent-state.sh", true);
    writeFileSync(grokConfig(), JSON.stringify(grokHooks(grok.path()), null, 2));
    return [`installed grok integration hook to ${grok.path()}`, `registered grok hook config at ${grokConfig()}`];
  },
  uninstall() {
    const config = remove(grokConfig());
    return [said(remove(grok.path()), `removed grok hook at ${grok.path()}`, `no grok hook found at ${grok.path()}`), said(config, `removed grok hook config at ${grokConfig()}`, `no grok hook config found at ${grokConfig()}`)];
  },
};

function extension(label: string, dir: () => string, name: string, asset: keyof typeof INTEGRATION_ASSETS): Pick<Target, "path" | "install" | "uninstall"> {
  const path = () => join(dir(), name);
  return {
    path,
    install() {
      if (!isDir(dir()) && !isDir(dirname(dir()))) throw new IntegrationError(`${label} extension directory not found at ${dir()}. install ${label} first`);
      if (label === "omp" && dir() === piDir()) throw new IntegrationError(`Pi and OMP resolve to the same extension directory at ${dir()}; configure separate agent directories before installing OMP`);
      const old = join(dir(), "handler-agent-state.ts");
      const stale = label === "omp" && existsSync(old) && readFileSync(old, "utf8").includes("HANDLER_INTEGRATION_ID=pi") && remove(old);
      put(path(), asset);
      return [...(stale ? [`removed legacy pi integration from omp extension directory at ${old}`] : []), `installed ${label} integration to ${path()}`];
    },
    uninstall: () => [said(remove(path()), `removed ${label} integration extension at ${path()}`, `no ${label} integration extension found at ${path()}`)],
  };
}

const kiloPath = () => join(kiloDir(), "plugin", "handler-agent-state.js");
const kilo: Pick<Target, "path" | "install" | "uninstall"> = {
  path: kiloPath,
  install() {
    needDir(kiloDir(), "kilo config directory", "kilo");
    put(kiloPath(), "kilo/handler-agent-state.js");
    return [`installed kilo integration plugin to ${kiloPath()}`];
  },
  uninstall: () => [said(remove(kiloPath()), `removed kilo integration plugin at ${kiloPath()}`, `no kilo integration plugin found at ${kiloPath()}`)],
};

const lettaDir = () => join(homedir(), ".letta");
const lettaPath = () => join(lettaDir(), "hooks", SESSION_HOOK);
const letta: Pick<Target, "path" | "install" | "uninstall"> = {
  path: lettaPath,
  install() {
    const settings = join(lettaDir(), "settings.json");
    needDir(lettaDir(), "letta code config directory", "letta code");
    const root = objectAt(readJson(settings, {}), settings, "letta settings");
    const hooks = hooksOf(root, settings, "letta settings", true)!;
    const command = hookCommand(lettaPath(), "session");
    dropGroup(hooks, "SessionStart", command);
    addGroup(hooks, "SessionStart", command, 10_000, null, { quiet: true });
    put(lettaPath(), "letta/handler-agent-session.sh", true);
    writeJson(settings, root);
    return [`installed letta integration hook to ${lettaPath()}`, `ensured letta settings at ${settings}`];
  },
  uninstall() {
    const settings = join(lettaDir(), "settings.json");
    let updated = false;
    if (existsSync(settings)) {
      const root = objectAt(readJson(settings, {}), settings, "letta settings");
      const hooks = hooksOf(root, settings, "letta settings", false);
      updated = hooks !== null && dropGroup(hooks, "SessionStart", hookCommand(lettaPath(), "session"));
      if (updated) writeJson(settings, root);
    }
    return [
      said(remove(lettaPath()), `removed letta hook at ${lettaPath()}`, `no letta hook found at ${lettaPath()}`),
      said(updated, `removed handler letta hook entry from ${settings}`, `no handler letta hook entry found in ${settings}`),
    ];
  },
};

const OPENCODE_VERSION = 13;
const TARGETS: Target[] = [
  { target: "pi", label: "pi", commands: ["pi"], version: 9, ...extension("pi", piDir, "handler-agent-state.ts", "pi/handler-agent-state.ts") },
  { target: "omp", label: "omp", commands: ["omp"], version: 10, ...extension("omp", ompDir, "handler-omp-agent-state.ts", "omp/handler-agent-state.ts") },
  { target: "claude", label: "claude", commands: ["claude"], version: 11, ...claude },
  { target: "codex", label: "codex", commands: ["codex"], version: 10, ...codex },
  { target: "copilot", label: "copilot", commands: ["copilot"], version: 4, ...copilot },
  {
    target: "devin",
    label: "devin",
    commands: ["devin"],
    version: 3,
    ...groupHooks({ label: "devin", dir: devinDir, missing: "devin config directory", first: "devin cli", hook: STATE_HOOK, asset: "devin/handler-agent-state.sh", file: "config.json", name: "devin settings", events: ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PermissionRequest", "Stop"], old: ["SessionEnd"], timeout: 10, matcher: null, installed: "settings" }),
  },
  { target: "droid", label: "droid", commands: ["droid"], version: 4, ...droid },
  { target: "kimi", label: "kimi", commands: ["kimi"], version: 8, ...kimi },
  { target: "opencode", label: "opencode", commands: ["opencode"], version: OPENCODE_VERSION, ...opencode },
  { target: "kilo", label: "kilo", commands: ["kilo", "kilo-code"], version: 4, ...kilo },
  { target: "hermes", label: "hermes", commands: ["hermes"], version: 5, ...hermes },
  {
    target: "qodercli",
    label: "qodercli",
    commands: ["qodercli"],
    version: 4,
    ...groupHooks({ label: "qodercli", dir: () => folder("QODER_CONFIG_DIR", ".qoder"), missing: "qodercli config directory", first: "qodercli", hook: join("hooks", STATE_HOOK), asset: "qodercli/handler-agent-state.sh", file: "settings.json", name: "qodercli settings", events: ["SessionStart"], old: LIFECYCLE, timeout: 10, matcher: "*", installed: "settings" }),
  },
  {
    target: "qwen",
    label: "qwen",
    commands: ["qwen"],
    version: 2,
    ...groupHooks({ label: "qwen", dir: () => folder("QWEN_HOME", ".qwen"), missing: "qwen code config directory", first: "qwen code", hook: join("hooks", SESSION_HOOK), asset: "qwen/handler-agent-session.sh", file: "settings.json", name: "qwen settings", events: ["SessionStart"], old: [], timeout: 10_000, matcher: "*", installed: "settings" }),
  },
  { target: "cursor", label: "cursor", commands: ["cursor-agent"], version: 2, ...cursor },
  { target: "mastracode", label: "mastracode", commands: ["mastracode"], version: 3, ...mastracode },
  { target: "antigravity_cli", label: "antigravity-cli", commands: ["agy"], version: 4, ...antigravity },
  { target: "grok", label: "grok", commands: ["grok"], version: 3, ...grok },
  { target: "letta", label: "letta", commands: ["letta"], version: 2, hidden: true, ...letta },
];

function runnable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function available(target: Target): boolean {
  if (os.name === "windows") return target.commands.some((command) => os.findProgram(command) !== null);
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  if (target.commands.some((command) => dirs.some((dir) => runnable(join(dir, command))))) return true;
  const releases = join(codexDir(), "packages", "standalone", "releases");
  return target.target === "codex" && isDir(releases) && readdirSync(releases).some((name) => runnable(join(releases, name, "bin", "codex")));
}

function installedVersion(path: string): number | null {
  if (!existsSync(path)) return null;
  const match = /^[\s/#]*HANDLER?_INTEGRATION_VERSION=(\d+)/m.exec(readFileSync(path, "utf8"));
  return match ? Number(match[1]) : null;
}

function find(target: string): Target {
  const found = TARGETS.find((each) => each.target === target || each.label === target);
  if (!found) throw new ApiFailure("invalid_request", `invalid request: unknown variant \`${target}\`, expected one of ${TARGETS.filter((each) => !each.hidden).map((each) => `\`${each.target}\``).join(", ")}`);
  return found;
}

export interface IntegrationStatus {
  target: string;
  label: string;
  state: "not_installed" | "current" | "outdated";
  installedVersion: number | null;
  expectedVersion: number;
  path: string;
  experimental: boolean;
}

export function integrationStatuses(): IntegrationStatus[] {
  return TARGETS.map((target) => {
    const path = target.path();
    const version = installedVersion(path);
    const current = version !== null && version >= target.version && (target.sound?.(path) ?? true);
    return { target: target.target, label: target.label, state: !existsSync(path) ? "not_installed" : current ? "current" : "outdated", installedVersion: version, expectedVersion: target.version, path, experimental: target.hidden === true };
  });
}

export function integrationList(): Record<string, unknown>[] {
  return integrationStatuses()
    .filter((status) => !status.experimental)
    .map((status) => {
      const target = find(status.target);
      return { target: status.target, label: status.label, command: target.commands[0], available: status.state !== "not_installed" || available(target), state: status.state };
    });
}

function act(target: string, action: "install" | "uninstall"): { messages: string[] } {
  const found = find(target);
  try {
    return { messages: found[action]() };
  } catch (error) {
    throw new ApiFailure(`integration_${action}_failed`, (error as Error).message);
  }
}

export function integrationInstall(target: string): { messages: string[] } {
  return act(target, "install");
}

export function integrationUninstall(target: string): { messages: string[] } {
  return act(target, "uninstall");
}
