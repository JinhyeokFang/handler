import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { configPath, sessionDataDir, writeConfigText, type HerdrImportPicks, type HerdrImportPreview, type HerdrImportResult } from "@handler/shared";
import { tr } from "@handler/shared/i18n";
import type { Daemon, Params } from "../daemon.js";
import { optBool, optStr, strArray } from "../methods/params.js";
import { ApiFailure } from "../state.js";
import { addConfig, planConfig, type ConfigPart, type ConfigPlan } from "./config.js";
import { herdrFolder, readSessions, type HerdrFolder } from "./folder.js";
import { addPlugin, brokenPlugin, planPlugins, type PluginPlan } from "./plugins.js";
import { undoAll, type Undo } from "./undo.js";
import { addWorkspaces, planWorkspaces, type WorkspacePlan } from "./workspaces.js";

interface Plan {
  folder: HerdrFolder;
  config: ConfigPlan;
  workspaces: WorkspacePlan[];
  plugins: PluginPlan[];
  problems: string[];
}

function recordPath(): string {
  return join(sessionDataDir(), "herdr-import.json");
}

function readRecord(): Record<string, string> {
  return existsSync(recordPath()) ? (JSON.parse(readFileSync(recordPath(), "utf8")) as Record<string, string>) : {};
}

async function writeRecord(record: Record<string, string>): Promise<void> {
  const temp = `${recordPath()}.${process.pid}.tmp`;
  await mkdir(dirname(temp), { recursive: true });
  await writeFile(temp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  await rename(temp, recordPath());
}

async function planImport(daemon: Daemon, from: string | null): Promise<Plan> {
  const folder = herdrFolder(from);
  const { sessions, problems } = await readSessions(folder);
  const plugins = planPlugins(folder);
  const none = (): ConfigPart => ({ count: 0, kept: [], unsupported: [], leaves: [], commands: [] });
  let config: ConfigPlan = { settings: none(), keys: none() };
  try {
    config = planConfig(folder.configFile);
  } catch (error) {
    problems.push(`${folder.configFile}: ${(error as Error).message}`);
  }
  return { folder, config, workspaces: planWorkspaces(daemon, folder, sessions, readRecord()), plugins: plugins.plugins, problems: [...problems, ...plugins.problems] };
}

function preview({ folder, config, workspaces, plugins, problems }: Plan): HerdrImportPreview {
  const values = ({ count, kept, unsupported }: ConfigPart) => ({ count, kept, unsupported });
  return {
    from: folder.dir,
    settings: values(config.settings),
    keys: values(config.keys),
    workspaces: workspaces.map(({ key, session, label, cwd, tabs, imported }) => ({ key, session, label, cwd, tabs, imported })),
    plugins: plugins.map(({ id, name, version, enabled, state, reason }) => ({ id, name, version, enabled, state, reason })),
    problems,
  };
}

function leftConfig(part: ConfigPart): HerdrImportResult["left"] {
  return [
    ...(part.kept.length > 0 ? [{ what: part.kept.join(", "), why: tr("herdr_import.kept") }] : []),
    ...(part.unsupported.length > 0 ? [{ what: part.unsupported.join(", "), why: tr("herdr_import.unsupported") }] : []),
  ];
}

function leftFiles({ dir, stateDir }: HerdrFolder): HerdrImportResult["left"] {
  const rules = join(dir, "agent-detection");
  const machines = stateDir && join(stateDir, "client", "endpoints.json");
  return [
    ...(existsSync(rules) && readdirSync(rules).length > 0 ? [{ what: rules, why: tr("herdr_import.detection_rules") }] : []),
    ...(machines && existsSync(machines) ? [{ what: machines, why: tr("herdr_import.machines") }] : []),
  ];
}

async function run(daemon: Daemon, plan: Plan, picks: HerdrImportPicks): Promise<HerdrImportResult> {
  const parts = [...(picks.settings ? [plan.config.settings] : []), ...(picks.keys ? [plan.config.keys] : [])];
  const plugins = plan.plugins.filter((plugin) => plugin.state === "new" && picks.plugins.includes(plugin.id));
  const workspaces = plan.workspaces.filter((workspace) => !workspace.imported && picks.workspaces.includes(workspace.key));
  const result: HerdrImportResult = { settings: picks.settings ? plan.config.settings.count : 0, keys: picks.keys ? plan.config.keys.count : 0, workspaces: [], agents: 0, plugins: plugins.map((plugin) => plugin.id), left: [] };
  const undo: Undo = [];
  try {
    for (const plugin of plugins) await addPlugin(daemon, plan.folder, plugin, undo);
    if (parts.some((part) => part.count > 0)) {
      const { before, clashes } = addConfig(parts);
      undo.push(async () => {
        if (before === null) await rm(configPath(), { force: true });
        else writeConfigText(before);
        await daemon.dispatch("server.reload_config", {}, { clientId: null });
      });
      await daemon.dispatch("server.reload_config", {}, { clientId: null });
      result.left.push(...clashes.map((line) => ({ what: line, why: tr("herdr_import.key_clash") })));
    }
    if (workspaces.length > 0) {
      const recorded = existsSync(recordPath());
      const record = readRecord();
      undo.push(() => (recorded ? writeRecord(record) : rm(recordPath(), { force: true })));
      const added = addWorkspaces(daemon, workspaces, picks.agents, undo);
      await writeRecord({ ...record, ...Object.fromEntries(added.workspaces.map((workspace, at) => [workspaces[at]!.key, workspace.id])) });
      result.workspaces = added.workspaces.map((workspace, at) => ({ workspace_id: workspace.id, label: workspaces[at]!.label }));
      result.agents = added.agents;
      result.left.push(...added.left);
    }
  } catch (error) {
    await undoAll(undo);
    throw new ApiFailure("herdr_import_failed", tr("herdr_import.failed", { reason: (error as Error).message }));
  }
  const first = result.workspaces[0];
  if (first) {
    daemon.state.focusWorkspace(first.workspace_id);
    daemon.publish("workspace_focused", { workspace_id: first.workspace_id });
    daemon.scheduleSave();
  }
  result.left.push(...parts.flatMap(leftConfig), ...plan.plugins.filter((plugin) => plugin.state === "broken").map(brokenPlugin), ...leftFiles(plan.folder), ...plan.problems.map((what) => ({ what, why: tr("herdr_import.unreadable") })));
  return result;
}

export function registerImportMethods(daemon: Daemon): void {
  let running = false;
  const from = (params: Params) => optStr(params, "from");
  daemon.registerMethods({
    "import.herdr.preview": async (params) => ({ type: "herdr_import_preview", preview: preview(await planImport(daemon, from(params))) }),

    "import.herdr.run": async (params) => {
      if (running) throw new ApiFailure("herdr_import_running", tr("herdr_import.running"));
      running = true;
      try {
        const picks = { settings: optBool(params, "settings"), keys: optBool(params, "keys"), agents: optBool(params, "agents"), workspaces: strArray(params, "workspaces", true), plugins: strArray(params, "plugins", true) };
        return { type: "herdr_import_done", result: await run(daemon, await planImport(daemon, from(params)), picks) };
      } finally {
        running = false;
      }
    },
  });
}
