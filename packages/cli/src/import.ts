import { createInterface } from "node:readline/promises";
import { agentDisplayName, herdrImportLeft, type HerdrImportPicks, type HerdrImportPreview, type HerdrImportResult } from "@handler/shared";
import { tr } from "@handler/shared/i18n";
import { ensureProtocolCompatible, err, out, printResponse, sendRequest, shortenHome } from "./common.js";

const USAGE = "usage: handler import herdr [--from <herdr dir>] [--pick <numbers> | --all] [--no-agents] [--dry-run]";

interface Choice {
  line: string;
  pick(picks: HerdrImportPicks): void;
}

interface Options {
  from: string | null;
  pick: string | null;
  all: boolean;
  agents: boolean;
  dryRun: boolean;
}

function parseOptions(args: string[]): Options | string {
  const options: Options = { from: null, pick: null, all: false, agents: true, dryRun: false };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--all") options.all = true;
    else if (arg === "--no-agents") options.agents = false;
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--from" || arg === "--pick") {
      const value = args[(i += 1)];
      if (value === undefined) return `missing value for ${arg}`;
      if (arg === "--from") options.from = value;
      else options.pick = value;
    } else return `unknown option: ${arg}`;
  }
  return options.all && options.pick !== null ? "--all and --pick cannot be used together" : options;
}

export function importChoices(preview: HerdrImportPreview): Choice[] {
  const choices: Choice[] = [];
  if (preview.settings.count > 0) choices.push({ line: `${tr("herdr_import.settings")}  ${tr("herdr_import.values", { count: preview.settings.count })}`, pick: (picks) => (picks.settings = true) });
  if (preview.keys.count > 0) choices.push({ line: `${tr("herdr_import.keys")}  ${tr("herdr_import.key_values", { count: preview.keys.count })}`, pick: (picks) => (picks.keys = true) });
  for (const { key, label, cwd, session, tabs, imported } of preview.workspaces) {
    if (imported) continue;
    const agents = [...new Set(tabs.flatMap((tab) => tab.agents))].map(agentDisplayName);
    const size = tr("herdr_import.team_size", { tabs: tabs.length, panes: tabs.reduce((sum, tab) => sum + tab.panes, 0) });
    const details = [size, ...agents, ...(session ? [tr("herdr_import.session", { name: session })] : []), shortenHome(cwd)].join(" · ");
    choices.push({ line: `${tr("herdr_import.teams")}  ${label}  ${details}`, pick: (picks) => picks.workspaces.push(key) });
  }
  for (const { id, name, version, enabled, state } of preview.plugins) {
    if (state === "new") choices.push({ line: `${tr("herdr_import.plugins")}  ${name} ${version}${enabled ? "" : ` · ${tr("herdr_import.disabled")}`}`, pick: (picks) => picks.plugins.push(id) });
  }
  return choices;
}

export function pickedChoices(choices: Choice[], answer: string, agents: boolean): HerdrImportPicks {
  const picks: HerdrImportPicks = { settings: false, keys: false, workspaces: [], agents, plugins: [] };
  const numbers = answer.trim() ? answer.split(",").map((part) => part.trim()) : choices.map((_, index) => String(index + 1));
  for (const number of new Set(numbers)) {
    const choice = /^\d+$/.test(number) ? choices[Number(number) - 1] : undefined;
    if (!choice) throw new Error(tr("herdr_import.cli_bad_pick", { number }));
    choice.pick(picks);
  }
  return picks;
}

function printResult({ settings, keys, workspaces, agents, plugins, left }: HerdrImportResult): void {
  out(tr("herdr_import.done"));
  if (workspaces.length > 0) out(`  ${tr("herdr_import.brought_teams", { names: workspaces.map((workspace) => workspace.label).join(", ") })}`);
  if (agents > 0) out(`  ${tr("herdr_import.brought_agents", { count: agents })}`);
  if (settings > 0) out(`  ${tr("herdr_import.brought_settings", { count: settings })}`);
  if (keys > 0) out(`  ${tr("herdr_import.brought_keys", { count: keys })}`);
  if (plugins.length > 0) out(`  ${tr("herdr_import.brought_plugins", { names: plugins.join(", ") })}`);
  if (left.length === 0) return;
  out("");
  out(tr("herdr_import.left"));
  for (const { what, why } of left) out(`  ${what}\n    ${why}`);
}

export async function runImportCommand(args: string[]): Promise<number> {
  if (args[0] !== "herdr") {
    err(USAGE);
    return 2;
  }
  const options = parseOptions(args.slice(1));
  if (typeof options === "string") {
    err(`error: ${options}`);
    err(USAGE);
    return 2;
  }
  await ensureProtocolCompatible("cli:import:herdr");
  const answer = await sendRequest("cli:import:herdr", "import.herdr.preview", { from: options.from });
  if (answer.error) return printResponse(answer);
  const { preview } = answer.result as { preview: HerdrImportPreview };
  for (const problem of preview.problems) err(`${tr("herdr_import.unreadable")} ${problem}`);
  if (!herdrImportLeft(preview)) {
    out(tr("herdr_import.cli_none", { path: shortenHome(preview.from) }));
    return 0;
  }
  const choices = importChoices(preview);
  for (const [index, { line }] of choices.entries()) out(`${String(index + 1).padStart(3)}. ${line}`);
  if (options.dryRun) return 0;
  let given = options.all ? "" : options.pick;
  if (given === null) {
    if (!process.stdin.isTTY) {
      err(tr("herdr_import.cli_need_pick"));
      return 2;
    }
    out("");
    out(tr("herdr_import.cli_pick"));
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    given = await terminal.question("> ");
    terminal.close();
    if (given.trim().toLowerCase() === "q") return 0;
  }
  let picks: HerdrImportPicks;
  try {
    picks = pickedChoices(choices, given, options.agents);
  } catch (error) {
    err((error as Error).message);
    return 2;
  }
  const done = await sendRequest("cli:import:herdr", "import.herdr.run", { from: options.from, ...picks });
  if (done.error) return printResponse(done);
  out("");
  printResult((done.result as { result: HerdrImportResult }).result);
  return 0;
}
