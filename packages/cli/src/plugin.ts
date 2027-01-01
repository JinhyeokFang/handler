import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { envName, HERDR_ENV_PREFIX, HERDR_MANIFEST_FILE, type Program } from "@handler/shared";
import { PLUGIN_KINDS, type PluginKind } from "./plugin-kinds.js";
import { checkPlugin, createPlugin } from "./plugin-new.js";
import { CliIoError, err, out, parseEnvAssignment, printResponse, ReportedError, sendRequest, UsageMessage, type Json } from "./common.js";

const INSTALL_USAGE = "usage: handler plugin install [--ref REF] [--yes|-y] <owner>/<repo>[/subdir...]";
const BUILD_OUTPUT_MAX_BYTES = 64 * 1024;

type PluginInfo = Json & { plugin_id: string; name: string; enabled: boolean; manifest_path: string; plugin_root: string; source?: Json; warnings?: string[]; missing_tools?: string[] };

interface PluginSettingsAnswer {
  values: Record<string, unknown>;
}

interface PluginModules {
  readRegistry(): PluginInfo[];
  updateRegistry<T>(mutate: (plugins: Map<string, PluginInfo>) => T): T;
  reloadManifests(entries: PluginInfo[]): PluginInfo[];
  loadPluginManifest(path: string, enabled: boolean): PluginInfo;
  pluginConfigDir(pluginId: string): string;
  pluginProgram(root: string, command: string[], env: NodeJS.ProcessEnv): Program;
  ensurePluginUserDirs(pluginId: string): void;
  managedPluginsDir(): string;
  currentPlatform(): string;
  pluginSettings(plugin: PluginInfo): Record<string, unknown>;
  resolvePluginId(plugins: ReadonlyMap<string, PluginInfo>, id: string): string;
  createInstallation(pluginId: string): string;
  cleanInstallations(): Promise<string[]>;
}

async function modules(): Promise<PluginModules> {
  const registry = (await import("@handler/daemon/plugins/registry")) as unknown as PluginModules;
  const manifest = (await import("@handler/daemon/plugins/manifest")) as unknown as PluginModules;
  const paths = (await import("@handler/daemon/plugins/paths")) as unknown as PluginModules;
  const settings = (await import("@handler/daemon/plugins/settings")) as unknown as PluginModules;
  const aliases = (await import("@handler/daemon/plugins/aliases")) as unknown as PluginModules;
  const installations = (await import("@handler/daemon/plugins/installations")) as unknown as PluginModules;
  return {
    readRegistry: () => registry.readRegistry(),
    updateRegistry: (mutate) => registry.updateRegistry(mutate),
    reloadManifests: (entries) => registry.reloadManifests(entries),
    loadPluginManifest: (path, enabled) => manifest.loadPluginManifest(path, enabled),
    pluginConfigDir: (id) => paths.pluginConfigDir(id),
    pluginProgram: (root, command, env) => paths.pluginProgram(root, command, env),
    ensurePluginUserDirs: (id) => paths.ensurePluginUserDirs(id),
    managedPluginsDir: () => paths.managedPluginsDir(),
    currentPlatform: () => manifest.currentPlatform(),
    pluginSettings: (plugin) => settings.pluginSettings(plugin),
    resolvePluginId: (plugins, id) => aliases.resolvePluginId(plugins, id),
    createInstallation: (id) => installations.createInstallation(id),
    cleanInstallations: () => installations.cleanInstallations(),
  };
}

function isConnectionError(e: unknown): boolean {
  return e instanceof ReportedError && (e.response?.error as Json | undefined)?.code === "server_not_running";
}

function normalizePathArg(value: string): string {
  const expanded = value === "~" ? homedir() : value.startsWith("~/") ? join(homedir(), value.slice(2)) : value;
  return isAbsolute(expanded) ? expanded : resolve(process.cwd(), expanded);
}

function requiredValue(args: string[], index: number, flag: string): string | null {
  const value = args[index + 1];
  if (value === undefined) {
    err(`missing value for ${flag}`);
    return null;
  }
  return value;
}

async function printPluginResponse(method: string, params: Json): Promise<number> {
  return printResponse(await sendRequest("cli:plugin", method, params));
}

function manifestError(e: unknown): CliIoError {
  return new CliIoError((e as Error).message);
}

export async function runPluginCommand(args: string[]): Promise<number> {
  const rest = args.slice(1);
  switch (args[0]) {
    case undefined:
      printPluginHelp();
      return 2;
    case "install":
      return pluginInstall(rest);
    case "update":
      return pluginUpdate(rest);
    case "uninstall":
      return pluginUninstall(rest);
    case "link":
      return pluginLink(rest);
    case "list":
      return pluginList(rest);
    case "config-dir": {
      if (rest.length !== 1) {
        err("usage: handler plugin config-dir <plugin_id>");
        return 2;
      }
      const m = await modules();
      const id = installedId(m, rest[0]!);
      m.ensurePluginUserDirs(id);
      out(m.pluginConfigDir(id));
      return 0;
    }
    case "settings":
      return pluginSettings(rest);
    case "new":
      return pluginNew(rest);
    case "check":
      return pluginCheck(rest);
    case "unlink":
      if (rest.length !== 1) {
        err("usage: handler plugin unlink <plugin_id>");
        return 2;
      }
      return printPluginResponse("plugin.unlink", { plugin_id: rest[0] });
    case "enable":
    case "disable":
      if (rest.length !== 1) {
        err(`usage: handler plugin ${args[0]} <plugin_id>`);
        return 2;
      }
      return printPluginResponse(`plugin.${args[0]}`, { plugin_id: rest[0] });
    case "action":
      return pluginAction(rest);
    case "log":
    case "logs":
      return pluginLogList(rest);
    case "pane":
      return pluginPane(rest);
    case "help":
    case "--help":
    case "-h":
      printPluginHelp();
      return 0;
    default:
      printPluginHelp();
      return 2;
  }
}

function installedId(m: PluginModules, id: string): string {
  return m.resolvePluginId(new Map(m.readRegistry().map((plugin) => [plugin.plugin_id, plugin])), id);
}

async function pluginSettings(args: string[]): Promise<number> {
  if (args.length !== 1) {
    err("usage: handler plugin settings <plugin_id>");
    return 2;
  }
  let values: Record<string, unknown>;
  try {
    const response = await sendRequest("cli:plugin", "plugin.settings.get", { plugin_id: args[0] });
    if (response.error !== undefined) return printResponse(response);
    values = (response.result as unknown as PluginSettingsAnswer).values;
  } catch (e) {
    if (!isConnectionError(e)) throw e;
    const m = await modules();
    const id = installedId(m, args[0]!);
    const plugin = m.reloadManifests(m.readRegistry()).find((p) => p.plugin_id === id);
    if (!plugin) {
      err(`plugin not installed: ${args[0]}`);
      return 1;
    }
    values = m.pluginSettings(plugin);
  }
  out(JSON.stringify(values, null, 2));
  return 0;
}

async function pluginNew(args: string[]): Promise<number> {
  const at = args.indexOf("--kind");
  const kind = (at < 0 ? "screen" : args[at + 1]) as PluginKind;
  const [id, folder, ...more] = at < 0 ? args : args.toSpliced(at, 2);
  if (id === undefined || id.startsWith("-") || folder?.startsWith("-") || more.length > 0 || !PLUGIN_KINDS.includes(kind)) {
    err(`usage: handler plugin new <plugin_id> [<folder>] [--kind ${PLUGIN_KINDS.join("|")}]`);
    return 2;
  }
  let path: string;
  try {
    path = createPlugin(id, normalizePathArg(folder ?? id), kind);
  } catch (e) {
    err((e as Error).message);
    return 1;
  }
  out(`Created ${path}`);
  out(`  handler plugin check ${path}`);
  out(`  handler plugin link ${path}`);
  return 0;
}

async function pluginCheck(args: string[]): Promise<number> {
  if (args.length !== 1 || args[0]!.startsWith("-")) {
    err("usage: handler plugin check <folder>");
    return 2;
  }
  const m = await modules();
  let plugin: PluginInfo;
  try {
    plugin = m.loadPluginManifest(normalizePathArg(args[0]!), true);
  } catch (e) {
    err(`error: ${(e as Error).message}`);
    return 1;
  }
  const { counts, problems } = checkPlugin(plugin, m.readRegistry().flatMap((each) => ((each.daemon as { tables?: string[] } | null)?.tables ?? [])));
  out(`${plugin.plugin_id} (${plugin.name}) ${String(plugin.version)}`);
  for (const [name, count] of counts) if (count > 0) out(`  ${name}: ${count}`);
  for (const problem of problems) err(`  problem: ${problem}`);
  if (problems.length === 0) out("  no problems");
  return problems.length === 0 ? 0 : 1;
}

async function persistOffline(plugin: PluginInfo, preserveEnabled: boolean): Promise<void> {
  const m = await modules();
  m.ensurePluginUserDirs(plugin.plugin_id);
  m.updateRegistry((plugins) => {
    const next = { ...plugin };
    const existing = plugins.get(plugin.plugin_id);
    if (preserveEnabled && existing) next.enabled = existing.enabled;
    plugins.set(plugin.plugin_id, next);
  });
}

async function pluginLink(args: string[]): Promise<number> {
  if (args[0] === undefined) {
    err("usage: handler plugin link <path> [--disabled]");
    return 2;
  }
  const path = normalizePathArg(args[0]);
  let enabled = true;
  for (const arg of args.slice(1)) {
    if (arg === "--disabled") enabled = false;
    else if (arg === "--enabled") enabled = true;
    else {
      err(`unknown option: ${arg}`);
      return 2;
    }
  }
  let response: Json;
  try {
    response = await sendRequest("cli:plugin", "plugin.link", { path, enabled, source: null });
  } catch (e) {
    if (!isConnectionError(e)) throw e;
    const m = await modules();
    let plugin: PluginInfo;
    try {
      plugin = m.loadPluginManifest(path, enabled);
    } catch (error) {
      throw manifestError(error);
    }
    await persistOffline(plugin, false);
    response = { id: "cli:plugin", result: { type: "plugin_linked", plugin } };
  }
  return printResponse(response);
}

async function listPlugins(pluginId: string | null): Promise<{ response: Json; plugins: PluginInfo[] }> {
  try {
    const response = await sendRequest("cli:plugin", "plugin.list", { plugin_id: pluginId });
    const plugins = ((response.result as Json | undefined)?.plugins as PluginInfo[] | undefined) ?? [];
    return { response, plugins: [...plugins].sort((a, b) => a.plugin_id.localeCompare(b.plugin_id)) };
  } catch (e) {
    if (!isConnectionError(e)) throw e;
    const m = await modules();
    const plugins = m
      .reloadManifests(m.readRegistry())
      .filter((p) => pluginId === null || p.plugin_id === installedId(m, pluginId))
      .sort((a, b) => a.plugin_id.localeCompare(b.plugin_id));
    return { response: { id: "cli:plugin", result: { type: "plugin_list", plugins } }, plugins };
  }
}

function sourceDisplay(plugin: PluginInfo): string {
  const source = plugin.source ?? {};
  if (source.kind === "github") {
    const subdir = typeof source.subdir === "string" ? `/${source.subdir}` : "";
    const reference = (source.requested_ref as string | undefined) ?? (source.resolved_commit as string | undefined) ?? "unknown";
    return `github:${(source.owner as string | undefined) ?? "unknown"}/${(source.repo as string | undefined) ?? "unknown"}${subdir}@${reference}`;
  }
  return `local:${plugin.plugin_root}`;
}

async function pluginList(args: string[]): Promise<number> {
  let pluginId: string | null = null;
  let json = false;
  for (let i = 0; i < args.length; ) {
    const arg = args[i]!;
    if (arg === "--json") {
      json = true;
      i += 1;
    } else if (arg === "--plugin") {
      const value = requiredValue(args, i, arg);
      if (value === null) return 2;
      pluginId = value;
      i += 2;
    } else {
      err(`unknown option: ${arg}`);
      return 2;
    }
  }
  const { response, plugins } = await listPlugins(pluginId);
  if (json || response.error !== undefined) return printResponse(response);
  if (plugins.length === 0) {
    out("No plugins installed.");
    return 0;
  }
  const m = await modules();
  out(`${plugins.length} plugin${plugins.length === 1 ? "" : "s"} installed:`);
  for (const plugin of plugins) {
    const warnings = plugin.warnings ?? [];
    const warningText = warnings.length === 0 ? "" : `; ${warnings.length} warning(s)`;
    out(`- ${plugin.plugin_id} (${plugin.name}) ${plugin.enabled ? "enabled" : "disabled"} [${sourceDisplay(plugin)}${warningText}]`);
    out(`  config: ${m.pluginConfigDir(plugin.plugin_id)}`);
    if (plugin.missing_tools?.length) out(`  needs: ${plugin.missing_tools.join(", ")} (not found on PATH)`);
    for (const warning of warnings) out(`  warning: ${warning}`);
  }
  return 0;
}

interface GithubSource {
  owner: string;
  repo: string;
  subdir: string | null;
}

function validateGithubSegment(label: string, value: string): void {
  if (value.length === 0) throw new UsageMessage(`GitHub ${label} must not be empty`);
  if (value === "." || value === "..") throw new UsageMessage(`GitHub ${label} is invalid: ${value}`);
  if (!/^[A-Za-z0-9._-]+$/.test(value)) throw new UsageMessage(`GitHub ${label} contains invalid characters: ${value}`);
}

function parseGithubSource(value: string): GithubSource {
  if (value.startsWith("http://") || value.startsWith("https://") || value.startsWith("git@") || value.includes(":")) {
    throw new UsageMessage("plugin install v1 accepts only owner/repo[/subdir] shorthand");
  }
  const parts = value.split("/");
  if (parts.length < 2) throw new UsageMessage(INSTALL_USAGE);
  validateGithubSegment("owner", parts[0]!);
  validateGithubSegment("repo", parts[1]!);
  for (const part of parts.slice(2)) {
    if (part.length === 0 || part === "." || part === ".." || part.includes("\\") || part.includes("\0")) throw new UsageMessage(`invalid plugin subdir segment: ${part}`);
  }
  return { owner: parts[0]!, repo: parts[1]!, subdir: parts.length > 2 ? parts.slice(2).join("/") : null };
}

function sourceText(source: GithubSource): string {
  return source.subdir ? `${source.owner}/${source.repo}/${source.subdir}` : `${source.owner}/${source.repo}`;
}

function matchesSource(plugin: PluginInfo, source: GithubSource): boolean {
  const s = plugin.source ?? {};
  return (
    s.kind === "github" &&
    String(s.owner ?? "").toLowerCase() === source.owner.toLowerCase() &&
    String(s.repo ?? "").toLowerCase() === source.repo.toLowerCase() &&
    ((s.subdir as string | null | undefined) ?? null) === source.subdir
  );
}

function git(cwd: string | null, args: string[]): string {
  const result = spawnSync("git", args, { cwd: cwd ?? undefined, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  if (result.error) throw new CliIoError(result.error.message);
  if (result.status !== 0) {
    const stderr = result.stderr.trim();
    const status = `exit status: ${result.status}`;
    throw new CliIoError(stderr.length === 0 ? `git failed with status ${status}` : `git failed with status ${status}: ${stderr}`);
  }
  return result.stdout.trim();
}

function confirm(prompt: string): Promise<boolean> {
  process.stderr.write(`${prompt} [y/N] `);
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin });
    rl.once("line", (line) => {
      rl.close();
      resolve(["y", "Y", "yes", "YES", "Yes"].includes(line.trim()));
    });
    rl.once("close", () => resolve(false));
  });
}

function buildSupported(build: Json, plugin: PluginInfo, platform: string): boolean {
  const platforms = (build.platforms as string[] | null | undefined) ?? (plugin.platforms as string[] | null | undefined) ?? null;
  return platforms === null || platforms.includes(platform);
}

function configLines(value: unknown, path: string[] = []): string[] {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.entries(value).flatMap(([key, inner]) => configLines(inner, [...path, key]))
    : value === undefined ? [] : [`${path.join(".")} = ${JSON.stringify(value)}`];
}

function printInstallPreview(plugin: PluginInfo, source: Json, existing: PluginInfo | null, updating: boolean, platform: string): void {
  const list = (key: string) => (plugin[key] as Json[] | undefined) ?? [];
  err(`Plugin ${updating ? "update" : "install"} preview:`);
  err(`  id: ${plugin.plugin_id}`);
  err(`  name: ${plugin.name}`);
  err(`  version: ${String(plugin.version)}`);
  if (source.owner && source.repo) err(`  source: ${String(source.owner)}/${String(source.repo)}${source.subdir ? `/${String(source.subdir)}` : ""}`);
  if (source.requested_ref) err(`  ref: ${String(source.requested_ref)}`);
  if (source.resolved_commit) err(`  commit: ${String(source.resolved_commit)}`);
  err(`  actions: ${list("actions").length}`);
  err(`  startup commands: ${list("startup").length}`);
  err(`  events: ${list("events").length}`);
  err(`  panes: ${list("panes").length}`);
  err(`  link handlers: ${list("link_handlers").length}`);
  err(`  build commands: ${list("build").length}`);
  if (!plugin.manifest_path.endsWith(HERDR_MANIFEST_FILE)) {
    err(`  app script: ${plugin.app ? String((plugin.app as Json).script) : "none"}`);
    err(`  methods: ${list("methods").length}`);
    err(`  settings: ${list("settings").length}`);
    err(`  code inside the daemon: ${plugin.daemon ? `${String((plugin.daemon as Json).script)} (runs in the Handler daemon with your permissions)` : "none"}`);
    err(`  handler commands: ${list("commands").map((command) => String(command.name)).join(", ") || "none"}`);
    err(`  config values: ${configLines(plugin.config).length}`);
  }
  for (const build of list("build")) err(`    build${buildSupported(build, plugin, platform) ? "" : ` (skipped on ${platform})`}: ${(build.command as string[]).join(" ")}`);
  for (const startup of list("startup")) err(`    startup: ${(startup.command as string[]).join(" ")}`);
  for (const action of list("actions")) err(`    action ${String(action.id)}: ${((action.command as string[] | undefined) ?? []).join(" ") || "in the app"}`);
  for (const method of list("methods")) err(`    method ${String(method.id)}: ${(method.command as string[]).join(" ")}`);
  for (const event of list("events")) err(`    event ${String(event.on)}: ${(event.command as string[]).join(" ")}`);
  for (const pane of list("panes")) err(`    pane ${String(pane.id)}: ${(pane.command as string[]).join(" ")}`);
  for (const line of configLines(plugin.config)) err(`    config ${line}`);
  for (const warning of plugin.warnings ?? []) err(`  warning: ${warning}`);
  if (existing) err(`  replaces: ${existing.plugin_id} from ${sourceDisplay(existing)}`);
}

function scrubbedEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    const name = key.startsWith(HERDR_ENV_PREFIX) ? key.slice(HERDR_ENV_PREFIX.length) : envName(key);
    if (name !== null && (["SOCKET_PATH", "CLIENT_SOCKET_PATH", "SESSION", "BIN_PATH", "ENV", "WORKSPACE_ID", "TAB_ID", "PANE_ID"].includes(name) || name.startsWith("PLUGIN_"))) {
      delete env[key];
    }
  }
  return env;
}

function tail(buffer: Buffer): { text: string; truncated: boolean } {
  return buffer.length > BUILD_OUTPUT_MAX_BYTES
    ? { text: buffer.subarray(buffer.length - BUILD_OUTPUT_MAX_BYTES).toString("utf8"), truncated: true }
    : { text: buffer.toString("utf8"), truncated: false };
}

async function runBuild(plugin: PluginInfo, root: string, platform: string): Promise<void> {
  const { pluginProgram } = await modules();
  const builds = (plugin.build as Json[] | undefined) ?? [];
  for (const [index, build] of builds.entries()) {
    if (!buildSupported(build, plugin, platform)) continue;
    const command = build.command as string[];
    const context = `error: plugin build failed\n  plugin: ${plugin.plugin_id}\n  build: ${index + 1}/${builds.length}\n  cwd: ${root}\n  command: ${command.join(" ")}\n`;
    if (command.length === 0) throw new CliIoError(`${context}  error: failed to start: build command must not be empty\n`);
    const env = scrubbedEnv();
    const notStarted = (error: unknown) => new CliIoError(`${context}  error: failed to start: ${(error as Error).message}\n`);
    let program: Program;
    try {
      program = pluginProgram(root, command, env);
    } catch (error) {
      throw notStarted(error);
    }
    await new Promise<void>((done, fail) => {
      const child = spawn(program.file, program.args, { ...program.options, cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
      child.on("error", (error) => fail(notStarted(error)));
      child.on("close", (code, signal) => {
        if (code === 0) return done();
        let message = `${context}  status: ${signal ? `signal: ${signal}` : `exit status: ${code}`}\n`;
        for (const [label, chunks] of [["stderr", stderr], ["stdout", stdout]] as const) {
          const captured = tail(Buffer.concat(chunks));
          const text = captured.text.trimEnd();
          if (text.length === 0) continue;
          message += captured.truncated ? `\n${label}: showing last ${BUILD_OUTPUT_MAX_BYTES} bytes; earlier output omitted\n${text}\n` : `\n${label}:\n${text}\n`;
        }
        fail(new CliIoError(message));
      });
    });
  }
}

async function installGithub(source: GithubSource, requestedRef: string | null, yes: boolean, enabled: boolean, updating: PluginInfo | null): Promise<number> {
  const m = await modules();
  const platform = m.currentPlatform();
  const tempRoot = join(m.managedPluginsDir(), `.tmp-${updating ? "update" : "install"}-${process.pid}-${Date.now()}`);
  const checkout = join(tempRoot, "checkout");
  try {
    mkdirSync(checkout, { recursive: true });
    git(checkout, ["init"]);
    git(checkout, ["remote", "add", "origin", `https://github.com/${source.owner}/${source.repo}.git`]);
    git(checkout, ["fetch", "--depth", "1", "origin", requestedRef ?? "HEAD"]);
    git(checkout, ["checkout", "--detach", "FETCH_HEAD"]);
    const commit = git(checkout, ["rev-parse", "HEAD"]);
    const manifestRoot = source.subdir ? join(checkout, source.subdir) : checkout;
    let preview: PluginInfo;
    try {
      preview = m.loadPluginManifest(manifestRoot, enabled);
    } catch (e) {
      throw manifestError(e);
    }
    if (updating && preview.plugin_id !== updating.plugin_id) throw new CliIoError(`update source now contains plugin ${preview.plugin_id}, expected ${updating.plugin_id}`);
    const existing = (await listPlugins(preview.plugin_id)).plugins.find((p) => p.plugin_id === preview.plugin_id) ?? null;
    if (existing && existing.source?.kind !== "github") {
      throw new CliIoError(`plugin ${preview.plugin_id} is already linked from a local path; uninstall/unlink it before installing from GitHub`);
    }
    if (updating && existing?.source?.resolved_commit === commit) {
      out(`${preview.plugin_id} is already up to date.`);
      return 0;
    }
    const sourceInfo: Json = { kind: "github", owner: source.owner, repo: source.repo, subdir: source.subdir, requested_ref: requestedRef, resolved_commit: commit, installed_unix_ms: Date.now() };
    printInstallPreview(preview, sourceInfo, existing, updating !== null, platform);
    if (!yes && !(await confirm(updating ? "Update this plugin?" : "Install this plugin?"))) {
      err(`plugin ${updating ? "update" : "install"} cancelled`);
      return 0;
    }
    const installation = m.createInstallation(preview.plugin_id);
    const finalCheckout = join(installation, "checkout");
    renameSync(checkout, finalCheckout);
    const finalRoot = source.subdir ? join(finalCheckout, source.subdir) : finalCheckout;
    const keptEnabled = (updating ?? existing)?.enabled ?? enabled;
    let plugin: PluginInfo;
    try {
      const relocated = m.loadPluginManifest(finalRoot, keptEnabled);
      try {
        await runBuild(relocated, finalRoot, platform);
      } catch (e) {
        throw new CliIoError(`${(e as Error).message}\nPlugin was not ${updating ? "updated" : "installed"}.`);
      }
      plugin = m.loadPluginManifest(finalRoot, keptEnabled);
      if (JSON.stringify(plugin) !== JSON.stringify(relocated)) throw new CliIoError(`plugin build changed ${basename(plugin.manifest_path)} after install preview; aborting install`);
      if (updating) {
        const current = (await listPlugins(preview.plugin_id)).plugins.find((p) => p.plugin_id === preview.plugin_id);
        if (current?.manifest_path !== updating.manifest_path || JSON.stringify(current.source) !== JSON.stringify(updating.source)) {
          throw new CliIoError(`plugin ${updating.plugin_id} changed while its update was in progress; retry the update`);
        }
      }
    } catch (e) {
      rmSync(installation, { recursive: true, force: true });
      throw e instanceof CliIoError ? e : manifestError(e);
    }
    plugin.source = { ...sourceInfo, managed_path: finalCheckout };
    let linked = false;
    try {
      const response = await sendRequest("cli:plugin", "plugin.link", { path: finalRoot, enabled: keptEnabled, source: plugin.source });
      if (response.error !== undefined) throw new CliIoError(JSON.stringify(response));
      linked = true;
    } catch (e) {
      if (!isConnectionError(e)) throw e;
    }
    if (!linked) await persistOffline(plugin, true);
    out(`${updating ? "Updated" : "Installed"} ${plugin.plugin_id} from ${sourceText(source)}.`);
    out(`Config: ${m.pluginConfigDir(plugin.plugin_id)}`);
    await m.cleanInstallations().catch((e: Error) => err(`Plugin cleanup deferred: ${e.message}`));
    return 0;
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

async function pluginInstall(args: string[]): Promise<number> {
  let sourceArg: string | null = null;
  let requestedRef: string | null = null;
  let yes = false;
  let source: GithubSource;
  try {
    for (let i = 0; i < args.length; ) {
      const arg = args[i]!;
      if (arg === "--ref") {
        const value = args[i + 1];
        if (value === undefined) throw new UsageMessage("missing value for --ref");
        requestedRef = value;
        i += 2;
      } else if (arg === "--yes" || arg === "-y") {
        yes = true;
        i += 1;
      } else if (arg.startsWith("-") || sourceArg !== null) throw new UsageMessage(`unknown option: ${arg}`);
      else {
        sourceArg = arg;
        i += 1;
      }
    }
    if (sourceArg === null) throw new UsageMessage(INSTALL_USAGE);
    source = parseGithubSource(sourceArg);
  } catch (e) {
    if (e instanceof UsageMessage) {
      err(e.message);
      return 2;
    }
    throw e;
  }
  if (!yes && !process.stdin.isTTY) {
    err("remote plugin install requires --yes when stdin is not interactive");
    return 2;
  }
  try {
    return await installGithub(source, requestedRef, yes, true, null);
  } catch (e) {
    if (e instanceof ReportedError) throw e;
    err((e as Error).message);
    return 1;
  }
}

async function pluginUpdate(args: string[]): Promise<number> {
  const targets: string[] = [];
  let yes = false;
  for (const arg of args) {
    if (arg === "--yes" || arg === "-y") yes = true;
    else if (arg.startsWith("-")) {
      err(`unknown option: ${arg}`);
      return 2;
    } else targets.push(arg);
  }
  const installed = (await listPlugins(null)).plugins;
  let selected: PluginInfo[];
  if (targets.length === 0) selected = installed.filter((p) => p.source?.kind === "github");
  else {
    selected = [];
    for (const target of targets) {
      let plugin: PluginInfo | undefined;
      if (target.includes("/")) {
        let source: GithubSource;
        try {
          source = parseGithubSource(target);
        } catch (e) {
          err((e as Error).message);
          return 2;
        }
        plugin = installed.find((p) => matchesSource(p, source));
      } else plugin = installed.find((p) => p.plugin_id === target);
      if (!plugin) {
        err(`plugin not installed: ${target}`);
        return 1;
      }
      if (plugin.source?.kind !== "github") {
        err(`plugin is locally linked and cannot be updated: ${target}`);
        return 1;
      }
      if (!selected.some((p) => p.plugin_id === plugin!.plugin_id)) selected.push(plugin);
    }
  }
  if (selected.length === 0) {
    out("No GitHub-managed plugins installed.");
    return 0;
  }
  if (!yes && !process.stdin.isTTY) {
    err("plugin update requires --yes when stdin is not interactive");
    return 2;
  }
  let exit = 0;
  for (const plugin of selected) {
    const s = plugin.source ?? {};
    if (typeof s.owner !== "string" || typeof s.repo !== "string") {
      err(`error updating ${plugin.plugin_id}: installed GitHub plugin has no source ${typeof s.owner !== "string" ? "owner" : "repository"}`);
      exit = 1;
      continue;
    }
    try {
      exit = Math.max(exit, await installGithub({ owner: s.owner, repo: s.repo, subdir: (s.subdir as string | undefined) ?? null }, (s.requested_ref as string | undefined) ?? null, yes, plugin.enabled, plugin));
    } catch (e) {
      if (e instanceof ReportedError) throw e;
      err(`error updating ${plugin.plugin_id}: ${(e as Error).message}`);
      exit = 1;
    }
  }
  return exit;
}

async function pluginUninstall(args: string[]): Promise<number> {
  if (args.length !== 1) {
    err("usage: handler plugin uninstall <plugin_id|owner/repo[/subdir...]>");
    return 2;
  }
  const target = args[0]!;
  let pluginId = target;
  try {
    const source = parseGithubSource(target);
    const existing = (await listPlugins(null)).plugins.find((p) => matchesSource(p, source));
    if (!existing) {
      err(`plugin not installed: ${sourceText(source)}`);
      return 1;
    }
    pluginId = existing.plugin_id;
  } catch (e) {
    if (!(e instanceof UsageMessage)) throw e;
  }
  try {
    const response = await sendRequest("cli:plugin", "plugin.unlink", { plugin_id: pluginId });
    if (response.error !== undefined) return printResponse(response);
    if ((response.result as Json).removed === false) {
      err(`plugin not installed: ${target}`);
      return 1;
    }
  } catch (e) {
    if (!isConnectionError(e)) throw e;
    const m = await modules();
    pluginId = installedId(m, pluginId);
    const removed = m.updateRegistry((plugins) => plugins.delete(pluginId));
    if (!removed) {
      err(`plugin not installed: ${target}`);
      return 1;
    }
  }
  out(`Uninstalled ${pluginId}.`);
  return 0;
}

async function pluginLogList(args: string[]): Promise<number> {
  let pluginId: string | null = null;
  let limit: number | null = null;
  for (let i = 0; i < args.length; ) {
    const arg = args[i]!;
    if (arg === "list" && i === 0) i += 1;
    else if (arg === "--plugin") {
      const value = requiredValue(args, i, arg);
      if (value === null) return 2;
      pluginId = value;
      i += 2;
    } else if (arg === "--limit") {
      const value = requiredValue(args, i, arg);
      if (value === null) return 2;
      if (!/^\+?\d+$/.test(value)) {
        err(`invalid --limit value: ${value}`);
        return 2;
      }
      limit = Number(value);
      i += 2;
    } else {
      err(`unknown option: ${arg}`);
      return 2;
    }
  }
  return printPluginResponse("plugin.log.list", { plugin_id: pluginId, limit });
}

async function pluginAction(args: string[]): Promise<number> {
  const rest = args.slice(1);
  if (args[0] === "list" || args[0] === "invoke") {
    let pluginId: string | null = null;
    const start = args[0] === "invoke" ? 1 : 0;
    if (args[0] === "invoke" && rest[0] === undefined) {
      err("usage: handler plugin action invoke <action_id> [--plugin ID]");
      return 2;
    }
    for (let i = start; i < rest.length; ) {
      const arg = rest[i]!;
      if (arg !== "--plugin") {
        err(`unknown option: ${arg}`);
        return 2;
      }
      const value = requiredValue(rest, i, arg);
      if (value === null) return 2;
      pluginId = value;
      i += 2;
    }
    if (args[0] === "list") return printPluginResponse("plugin.action.list", { plugin_id: pluginId });
    return printPluginResponse("plugin.action.invoke", {
      action_id: rest[0],
      plugin_id: pluginId,
      context: {
        workspace_id: null,
        workspace_label: null,
        workspace_cwd: null,
        worktree: null,
        tab_id: null,
        tab_label: null,
        focused_pane_id: null,
        focused_pane_cwd: null,
        focused_pane_agent: null,
        focused_pane_status: null,
        selected_text: null,
        invocation_source: "cli",
        correlation_id: null,
        clicked_url: null,
        link_handler_id: null,
      },
    });
  }
  err("handler plugin action commands:");
  err("  handler plugin action list [--plugin ID]");
  err("  handler plugin action invoke <action_id> [--plugin ID]");
  return ["help", "--help", "-h"].includes(args[0] ?? "") ? 0 : 2;
}

function parsePopupSize(value: string, flag: string): number | string | null {
  const bad = "must be a number of cells or a percentage like 80%";
  if (value.endsWith("%")) {
    const raw = value.slice(0, -1);
    if (!/^\+?\d+$/.test(raw) || Number(raw) > 255) {
      err(`${flag} ${bad}`);
      return null;
    }
    const percent = Number(raw);
    if (percent < 1 || percent > 100) {
      err(`${flag} percentage must be between 1% and 100%`);
      return null;
    }
    return `${percent}%`;
  }
  if (!/^\+?\d+$/.test(value) || Number(value) > 65535) {
    err(`${flag} ${bad}`);
    return null;
  }
  return Number(value);
}

async function pluginPane(args: string[]): Promise<number> {
  const rest = args.slice(1);
  if (args[0] === "focus" || args[0] === "close") {
    if (rest.length !== 1) {
      err(`usage: handler plugin pane ${args[0]} <pane_id>`);
      return 2;
    }
    return printPluginResponse(`plugin.pane.${args[0]}`, { pane_id: rest[0] });
  }
  if (args[0] !== "open") {
    err("handler plugin pane commands:");
    err(
      "  handler plugin pane open --plugin ID --entrypoint ID [--placement overlay|popup|split|tab|zoomed] [--width SIZE] [--height SIZE] [--workspace ID] [--target-pane PANE] [--direction right|down] [--cwd PATH] [--env KEY=VALUE] [--focus|--no-focus]",
    );
    err("  handler plugin pane focus <pane_id>");
    err("  handler plugin pane close <pane_id>");
    return ["help", "--help", "-h"].includes(args[0] ?? "") ? 0 : 2;
  }
  const params: Json = { focus: true };
  const env: Record<string, string> = {};
  for (let i = 0; i < rest.length; ) {
    const arg = rest[i]!;
    if (arg === "--focus" || arg === "--no-focus") {
      params.focus = arg === "--focus";
      i += 1;
      continue;
    }
    const keys: Record<string, string> = { "--plugin": "plugin_id", "--entrypoint": "entrypoint", "--placement": "placement", "--width": "width", "--height": "height", "--workspace": "workspace_id", "--target-pane": "target_pane_id", "--direction": "direction", "--cwd": "cwd", "--env": "env" };
    if (!(arg in keys)) {
      err(`unknown option: ${arg}`);
      return 2;
    }
    const value = requiredValue(rest, i, arg);
    if (value === null) return 2;
    i += 2;
    if (arg === "--placement") {
      const placement = value === "fullscreen" ? "zoomed" : value;
      if (!["overlay", "popup", "split", "tab", "zoomed"].includes(placement)) {
        err(`invalid pane placement: ${value}`);
        return 2;
      }
      params.placement = placement;
    } else if (arg === "--width" || arg === "--height") {
      const size = parsePopupSize(value, arg);
      if (size === null) return 2;
      params[keys[arg]!] = size;
    } else if (arg === "--direction") {
      if (value !== "right" && value !== "down") {
        err(`invalid split direction: ${value}`);
        return 2;
      }
      params.direction = value;
    } else if (arg === "--env") {
      try {
        const [key, val] = parseEnvAssignment(value);
        env[key] = val;
      } catch (e) {
        if (e instanceof UsageMessage) {
          err(e.message);
          return 2;
        }
        throw e;
      }
    } else params[keys[arg]!] = value;
  }
  if (params.plugin_id === undefined) {
    err("missing required --plugin");
    return 2;
  }
  if (params.entrypoint === undefined) {
    err("missing required --entrypoint");
    return 2;
  }
  params.env = env;
  return printPluginResponse("plugin.pane.open", params);
}

function printPluginHelp(): void {
  for (const line of [
    "handler plugin commands:",
    "  handler plugin install <owner>/<repo>[/subdir...] [--ref REF] [--yes]",
    "  handler plugin update [<plugin_id|owner/repo[/subdir...]>...] [--yes]",
    "  handler plugin uninstall <plugin_id|owner/repo[/subdir...]>",
    "  handler plugin link <path> [--disabled]",
    "  handler plugin list [--plugin ID] [--json]",
    "  handler plugin new <plugin_id> [<folder>] [--kind screen|theme|game|command|wrap]",
    "  handler plugin check <folder>",
    "  handler plugin config-dir <plugin_id>",
    "  handler plugin settings <plugin_id>",
    "  handler plugin unlink <plugin_id>",
    "  handler plugin enable <plugin_id>",
    "  handler plugin disable <plugin_id>",
    "  handler plugin action <list|invoke>",
    "  handler plugin log list [--plugin ID] [--limit N]",
    "  handler plugin pane <open|focus|close>",
  ])
    err(line);
}
