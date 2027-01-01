import { execFile, spawn } from "node:child_process";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { cliWrapper, root, testEnv } from "./test-env.mjs";

const run = promisify(execFile);
const PLUGIN = "example.daemon";
const env = await testEnv("smoke-plugin-daemon");
const { ClientConnection, ensureDaemon, loadConfig, requestOnce, requestResponse } = env.shared;
process.env.HANDLER_BUNDLED_PLUGINS_DIR = "";
const config = join(env.configDir, "config.toml");
const settings = 'onboarding = false\n\n[fixture]\nsince = "2026-05-05"\n\n[fixture.areas]\none = "하나"\n\n[folders]\nfixtures = ["~/a"]\n\n[keys]\nfixture_key = "prefix+y"\n';
writeFileSync(config, settings);
writeFileSync(join(env.home, ".zshrc"), "PS1='$ '\n");
writeFileSync(join(env.home, ".bashrc"), "PS1='$ '\n");
const handler = cliWrapper(env.configDir);
const folder = env.work("daemon-plugin");
cpSync(join(root, "scripts", "fixtures", "daemon-plugin"), folder, { recursive: true });
const notesPath = join(env.configDir, "state", "plugins", PLUGIN, "notes.txt");
const notes = () => (existsSync(notesPath) ? readFileSync(notesPath, "utf8").trim().split("\n") : []);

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
const cli = async (...args) => run(handler, args, { env: process.env, cwd: env.home }).then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }), (err) => ({ code: err.code, stdout: err.stdout, stderr: err.stderr }));
const ask = (method, params = {}) => requestResponse(method, params, "ask");
const alive = () => requestOnce("ping").then(() => true, () => false);
const entry = async () => (await requestOnce("plugin.app.list")).plugins.find((plugin) => plugin.plugin_id === PLUGIN);

const daemon = spawn(process.execPath, [join(root, "packages", "daemon", "dist", "main.js")], { stdio: ["ignore", "ignore", "pipe"] });
let said = "";
daemon.stderr.on("data", (chunk) => (said += chunk));
try {
  if (!(await until(alive, 15_000))) throw new Error(`the daemon didn't start: ${said.slice(-800)}`);
  const made = await requestOnce("workspace.create", { cwd: env.work("cwd"), label: "one", focus: true });
  const pane = made.root_pane.pane_id;

  check("a config section that isn't installed is reported as unknown", loadConfig().diagnostics.some((line) => line.includes("unknown config section [fixture]")), loadConfig().diagnostics);
  const linked = (await requestOnce("plugin.link", { path: folder })).plugin;
  check("the manifest is read without warnings", linked.warnings.length === 0 && linked.daemon.script === "daemon.js" && linked.commands.length === 1 && linked.config_keys.length === 4, linked);
  const echo = await ask("fixture.echo", { word: "hi" });
  check("a method that keeps its name returns a value", echo.result?.type === "fixture_echo" && echo.result.params.word === "hi", echo);
  check("it reads its config section", echo.result?.areas.one === "하나" && echo.result.since === "2026-05-05" && echo.result.folders.fixtures[0] === "~/a", echo);
  check("no config warnings once installed", loadConfig().diagnostics.length === 0, loadConfig().diagnostics);
  check("an answer that isn't an object is wrapped", JSON.stringify((await ask("fixture.plain")).result) === '{"type":"plugin_method_result","result":[1,2]}');
  check("an error with a code is passed on", (await ask("fixture.refuse")).error?.code === "fixture_refused");
  check("an error in the code is answered as a plugin error", (await ask("fixture.break")).error?.code === "plugin_method_failed");
  check("a window-only method is blocked", (await ask("fixture.window")).error?.code === "window_only");
  const client = await ClientConnection.open();
  await client.request("client.attach", {}).catch(() => undefined);
  check("a process that isn't the app is blocked even on the window socket", (await client.request("fixture.window").then(() => null, ({ code }) => code)) === "window_only");
  await Promise.all([1, 2, 3].map(() => client.request("fixture.turns")));
  check("the same lane runs one at a time", (await client.request("fixture.most")).result.most === 1);
  await Promise.all([1, 2, 3].map(() => client.request("fixture.together")));
  check("what may run together does", (await client.request("fixture.most")).result.most === 3);
  client.notify("app.quitting", {});
  check("it hears the app quit", (await until(() => notes().includes("quitting"))) !== null, notes());
  client.close();
  check("it hears windows attach and detach", (await until(() => notes().includes("window true") && notes().includes("window false"))) !== null, notes());
  await requestOnce("tab.create", { label: "second" });
  check("it hears daemon events", (await until(() => notes().some((line) => line.startsWith("tab ")))) !== null, notes());

  const other = env.work("other");
  writeFileSync(join(other, "handler-plugin.toml"), 'id = "example.other"\nname = "Other"\nversion = "0.1.0"\nplatforms = ["macos", "linux"]\n\n[[events]]\non = "fixture.changed"\ncommand = ["sh", "-c", "echo got $HANDLER_PLUGIN_EVENT_JSON"]\n\n[config.fixture.areas]\ntwo = "둘"\n');
  const second = (await requestOnce("plugin.link", { path: other })).plugin;
  await requestOnce("fixture.publish", { name: "fixture.changed", value: 7 });
  const log = await until(async () => (await requestOnce("plugin.log.list", { plugin_id: "example.other" })).logs.find((each) => each.status === "succeeded"));
  check("another plugin hears the event", log?.stdout.includes('"value":7'), log);
  check("an event that isn't listed can't be sent", (await ask("fixture.publish", { name: "fixture.secret" })).error?.code === "plugin_method_failed");
  const known = (await requestOnce("plugin.list", { plugin_id: "example.other" })).plugins[0];
  check("values and events another plugin sets aren't called unknown", known.warnings.length === 0, { second: second.warnings, known: known.warnings });
  check("values another plugin sets go underneath", JSON.stringify((await until(async () => ((await ask("fixture.echo")).result.areas.two ? (await ask("fixture.echo")).result.areas : null)))) === '{"two":"둘","one":"하나"}', (await ask("fixture.echo")).result);

  check("it starts a child process", JSON.stringify((await ask("fixture.child", { value: "v" })).result?.result) === '{"args":["one"],"value":"v"}');
  check("it starts a thread", (await ask("fixture.worker")).result?.result.value === 21);
  const opened = await entry();
  check("a shortcut in the settings becomes the action's shortcut", opened.actions[0].key === "prefix+y" && opened.actions[0].key_from_user === true, opened);
  writeFileSync(config, settings.replace("2026-05-05", "어제"));
  const reloaded = await requestOnce("server.reload_config");
  check("a wrong setting keeps the earlier value and is reported", reloaded.diagnostics.some((line) => line.includes("fixture.since")) && (await ask("fixture.echo")).result.since === "2026-05-05", reloaded);
  writeFileSync(config, settings.replace("2026-05-05", "2026-06-06"));
  await requestOnce("server.reload_config");
  check("it is told when settings change", (await until(() => notes().includes("config 2026-06-06"))) !== null, notes());

  const help = await cli("--help");
  check("the help lists the plugin's command", /handler fixture\s+Says what the fixture knows/.test(help.stdout), help.stdout);
  check("the command asks the daemon", (await cli("fixture", "ask", "you")).stdout === "heard you\n");
  const failed = await cli("fixture", "fail");
  check("the command's exit code and settings are used", failed.code === 3 && failed.stdout === "since 2026-06-06 fail\n", failed);
  check("the text of its help file shows", (await cli("fixture", "ask", "--help")).stdout.startsWith("Asks the daemon"));
  check("--option=value is split", (await cli("fixture", "ask", "--word=x")).stdout === "heard --word\n");
  check("a missing command is refused as before", (await cli("nothing-here")).code === 2);

  await ask("fixture.later");
  await sleep(200);
  check("the daemon survives a later error", (await alive()) && (await ask("fixture.plain")).result !== undefined);

  await requestOnce("plugin.disable", { plugin_id: PLUGIN });
  check("turning it off removes its methods and cleans up", (await until(async () => (await ask("fixture.plain")).error?.code === "invalid_request")) !== null && notes().includes("dispose") && notes().includes("returned dispose"), notes());
  check("its config section isn't unknown while it is off", loadConfig().diagnostics.length === 0, loadConfig().diagnostics);
  check("its command is gone while it is off", (await cli("fixture")).code === 2);
  await requestOnce("plugin.enable", { plugin_id: PLUGIN });
  check("turning it on brings it back", (await until(async () => (await ask("fixture.plain")).result)) !== null);

  const clash = env.work("clash");
  writeFileSync(join(clash, "handler-plugin.toml"), 'id = "example.clash"\nname = "Clash"\nversion = "0.1.0"\nplatforms = ["macos", "linux"]\n\n[daemon]\nscript = "daemon.mjs"\n');
  writeFileSync(join(clash, "daemon.mjs"), 'export function activate(api) { api.registerMethod("ping", () => ({ type: "mine" })); }\n');
  await requestOnce("plugin.link", { path: clash });
  const clashed = await until(async () => (await requestOnce("plugin.app.list")).plugins.find((plugin) => plugin.plugin_id === "example.clash")?.problem);
  check("it can't take over a built-in method and shows the reason", clashed?.includes("ping") && (await ask("ping")).result.type === "pong", clashed);
  writeFileSync(join(clash, "daemon.mjs"), 'export function activate(api) { api.registerMethod("clash.ok", () => ({ type: "fixed" })); }\n');
  check("an edited file is read again", (await until(async () => (await ask("clash.ok")).result?.type === "fixed")) !== null);

  const write = async (text) => requestOnce("pane.send_input", { pane_id: pane, text, keys: ["Enter"] });
  await until(async () => (await requestOnce("pane.read", { pane_id: pane, source: "visible" })).read.text.includes("$"));
  await write("MARK=kept-$((40+2)); echo $$");
  await sleep(300);
  const ended = new Promise((done) => daemon.once("exit", (_code, signal) => done(signal)));
  const from = Date.now();
  void ask("fixture.spin").catch(() => undefined);
  const signal = await Promise.race([ended, sleep(25_000).then(() => null)]);
  console.log(`stopped endless code after ${Date.now() - from}ms`);
  check("endless code ends the daemon", signal === "SIGKILL", said.slice(-600));
  await ensureDaemon();
  await until(alive);
  await write("echo $MARK");
  check("programs in panes aren't cut off", (await until(async () => (await requestOnce("pane.read", { pane_id: pane, source: "visible" })).read.text.includes("kept-42"))) !== null);
  check("only that plugin stays off and shows the reason", Boolean((await until(entry))?.problem) && (await ask("fixture.plain")).error !== undefined && (await ask("clash.ok")).result?.type === "fixed", await entry());
  await requestOnce("plugin.disable", { plugin_id: PLUGIN });
  await requestOnce("plugin.enable", { plugin_id: PLUGIN });
  check("turning it off and on starts it again", (await until(async () => (await ask("fixture.plain")).result)) !== null && !(await entry()).problem);
} catch (err) {
  check("the test runs to the end", false, String(err?.stack ?? err));
} finally {
  if (wrong > 0 && said) console.log(said.slice(-1500));
  await env.stop();
}
console.log(`\n${count} checks, ${wrong} FAIL`);
process.exit(wrong === 0 ? 0 : 1);
