import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Daemon } from "../daemon.js";
import { SessionState } from "../state.js";
import { registerPluginMethods } from "./index.js";
import { loadPluginManifest } from "./manifest.js";
import { writeRegistry } from "./registry.js";
import type { PluginInvocationContext } from "./types.js";

const base = realpathSync.native(mkdtempSync(join(tmpdir(), "handler-pane-folder-")));
process.env.HANDLER_CONFIG_DIR = join(base, "config");

const [root, team, other] = ["plugin", "team", "other"].map((name) => {
  mkdirSync(join(base, name));
  return join(base, name);
}) as [string, string, string];

const pane = (id: string, rest = "") => `[[panes]]\nid = "${id}"\ntitle = "${id}"\nplacement = "tab"\n${rest}`;
writeFileSync(join(root, "app.js"), "");
writeFileSync(join(root, "handler-plugin.toml"), `id = "t.folders"\nname = "T"\nversion = "0.1.0"\n[app]\nscript = "app.js"\n${pane("view")}${pane("run", `command = [${JSON.stringify(process.execPath)}, "serve.js"]\n`)}`);
writeRegistry([loadPluginManifest(root, true)]);

const state = new SessionState();
const { workspace } = state.createWorkspace(null, { cwd: other }, true);
const daemon = new Daemon(state, { socketPath: join(base, "none.sock"), sessionPath: join(base, "none.json"), binPath: null });
daemon.spawnTerminal = () => undefined;
registerPluginMethods(daemon);

async function open(entrypoint: string, folders: Record<string, string | null>, placement = "tab") {
  const at = placement === "tab" ? { workspace_id: workspace.id } : {};
  const result = (await daemon.dispatch("plugin.pane.open", { plugin_id: "t.folders", entrypoint, placement, ...at, ...folders }, { clientId: null })) as unknown as { plugin_pane: { pane: { pane_id: string } } };
  const opened = state.pane(result.plugin_pane.pane.pane_id);
  const env = daemon.paneEnv.get(opened.id);
  const context = env && (JSON.parse(env.HANDLER_PLUGIN_CONTEXT_JSON!) as PluginInvocationContext);
  return { cwd: opened.cwd, given: (opened.plugin!.params as { cwd: string } | undefined)?.cwd, pwd: env?.PWD, team: context?.workspace_cwd };
}

test("a pane that runs a command runs in the plugin folder and is told the team's folder", async () => {
  for (const placement of ["tab", "split"]) assert.deepEqual(await open("run", { folder: team }, placement), { cwd: root, given: undefined, pwd: root, team });
  assert.deepEqual(await open("run", { folder: null }), { cwd: root, given: undefined, pwd: root, team: other });
});

test("a pane that runs a command runs elsewhere only when a folder to run in is asked for", async () => {
  assert.deepEqual(await open("run", { cwd: other, folder: team }), { cwd: other, given: undefined, pwd: other, team });
});

test("a pane that only shows a view belongs to the team's folder", async () => {
  assert.deepEqual(await open("view", { folder: team }), { cwd: team, given: team, pwd: undefined, team: undefined });
  assert.deepEqual(await open("view", { cwd: other, folder: team }), { cwd: other, given: other, pwd: undefined, team: undefined });
  assert.deepEqual(await open("view", {}), { cwd: root, given: root, pwd: undefined, team: undefined });
});
