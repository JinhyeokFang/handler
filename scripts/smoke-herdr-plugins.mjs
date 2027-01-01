import { execFile, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { root, testEnv } from "./test-env.mjs";

const run = promisify(execFile);
const fixture = join(root, "scripts", "fixtures", "herdr-plugin");
const PLUGIN = "example.fixture";
const herdrOnly = ["HERDR_CONFIG_PATH"];

const env = await testEnv("smoke-herdr-plugins");
const { ClientConnection, ensureDaemon, requestOnce, requestResponse } = env.shared;
process.env.HANDLER_BUNDLED_PLUGINS_DIR = "";
const config = join(env.configDir, "config.toml");
writeFileSync(config, "onboarding = false\n");
writeFileSync(join(env.home, ".zshrc"), "PS1='$ '\npath=(~/own $path)\n");
writeFileSync(join(env.home, ".bashrc"), "PS1='$ '\nPATH=~/own:$PATH\n");
mkdirSync(join(env.home, "own"));
writeFileSync(join(env.home, "own", "herdr"), "#!/bin/sh\necho own herdr\n", { mode: 0o755 });
const state = join(env.configDir, "state", "plugins", PLUGIN);
const dumpsDir = join(state, "dumps");
const herdr = join(root, "packages", "daemon", "shell", "herdr", "herdr");

let wrong = 0;
let count = 0;
const check = (label, ok, detail = "") => {
  count += 1;
  if (!ok) wrong += 1;
  const text = typeof detail === "string" ? detail : JSON.stringify(detail);
  console.log(`${ok ? "ok" : "FAIL"} ${label}${!ok && text ? `\n    ${text.slice(0, 900)}` : ""}`);
};
const until = async (read, ms = 6000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) {
    const value = await read();
    if (value) return value;
  }
  return null;
};
const cli = async (...args) => {
  const options = args.at(-1)?.env ? args.pop() : {};
  try {
    const { stdout, stderr } = await run(herdr, args, { env: { ...process.env, ...options.env }, cwd: env.home });
    return { code: 0, stdout, stderr, json: () => JSON.parse(stdout) };
  } catch (err) {
    return { code: err.code, stdout: err.stdout ?? "", stderr: err.stderr ?? "", json: () => JSON.parse(err.stderr || err.stdout) };
  }
};
const code = async (method, params) => (await requestResponse(method, params, "code")).error?.code ?? "ok";
const dumps = () => (existsSync(dumpsDir) ? readdirSync(dumpsDir).filter((name) => name.endsWith(".json")).map((name) => env.readJson(join(dumpsDir, name))) : []);
const dumped = (match) => until(() => dumps().find(match));
const context = (dump) => JSON.parse(dump.env.HERDR_PLUGIN_CONTEXT_JSON);
const logs = async (limit = 200) => (await requestOnce("plugin.log.list", { plugin_id: PLUGIN, limit })).logs;
const logOf = (action) => until(async () => (await logs()).findLast((log) => log.action_id === action && log.status !== "running"));
const read = async (paneId) => (await requestOnce("pane.read", { pane_id: paneId, source: "visible" })).read.text;
const panes = async () => (await requestOnce("pane.list", {})).panes;
const installations = () => {
  const root = join(env.configDir, "plugins", "github-installations");
  return existsSync(root) ? readdirSync(root).flatMap((id) => readdirSync(join(root, id)).map((name) => join(root, id, name, "checkout"))).filter(existsSync) : [];
};
const forget = () => rmSync(dumpsDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });

function copyPlugin(name, change = (text) => text) {
  const folder = env.work("made", name);
  cpSync(fixture, folder, { recursive: true });
  const manifest = join(folder, "herdr-plugin.toml");
  writeFileSync(manifest, change(readFileSync(manifest, "utf8")));
  return folder;
}

const sections = {
  async manifest(folder) {
    const linked = await cli("plugin", "link", folder);
    const plugin = linked.json().result?.plugin;
    check("links an unchanged herdr-plugin.toml", linked.code === 0 && plugin?.plugin_id === PLUGIN, linked.stderr);
    check("unknown events only leave a warning", JSON.stringify(plugin?.warnings) === '["unknown event \'pane.updated\'"]', plugin?.warnings);
    check("every item is read", plugin?.actions.length === 7 && plugin.events.length === 12 && plugin.panes.length === 3 && plugin.link_handlers.length === 2 && plugin.startup.length === 1 && plugin.build.length === 2, plugin);
    check("missing values aren't written as null", !JSON.stringify({ actions: plugin?.actions, panes: plugin?.panes }).includes("null"), plugin?.panes);
    const bad = (name, change) => cli("plugin", "link", copyPlugin(name, change)).then((answer) => answer.json().error?.code);
    check("a plugin that needs a newer herdr is refused", (await bad("newer", (text) => text.replace('"0.9.0"', '"99.0.0"'))) === "plugin_requires_newer_herdr");
    check("empty platforms are refused", (await bad("platforms", (text) => text.replace(/^platforms = .*/m, "platforms = []"))) === "invalid_plugin_platform");
    check("a link to a missing action is refused", (await bad("link", (text) => text.replaceAll('action = "open-link"', 'action = "gone"'))) === "invalid_plugin_link_handler_action");
    check("a size on a pane that isn't a popup is refused", (await bad("size", (text) => text.replace('placement = "popup"', 'placement = "split"'))) === "invalid_plugin_pane_size");
    const listed = await cli("plugin", "list");
    check("plugin list shows names and states", listed.stdout.includes(`- ${PLUGIN} (Herdr Fixture) enabled [local:${folder}; 1 warning(s)]`), listed.stdout);
    check("config-dir makes the config folder", existsSync((await cli("plugin", "config-dir", PLUGIN)).stdout.trim()));
  },

  async actions(folder, base) {
    forget();
    const invoked = (await cli("plugin", "action", "invoke", `${PLUGIN}.dump`)).json().result;
    check("the answer to an action has its context and log", invoked?.context.invocation_source === "cli" && invoked.context.correlation_id === "cli:plugin" && invoked.log.status === "running", invoked);
    const dump = await dumped((entry) => entry.kind === "action");
    const names = Object.keys(dump?.env ?? {}).filter((key) => key.startsWith("HERDR_"));
    check("every HERDR_ variable equals its HANDLER_ pair", names.length > 0 && names.every((key) => herdrOnly.includes(key) || key === "HERDR_BIN_PATH" || dump.env[key] === dump.env[key.replace("HERDR_", "HANDLER_")]), dump?.env);
    const expected = ["BIN_PATH", "CONFIG_PATH", "ENV", "PANE_ID", "PLUGIN_ACTION_ID", "PLUGIN_CONFIG_DIR", "PLUGIN_CONTEXT_JSON", "PLUGIN_ID", "PLUGIN_ROOT", "PLUGIN_STATE_DIR", "SOCKET_PATH", "TAB_ID", "WORKSPACE_ID"];
    check("only names herdr gives are given as HERDR_", JSON.stringify(names.sort()) === JSON.stringify(expected.map((name) => `HERDR_${name}`)), names);
    check("it runs in the plugin folder", dump?.cwd === folder && dump.env.HERDR_PLUGIN_ROOT === folder, dump);
    check("the pane, tab, and workspace IDs are the current ones", dump?.env.HERDR_PANE_ID === base.pane && dump.env.HERDR_TAB_ID === base.tab && dump.env.HERDR_WORKSPACE_ID === base.workspace, dump?.env);
    check("the config file path is Handler's", dump?.env.HERDR_CONFIG_PATH === config, dump?.env.HERDR_CONFIG_PATH);
    const given = dump && context(dump);
    check("the context JSON has only items with values", given?.focused_pane_cwd === base.cwd && given.workspace_label === "one" && !("selected_text" in given) && !Object.values(given).includes(null), given);
    await requestOnce("plugin.action.invoke", { action_id: "dump", plugin_id: PLUGIN, context: { selected_text: "고른 글", invocation_source: "keybinding" } });
    const selected = await dumped((entry) => context(entry).selected_text === "고른 글");
    check("selected text is passed on", selected !== null && context(selected).invocation_source === "keybinding");
    await cli("plugin", "action", "invoke", "call-back", "--plugin", PLUGIN);
    const called = await logOf("call-back");
    check("herdr called by a plugin reaches Handler", called?.status === "succeeded" && env.readJson(join(state, "by-path.json")).result.panes.some((pane) => pane.pane_id === base.pane) && env.readJson(join(state, "by-name.json")).result.workspaces.length > 0, called);
    await cli("plugin", "action", "invoke", "loud", "--plugin", PLUGIN);
    const loud = await logOf("loud");
    check("a failed command keeps its exit code and cut output", loud?.status === "failed" && loud.exit_code === 3 && loud.stderr.trim() === "bad" && loud.stdout.length < 70_000 && /truncated plugin output after 65536 bytes/.test(loud.stdout), { ...loud, stdout: loud?.stdout?.length });
    await cli("plugin", "action", "invoke", "missing", "--plugin", PLUGIN);
    const missing = await logOf("missing");
    check("a missing program is an error", missing?.status === "failed" && Boolean(missing.error), missing);
    check("an action for another operating system is refused", (await cli("plugin", "action", "invoke", "windows-only", "--plugin", PLUGIN)).json().error.code === "platform_unsupported");
    check("a missing action is reported", (await cli("plugin", "action", "invoke", "nope")).json().error.code === "plugin_action_not_found");
  },

  async scope(_folder, base) {
    await requestOnce("pane.send_input", { pane_id: base.pane, text: 'clear; echo "names:$(env | grep -c ^HERDR_):$(command -v herdr | grep -c /herdr/herdr)"', keys: ["Enter"] });
    check("ordinary panes have neither HERDR_ nor Handler's herdr", (await until(async () => /names:0:0/.test(await read(base.pane)))) !== null, await read(base.pane));
    const own = env.work("made", "own");
    writeFileSync(join(own, "handler-plugin.toml"), 'id = "example.own"\nname = "Own"\nversion = "0.1.0"\nplatforms = ["macos", "linux"]\n\n[[actions]]\nid = "env"\ntitle = "Env"\ncommand = ["sh", "-c", "env | grep ^HERDR_; command -v herdr | grep /herdr/herdr; echo own-$HANDLER_PLUGIN_ID"]\n\n[[panes]]\nid = "shell"\ntitle = "Shell"\nplacement = "split"\ncommand = ["sh", "-c", "echo names:$(env | grep -c ^HERDR_); sleep 5"]\n');
    await requestOnce("plugin.link", { path: own });
    await requestOnce("plugin.action.invoke", { action_id: "example.own.env" });
    const log = await until(async () => (await requestOnce("plugin.log.list", { plugin_id: "example.own" })).logs.find((entry) => entry.status !== "running"));
    check("neither do commands of handler-plugin.toml plugins", log?.stdout === "own-example.own\n", log);
    const pane = (await requestOnce("plugin.pane.open", { plugin_id: "example.own", entrypoint: "shell", focus: false })).plugin_pane.pane.pane_id;
    check("neither do panes of handler-plugin.toml plugins", (await until(async () => (await read(pane)).includes("names:0"))) !== null, await read(pane));
    await requestOnce("plugin.pane.close", { pane_id: pane });
    await requestOnce("plugin.unlink", { plugin_id: "example.own" });
  },

  async opened(_folder, base) {
    await cli("plugin", "action", "invoke", "open-panes", "--plugin", PLUGIN);
    const path = join(state, "opened.json");
    const opened = await until(() => existsSync(path) && env.readJson(path));
    check("a plugin makes panes with commands and the socket", Object.keys(opened ?? {}).length === 3, await logOf("open-panes"));
    if (!opened) return;
    const inside = async (paneId) => {
      const file = join(env.work("inside"), `${paneId.replace(":", "-")}.txt`);
      await until(async () => (await read(paneId)).includes("$"));
      await requestOnce("pane.send_input", { pane_id: paneId, text: `(env | grep ^HERDR_ | sort; command -v herdr; herdr pane list) > ${file}.new 2>&1; mv ${file}.new ${file}`, keys: ["Enter"] });
      return until(() => existsSync(file) && readFileSync(file, "utf8"));
    };
    const made = Object.entries(opened);
    const seen = await Promise.all(made.map(([, paneId]) => inside(paneId)));
    for (const [index, [how, paneId]] of made.entries()) {
      const text = seen[index] ?? "";
      const names = [...text.matchAll(/^HERDR_(\w+)=/gm)].map((found) => found[1]);
      check(`${how}: a pane made by a plugin has HERDR_`, JSON.stringify(names) === JSON.stringify(["BIN_PATH", "CONFIG_PATH", "ENV", "PANE_ID", "SOCKET_PATH", "TAB_ID", "WORKSPACE_ID"]) && text.includes(`HERDR_PANE_ID=${paneId}\n`), text);
      check(`${how}: herdr in that pane reaches Handler`, /\/herdr\/herdr\n/.test(text) && text.includes('"type":"pane_list"'), text);
    }
    const client = await ClientConnection.open();
    const byWindow = (await client.request("pane.split", { target_pane_id: opened.split, direction: "down" })).pane.pane_id;
    client.close();
    const byUser = (await requestOnce("pane.split", { target_pane_id: opened.split, direction: "down" })).pane.pane_id;
    const plain = await Promise.all([byWindow, byUser].map(inside));
    check("a pane the user splits from it has none", plain.every((text) => text && !/^HERDR_/m.test(text) && text.includes("own herdr")), plain);
    for (const paneId of [byWindow, byUser, ...Object.values(opened)]) await requestOnce("pane.close", { pane_id: paneId });
    await requestOnce("pane.focus", { pane_id: base.pane }).catch(() => undefined);
  },

  async unopened() {
    const folder = env.work("made", "unopened");
    const pane = (id, command, placement) => `\n[[panes]]\nid = "${id}"\ntitle = "${id}"\nplacement = "${placement}"\ncommand = ["${command}"]\n`;
    writeFileSync(join(folder, "plain.txt"), "x");
    writeFileSync(join(folder, "herdr-plugin.toml"), `id = "example.unopened"\nname = "Unopened"\nversion = "0.1.0"\nmin_herdr_version = "0.9.0"\n${pane("gone", "./gone", "split")}${pane("name", "no-such-program", "tab")}${pane("plain", "./plain.txt", "popup")}`);
    await requestOnce("plugin.link", { path: folder });
    const before = (await panes()).length;
    const answers = [];
    for (const entrypoint of ["gone", "name", "plain"]) answers.push((await requestResponse("plugin.pane.open", { plugin_id: "example.unopened", entrypoint }, "open")).error);
    check("without the program no pane opens and the reason is given", answers.every((error) => error?.code === "plugin_pane_open_failed" && error.message) && (await panes()).length === before, answers);
    check("no popup is left either", (await code("popup.close", {})) === "popup_not_open");
    await requestOnce("plugin.unlink", { plugin_id: "example.unopened" });
  },

  async events() {
    forget();
    const created = await requestOnce("workspace.create", { cwd: env.home, label: "two", focus: true });
    const id = created.workspace.workspace_id;
    const made = await dumped((entry) => entry.env.HERDR_PLUGIN_EVENT === "workspace.created");
    const event = made && JSON.parse(made.env.HERDR_PLUGIN_EVENT_JSON);
    check("an event hook gets the event and context", event?.event === "workspace_created" && event.data.workspace.workspace_id === id && context(made).workspace_id === id, made?.env);
    check("an event command has no action ID", made && !("HERDR_PLUGIN_ACTION_ID" in made.env));
    await requestOnce("workspace.rename", { workspace_id: id, label: "deux" });
    const tab = await requestOnce("tab.create", { workspace_id: id, focus: true });
    await requestOnce("tab.rename", { tab_id: tab.tab.tab_id, label: "t" });
    await requestOnce("tab.close", { tab_id: tab.tab.tab_id });
    await requestOnce("pane.send_input", { pane_id: created.root_pane.pane_id, text: "", keys: [] }).catch(() => undefined);
    await requestOnce("workspace.close", { workspace_id: id });
    const seen = await until(() => {
      const names = new Set(dumps().map((entry) => entry.env.HERDR_PLUGIN_EVENT));
      return ["workspace.renamed", "workspace.focused", "tab.created", "tab.renamed", "tab.closed", "pane.created", "workspace.closed"].every((name) => names.has(name)) && names;
    });
    check("hooks run for each chosen event", seen !== null, [...new Set(dumps().map((entry) => entry.env.HERDR_PLUGIN_EVENT))]);
    const closed = dumps().find((entry) => entry.env.HERDR_PLUGIN_EVENT === "workspace.closed");
    check("the closed workspace's name stays in the context", closed && context(closed).workspace_label === "deux", closed && context(closed));
    check("hooks of unknown events don't run", !dumps().some((entry) => entry.env.HERDR_PLUGIN_EVENT === "pane.updated"));
  },

  async panes(folder, base) {
    const open = (...args) => cli("plugin", "pane", "open", "--plugin", PLUGIN, "--entrypoint", "screen", ...args);
    const placements = { overlay: [], split: ["--placement", "split", "--direction", "down", "--no-focus", "--env", "FIXTURE=1", "--env", "HERDR_PLUGIN_ID=bad"], tab: ["--placement", "tab"], zoomed: ["--placement", "zoomed", "--cwd", env.home] };
    for (const [name, args] of Object.entries(placements)) {
      forget();
      const answer = (await open(...args)).json().result?.plugin_pane;
      const id = answer?.pane.pane_id;
      const dump = await dumped((entry) => entry.kind === "pane");
      const drawn = id && (await until(async () => (await read(id)).includes("fixture manifest-arg") && read(id)));
      check(`${name}: draws a terminal screen`, answer?.entrypoint === "screen" && answer.pane.label === "Fixture screen" && Boolean(drawn), answer);
      check(`${name}: gets the pane ID and entrypoint`, dump?.env.HERDR_PANE_ID === id && dump.env.HERDR_PLUGIN_ENTRYPOINT_ID === "screen" && dump.env.HERDR_PLUGIN_ID === PLUGIN && !("HERDR_PLUGIN_ACTION_ID" in dump.env), dump?.env);
      if (name === "split") check("split: keeps the given environment variables and focus", dump?.env.FIXTURE === "1" && (await panes()).find((pane) => pane.focused)?.pane_id === base.pane, dump?.env);
      if (name === "zoomed") check("zoomed: runs in the given folder", dump?.cwd === realpathSync(env.home) && dump.env.PWD === env.home, dump);
      if (name === "overlay") check("overlay: the context is the pane behind", context(dump).focused_pane_id === base.pane && dump.cwd === folder, context(dump));
      await cli("plugin", "pane", "focus", id);
      await requestOnce("pane.send_keys", { pane_id: id, keys: ["x"] });
      check(`${name}: reacts to keys`, (await until(async () => (await read(id)).includes('keys "x"'))) !== null);
      await requestOnce("pane.send_keys", { pane_id: id, keys: ["q"] });
      check(`${name}: closes at its end and goes back to the pane behind`, (await until(async () => !(await panes()).some((pane) => pane.pane_id === id) && (await panes()).some((pane) => pane.focused && pane.pane_id === base.pane))) !== null, await panes());
    }
    check("the tab's zoom is released after closing", (await requestOnce("session.snapshot")).snapshot.layouts.every((layout) => !layout.zoomed));
    check("a size on a pane that isn't a popup is refused", (await open("--width", "50%")).json().error.code === "invalid_params");
    check("a target pane for a popup is refused", (await code("plugin.pane.open", { plugin_id: PLUGIN, entrypoint: "picker", target_pane_id: base.pane })) === "invalid_params");
    check("a missing entrypoint is reported", (await code("plugin.pane.open", { plugin_id: PLUGIN, entrypoint: "nope" })) === "plugin_pane_not_found");
    check("a pane that isn't a plugin's isn't closed", (await code("plugin.pane.close", { pane_id: base.pane })) === "plugin_pane_not_found");
    const closing = (await open("--placement", "split")).json().result.plugin_pane.pane.pane_id;
    check("plugin pane close closes it", (await cli("plugin", "pane", "close", closing)).json().result?.type === "plugin_pane_closed" && !(await panes()).some((pane) => pane.pane_id === closing));
  },

  async popup(_folder, base) {
    forget();
    const events = [];
    const socket = connect(env.shared.apiSocketPath());
    socket.on("data", (chunk) => events.push(chunk.toString("utf8")));
    socket.write(`${JSON.stringify({ id: "s", method: "events.subscribe", params: { subscriptions: ["pane.created", "pane.closed", "pane.exited"].map((type) => ({ type })) } })}\n`);
    await sleep(300);
    const opened = await cli("plugin", "pane", "open", "--plugin", PLUGIN, "--entrypoint", "picker");
    check("opening a popup answers ok", opened.json().result?.type === "ok", opened);
    const dump = await dumped((entry) => entry.kind === "pane");
    check("a popup gets no pane, tab, or workspace ID", dump && !["PANE_ID", "TAB_ID", "WORKSPACE_ID"].some((name) => `HERDR_${name}` in dump.env), dump?.env);
    check("a popup's context is the pane behind", dump && context(dump).focused_pane_id === base.pane);
    check("popup sizes match herdr", dump?.size[0] === 69 && dump.size[1] === 12, dump?.size);
    check("a popup isn't in the pane list", (await panes()).length === 1, await panes());
    check("an open popup gives ui_busy", (await code("plugin.pane.open", { plugin_id: PLUGIN, entrypoint: "picker" })) === "ui_busy");
    check("popup.close closes it", (await code("popup.close", {})) === "ok" && (await code("popup.close", {})) === "popup_not_open");
    await sleep(300);
    socket.destroy();
    check("a popup sends no pane events", !events.join("").includes('"event":"pane_'), events.join(""));
    const other = await requestOnce("workspace.create", { cwd: env.home, label: "gone", focus: true });
    await requestOnce("plugin.pane.open", { plugin_id: PLUGIN, entrypoint: "picker" });
    await requestOnce("workspace.close", { workspace_id: other.workspace.workspace_id });
    check("a popup can be closed after its workspace closes", (await code("popup.close", {})) === "ok" && (await code("ping", {})) === "ok");
  },

  async links(_folder, base) {
    forget();
    await requestOnce("pane.send_input", { pane_id: base.pane, text: "clear; printf '한글 https://github.com/a/b/issues/12, x\\n\\033]8;;obsidian://open?vault=meta\\033\\\\Open note\\033]8;;\\033\\\\\\n'", keys: ["Enter"] });
    const lines = await until(async () => {
      const text = (await read(base.pane)).split("\n");
      return text.findIndex((line) => line.startsWith("Open note")) > 0 && text;
    });
    const web = lines.findIndex((line) => line.startsWith("한글"));
    const note = lines.findIndex((line) => line.startsWith("Open note"));
    const at = (method, viewport_row, col, extra = {}) => requestResponse(method, { pane_id: base.pane, viewport_row, col, ...extra }, "link");
    const { result: region } = await at("pane.link.resolve", web, 10);
    check("a link after wide characters is found", JSON.stringify(region?.regions) === JSON.stringify([{ row: web, start_col: 5, end_col: 36 }]), region);
    const { result: activated } = await at("pane.link.activate", web, 10);
    check("a plugin gets a matching web link", activated?.handled === true && activated.url === "https://github.com/a/b/issues/12", activated);
    const opened = await dumped((entry) => entry.env.HERDR_PLUGIN_LINK_HANDLER_ID === "issue");
    check("it gets the clicked address and handler ID", opened?.env.HERDR_PLUGIN_CLICKED_URL === "https://github.com/a/b/issues/12" && context(opened).invocation_source === "link_click" && context(opened).clicked_url === opened.env.HERDR_PLUGIN_CLICKED_URL, opened?.env);
    const { result: hidden } = await at("pane.link.activate", note, 2);
    check("hidden links (OSC 8) work too", hidden?.handled === true && hidden.url === "obsidian://open?vault=meta", hidden);
    const asked = await requestResponse("pane.link.activate", { pane_id: base.pane, url: "https://github.com/a/b/issues/13", defer: true }, "link");
    check("a window asking with an address gets the matching action", asked.result?.action_id === `${PLUGIN}.open-link`, asked);
    check("nothing is passed without a link", (await at("pane.link.activate", web, 0)).result?.handled === false);
    const { content_revision } = await requestOnce("pane.copy_motion", { pane_id: base.pane, cursor: { row: 0, col: 0 }, motion: "line_end" });
    const same = await at("pane.link.resolve", web, 10, { content_revision });
    const later = await at("pane.link.resolve", web, 10, { content_revision: content_revision + 2 });
    check("content_revision from the copy side is accepted on the link side", same.result?.regions.length === 1 && later.error?.code === "stale_content", { content_revision, same, later });
    check("a click after the screen changed is refused", (await at("pane.link.activate", web, 10, { offset_from_bottom: 9 })).error?.code === "stale_content");
  },

  async switches() {
    check("turned off", (await cli("plugin", "disable", PLUGIN)).json().result?.plugin.enabled === false);
    check("actions and panes of a plugin that is off are refused", (await code("plugin.action.invoke", { action_id: `${PLUGIN}.dump` })) === "plugin_disabled" && (await code("plugin.pane.open", { plugin_id: PLUGIN, entrypoint: "screen" })) === "plugin_disabled");
    forget();
    await requestOnce("workspace.create", { cwd: env.home, label: "quiet", focus: false });
    await sleep(500);
    check("hooks of a plugin that is off don't run", dumps().length === 0);
    check("turned on", (await cli("plugin", "enable", PLUGIN)).json().result?.plugin.enabled === true);
    await requestOnce("agent.view.set", { source: `plugin:${PLUGIN}`, label: "view" });
    await cli("plugin", "disable", PLUGIN);
    check("turning it off clears its agent view", (await requestOnce("agent.view.clear", {})).active === false);
    await cli("plugin", "enable", PLUGIN);
    check("the registration is deleted", (await cli("plugin", "unlink", PLUGIN)).json().result?.removed === true && (await cli("plugin", "unlink", PLUGIN)).json().result?.removed === false);
  },

  async install() {
    const repos = env.work("repos", "someone");
    const source = join(repos, "kit");
    const git = (...args) => execFileSync("git", ["-C", source, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();
    mkdirSync(source, { recursive: true });
    cpSync(fixture, join(source, "tools", "fixture"), { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main", source]);
    git("add", ".");
    git("commit", "-qm", "first");
    const first = git("rev-parse", "HEAD");
    const offline = { env: { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: `url.file://${env.work("repos")}/.insteadOf`, GIT_CONFIG_VALUE_0: "https://github.com/", GIT_CONFIG_KEY_1: "uploadpack.allowAnySHA1InWant", GIT_CONFIG_VALUE_1: "true", HERDR_PLUGIN_ID: "outer", HANDLER_PANE_ID: "w9:p9" } };
    execFileSync("git", ["clone", "-q", "--bare", source, `${source}.git`]);
    check("without --yes it stops because it can't ask", (await cli("plugin", "install", "someone/kit/tools/fixture", offline)).code === 2);
    const installed = await cli("plugin", "install", "someone/kit/tools/fixture", "--yes", offline);
    const plugin = async () => (await requestOnce("plugin.list", { plugin_id: PLUGIN })).plugins[0];
    const one = await plugin();
    check("installs from a GitHub source", installed.code === 0 && installed.stdout.includes(`Installed ${PLUGIN} from someone/kit/tools/fixture.`) && one?.source.kind === "github" && one.source.resolved_commit === first && one.source.subdir === "tools/fixture", installed);
    check("only this operating system's build runs", one && readFileSync(join(one.plugin_root, "built.txt"), "utf8") === "unix\n" && installed.stderr.includes(`(skipped on ${process.platform === "darwin" ? "macos" : process.platform})`), installed.stderr);
    check("the build doesn't get runtime variables", one && !/^(HERDR|HANDLER?)_(PLUGIN_|PANE_ID|SOCKET_PATH|ENV)/m.test(readFileSync(join(one.plugin_root, "build-env.txt"), "utf8")), one && readFileSync(join(one.plugin_root, "build-env.txt"), "utf8"));
    check("the preview shows the same items as herdr", installed.stderr.includes("startup commands: 1") && !installed.stderr.includes("app script"), installed.stderr);
    check("the same commit isn't updated", (await cli("plugin", "update", PLUGIN, "--yes", offline)).stdout.includes("already up to date"));
    await cli("plugin", "disable", PLUGIN);
    writeFileSync(join(source, "tools", "fixture", "herdr-plugin.toml"), readFileSync(join(fixture, "herdr-plugin.toml"), "utf8").replace("1.2.3", "1.3.0"));
    git("commit", "-qam", "second");
    git("push", "-q", `${source}.git`, "main");
    const updated = await cli("plugin", "update", "--yes", offline);
    const two = await plugin();
    check("an update uses a new folder and keeps what was off", updated.code === 0 && two?.version === "1.3.0" && two.plugin_root !== one.plugin_root && two.enabled === false, updated);
    check("the old folder is kept and used while the server runs", existsSync(one.plugin_root));
    const slowSource = env.work("repos", "someone", "slow");
    writeFileSync(join(slowSource, "herdr-plugin.toml"), 'id = "example.slow"\nname = "Slow"\nversion = "0.1.0"\nmin_herdr_version = "0.9.0"\n\n[[build]]\ncommand = ["sh", "slow.sh"]\n');
    writeFileSync(join(slowSource, "slow.sh"), "sleep 3\necho done > built.txt\n");
    execFileSync("git", ["init", "-q", "-b", "main", slowSource]);
    for (const args of [["add", "."], ["commit", "-qm", "slow"]]) execFileSync("git", ["-C", slowSource, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
    execFileSync("git", ["clone", "-q", "--bare", slowSource, `${slowSource}.git`]);
    const slow = cli("plugin", "install", "someone/slow", "--yes", offline);
    const building = await until(() => installations().find((path) => path.includes("example.slow")));
    const again = await cli("plugin", "install", "someone/kit/tools/fixture", "--ref", first, "--yes", offline);
    check("installing a pinned commit keeps what was off", again.code === 0 && (await plugin()).version === "1.2.3" && (await plugin()).enabled === false, again);
    const builtMeanwhile = building && !existsSync(join(building, "built.txt")) && existsSync(join(building, "slow.sh"));
    const slowly = await slow;
    check("another installation that ends first doesn't delete the folder being built", builtMeanwhile && slowly.code === 0 && existsSync(join(building, "built.txt")), slowly);
    await cli("plugin", "uninstall", "example.slow");
    writeFileSync(join(source, "tools", "fixture", "bin", "build.sh"), "echo nope >&2\nexit 7\n");
    git("commit", "-qam", "broken");
    git("push", "-q", `${source}.git`, "main");
    const broken = await cli("plugin", "install", "someone/kit/tools/fixture", "--yes", offline);
    check("a failed build isn't installed and shows the reason", broken.code === 1 && broken.stderr.includes("plugin build failed") && broken.stderr.includes("exit status: 7") && broken.stderr.includes("nope") && (await plugin()).version === "1.2.3", broken.stderr);
    writeFileSync(join(source, "tools", "fixture", "bin", "build.sh"), "echo >> herdr-plugin.toml 'description = \"x\"' && sed -i.bak '/^description = \"Uses/d;/^description = \"x\"/d' herdr-plugin.toml\n");
    git("commit", "-qam", "sneaky");
    git("push", "-q", `${source}.git`, "main");
    const sneaky = await cli("plugin", "install", "someone/kit/tools/fixture", "--yes", offline);
    check("it stops if the build changes the manifest", sneaky.code === 1 && sneaky.stderr.includes("changed herdr-plugin.toml after install preview"), sneaky.stderr);
    check("deleted by source name", (await cli("plugin", "uninstall", "someone/kit/tools/fixture")).stdout.includes(`Uninstalled ${PLUGIN}.`) && (await plugin()) === undefined);
  },

  async restart(folder, base) {
    await requestOnce("plugin.link", { path: folder });
    await requestOnce("plugin.pane.open", { plugin_id: PLUGIN, entrypoint: "screen", placement: "split", focus: false });
    await sleep(500);
    forget();
    const ended = daemon.exitCode === null && daemon.signalCode === null ? new Promise((done) => daemon.once("exit", done)) : null;
    await requestOnce("server.stop");
    await ended;
    check("listing and linking work with the server stopped", (await cli("plugin", "list")).stdout.includes(PLUGIN) && (await cli("plugin", "link", folder)).code === 0);
    await ensureDaemon();
    check("unused old folders are cleaned when the server starts", (await until(() => installations().length === 0)) !== null, installations());
    const started = await dumped((entry) => entry.kind === "startup");
    check("the startup command runs once when the server starts", started?.env.HERDR_PLUGIN_EVENT === "startup" && context(started).invocation_source === "startup" && !("HERDR_PLUGIN_EVENT_JSON" in started.env), started?.env);
    const now = await panes();
    const kept = now.find((pane) => pane.label === "Fixture screen");
    check("a plugin pane becomes a shell after the restart", kept && kept.pane_id !== base.pane && !kept.plugin && dumps().every((entry) => entry.kind !== "pane"), now);
  },

  async settings(folder) {
    writeFileSync(config, '# 내 설정\nonboarding = false\n\n[ui]\nsidebar_width = 31 # 넓게\n');
    writeFileSync(join(env.home, "edit.sh"), '#!/bin/sh\nprintf \'\\n[[keys.command]]\\nkey = "prefix+shift+g"\\ntype = "plugin_action"\\ncommand = "example.fixture.dump"\\n\\n[experimental]\\nkitty_graphics = true\\n\' >> "$HERDR_CONFIG_PATH"\nexec herdr server reload-config\n', { mode: 0o755 });
    const editor = copyPlugin("editor", (text) => text.replace(`id = "${PLUGIN}"`, 'id = "example.editor"').replace('command = ["sh", "bin/call-back.sh"]', `command = ["sh", "${join(env.home, "edit.sh")}"]`));
    await requestOnce("plugin.link", { path: editor });
    await requestOnce("plugin.action.invoke", { plugin_id: "example.editor", action_id: "call-back" });
    const done = await until(async () => (await requestOnce("plugin.log.list", { plugin_id: "example.editor" })).logs.find((log) => log.action_id === "call-back" && log.status !== "running"));
    check("a plugin edits the settings and they are read again", done?.status === "succeeded" && done.stdout.includes("applied"), done);
    const text = readFileSync(config, "utf8");
    check("existing values and comments stay", text.startsWith("# 내 설정\n") && text.includes("sidebar_width = 31 # 넓게"), text);
    const picture = async () => {
      rmSync(join(state, "picture.json"), { force: true });
      await requestOnce("plugin.link", { path: folder });
      await requestOnce("plugin.pane.open", { plugin_id: PLUGIN, entrypoint: "picture", env: { FIXTURE_WAIT: "300" } });
      const { heard } = await until(() => existsSync(join(state, "picture.json")) && env.readJson(join(state, "picture.json")));
      await requestOnce("popup.close");
      return heard;
    };
    check("it answers that pictures can be drawn", (await picture()).includes("\x1b_Gi=31;OK\x1b\\"));
    writeFileSync(config, `${text}\n[terminal]\nkitty_graphics = false\n`);
    await requestOnce("server.reload_config");
    check("with pictures off it doesn't answer", !(await picture()).includes("\x1b_G"));
    const parsed = env.shared.parseConfigText(text, null);
    check("shortcuts written the herdr way are read", parsed.config?.keys.command.some((entry) => entry.command === "example.fixture.dump") && parsed.diagnostics.length === 0, parsed.diagnostics ?? parsed.error);
  },
};

const daemon = spawn(process.execPath, [join(root, "packages", "daemon", "dist", "main.js")], { stdio: ["ignore", "ignore", "pipe"] });
let said = "";
daemon.stderr.on("data", (chunk) => (said += chunk));
try {
  if (!(await until(() => requestOnce("ping").then(() => true, () => false), 15_000))) throw new Error(`the daemon didn't start: ${said.slice(-800)}`);
  const cwd = env.work("cwd");
  const made = await requestOnce("workspace.create", { cwd, label: "one", focus: true });
  for (const { workspace_id } of (await requestOnce("workspace.list", {})).workspaces) if (workspace_id !== made.workspace.workspace_id) await requestOnce("workspace.close", { workspace_id });
  const base = { workspace: made.workspace.workspace_id, tab: made.tab.tab_id, pane: made.root_pane.pane_id, cwd };
  await until(async () => (await read(base.pane)).includes("$"));
  const folder = copyPlugin("plugin");
  const only = process.argv.slice(2);
  for (const [name, work] of Object.entries(sections)) {
    if (only.length > 0 && name !== "manifest" && !only.includes(name)) continue;
    console.log(`── ${name}`);
    await work(folder, base).catch((err) => check(`${name} runs to the end`, false, err.stack ?? String(err)));
  }
} catch (err) {
  check("the test runs to the end", false, String(err?.stack ?? err));
} finally {
  if (wrong > 0 && said) console.log(said.slice(-1200));
  await env.stop();
}
console.log(`\n${count} checks, ${wrong} FAIL`);
process.exit(wrong === 0 ? 0 : 1);
