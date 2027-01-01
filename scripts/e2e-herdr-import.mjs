import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { herdrHome } from "./fixtures/herdr-home.mjs";
import { shotRoot, testEnv } from "./test-env.mjs";

const run = promisify(execFile);
const packaged = process.argv.includes("--packaged");
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"}: ${name}${detail && !ok ? ` — ${detail}` : ""}`);
};
const until = async (name, test, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await Promise.resolve().then(test).catch(() => false)) return check(name, true);
  check(name, false, "timed out");
};
const digest = (dir) => {
  const hash = createHash("sha256");
  const walk = (at) => {
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name);
      const info = lstatSync(path);
      hash.update(`${relative(dir, path)} ${info.mode} ${info.mtimeMs} ${info.size}\n`);
      if (info.isDirectory()) walk(path);
      else if (info.isFile()) hash.update(readFileSync(path));
    }
  };
  walk(dir);
  return hash.digest("hex");
};

const env = await testEnv("herdr-import", { onboarding: true });
process.on("uncaughtException", async (error) => {
  console.log(`FAIL: ${error.stack?.slice(0, 900)}`);
  await env.stop();
  process.exit(1);
});
const herdr = herdrHome(env.home);
const transcripts = env.seedSessions(herdr.todo, 1);
const original = createHash("sha256").update(readFileSync(join(transcripts, `${herdr.claude}.jsonl`))).digest("hex");
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [herdr.todo]: { hasTrustDialogAccepted: true } } }));
const before = [digest(herdr.dir), digest(herdr.state)].join();
const snapshot = async () => (await env.requestOnce("session.snapshot")).snapshot;
const cli = async (...args) => run(env.bin, ["import", "herdr", ...args]).then(({ stdout }) => ({ code: 0, text: stdout }), (error) => ({ code: error.code, text: `${error.stdout}${error.stderr}` }));

let app = await env.launch({ packaged });
let page = await app.firstWindow();
const problems = [];
const watch = () => page.on("pageerror", (error) => problems.push(error.message));
watch();
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 900));
const dialog = () => page.getByRole("dialog", { name: "herdr에서 가져오기" });
const shot = (name) => page.screenshot({ path: join(shotRoot, `herdr-import-${name}.png`) });

await until("the first start shows what can be brought over", () => dialog().isVisible());
await sleep(600);
await page.keyboard.press("Escape");
check("Esc doesn't close the window of the first start", await dialog().isVisible());
const offered = await dialog().innerText();
for (const text of ["설정", "단축키", "할 일 앱", "notes", "실험", "herdr 세션 lab", "타이머", "메모", "지운 플러그인"]) check(`${text} in the list`, offered.includes(text), offered);
await shot("1-choose");

const pid = Number(readFileSync(join(env.configDir, "daemon.pid"), "utf8"));
const trap = join(env.configDir, `herdr-import.json.${pid}.tmp`);
const teamsBefore = (await snapshot()).workspaces.map((item) => item.workspace_id).join();
mkdirSync(trap);
const broke = await cli("--all");
rmSync(trap, { recursive: true });
check("failing halfway says that it failed", broke.code === 1 && broke.text.includes("herdr_import_failed"), broke.text);
check("after a failure the workspaces are as before", (await snapshot()).workspaces.map((item) => item.workspace_id).join() === teamsBefore);
check("after a failure there is no config file", !existsSync(join(env.configDir, "config.toml")));
const listed = async () => (await env.requestOnce("plugin.list")).plugins.map((item) => item.plugin_id);
check("after a failure there are no plugins", !(await listed()).some((id) => id.startsWith("sample.")));
check("after a failure there is no plugin folder", !existsSync(join(env.configDir, "plugins", "config", "sample.timer")) && !existsSync(join(env.configDir, "state", "plugins", "sample.timer")));

await dialog().getByRole("button", { name: "가져오기" }).click();
await until("the result shows", async () => (await dialog().innerText()).includes("가져왔습니다"));
await sleep(500);
const told = await dialog().innerText();
for (const text of ["할 일 앱, notes, 실험", "ui.made_up_key", "npm run dev", "codex resume codex-fixture-session", "지운 플러그인", "이어 열 Claude 대화 기록이 없어"]) check(`${text} in the result`, told.includes(text), told);
await shot("2-result");

const after = await snapshot();
const team = (label) => after.workspaces.find((item) => item.label === label);
check("workspace names stay", ["할 일 앱", "notes", "실험"].every(team), after.workspaces.map((item) => item.label).join());
const todo = team("할 일 앱");
const tabs = after.tabs.filter((tab) => tab.workspace_id === todo.workspace_id);
check("tab names and order stay", tabs.length === 2 && tabs[0].label === "화면 고치기", JSON.stringify(tabs.map((tab) => tab.label)));
const panes = after.panes.filter((pane) => pane.workspace_id === todo.workspace_id);
check("pane folders stay", JSON.stringify(panes.map((pane) => relative(env.home, pane.cwd)).sort()) === JSON.stringify(["work/todo", "work/todo", "work/todo/api", "work/todo/api"]), JSON.stringify(panes.map((pane) => pane.cwd)));
check("pane names stay", panes.some((pane) => pane.label === "서버"));
const claude = panes.find((pane) => pane.kind === "agent");
check("Claude panes open as conversations", claude !== undefined);
await until("the earlier Claude conversation shows", async () => (await page.locator("body").innerText()).includes("다 읽었습니다 1"));
check("the original Claude transcript stays", createHash("sha256").update(readFileSync(join(transcripts, `${herdr.claude}.jsonl`))).digest("hex") === original);
const layout = after.layouts?.find((item) => item.tab_id === tabs[0].tab_id);
if (layout) check("the pane layout stays", layout.panes.length === 3, JSON.stringify(layout));
const codex = panes.find((pane) => pane.tab_id === tabs[1].tab_id);
const screen = async () => (await env.requestOnce("pane.read", { pane_id: codex.pane_id, source: "visible" })).read.text;
await until("codex is only written as a command and not run", async () => (await screen()).includes("codex resume codex-fixture-session"));
check("codex was not run", !/not found/.test(await screen()), await screen());
const plugins = (await env.requestOnce("plugin.list")).plugins;
const timer = plugins.find((item) => item.plugin_id === "sample.timer");
check("plugins use a copy in Handler's folder", timer?.enabled && timer.plugin_root.startsWith(env.configDir), timer?.plugin_root);
check("plugins that were off come over turned off", plugins.find((item) => item.plugin_id === "sample.memo")?.enabled === false);
check("plugin settings come over", readFileSync(join(env.configDir, "plugins", "config", "sample.timer", "settings.toml"), "utf8") === "minutes = 25\n");
check("plugin data comes over without pid files", existsSync(join(env.configDir, "state", "plugins", "sample.timer", "history.json")) && !existsSync(join(env.configDir, "state", "plugins", "sample.timer", "timer.pid")));
const config = readFileSync(join(env.configDir, "config.toml"), "utf8");
check("settings and shortcuts come over", /name = "dracula"/.test(config) && /new_tab = "prefix\+y"/.test(config) && /\$HANDLER_BIN_PATH tab create/.test(config), config);
check("the herdr folder stays as it was", [digest(herdr.dir), digest(herdr.state)].join() === before);

await dialog().getByRole("button", { name: "확인" }).click();
await until("closing continues the welcome screen", () => page.getByRole("dialog", { name: "Handler를 시작합니다" }).isVisible());
await page.locator(".onboarding").focus();
await page.keyboard.press("Enter");
await until("finishing the welcome screen shows the workspaces", async () => (await page.locator("body").innerText()).includes("화면 고치기") && !(await page.locator(".onboarding").isVisible()));
await sleep(1200);
await shot("3-teams");

const counts = async () => {
  const now = await snapshot();
  return [now.workspaces.length, now.tabs.length, now.panes.length, (await listed()).length, readFileSync(join(env.configDir, "config.toml"), "utf8")].join();
};
const once = await counts();
const again = await cli("--all");
check("bringing over again says there is nothing to bring", again.code === 0 && again.text.includes("가져올 것이 없습니다"), again.text);
check("nothing is doubled", (await counts()) === once);

await page.waitForTimeout(500);
await app.close();
await env.requestOnce("server.stop").catch(() => undefined);
await sleep(1500);
app = await env.launch({ packaged });
page = await app.firstWindow();
watch();
await page.waitForSelector(".pane", { timeout: 20_000 });
await sleep(1500);
check("a restart doesn't ask again", !(await page.locator(".onboarding").isVisible()));
check("nothing is doubled after a restart", (await counts()) === once, `${await counts()} / ${once}`);
const closing = (await snapshot()).workspaces.find((item) => item.label === "notes");
await env.requestOnce("workspace.close", { workspace_id: closing.workspace_id });
const list = await cli("--dry-run");
check("only a closed workspace can be chosen again", list.text.includes("notes") && !list.text.includes("할 일 앱"), list.text);
await page.getByText("설정", { exact: true }).first().click();
await page.locator('.settings-tab[data-page="handler"]').click();
await page.getByText("herdr의 설정, 단축키, 워크스페이스, 플러그인을 골라서 가져옵니다.").scrollIntoViewIfNeeded({ timeout: 8000 });
await sleep(400);
await shot("4-settings");
await page.getByRole("button", { name: "가져오기", exact: true }).last().click();
await until("the chooser also opens from the settings", async () => (await dialog().innerText()).includes("이미 있음"));
await shot("5-again");
await page.keyboard.press("Escape");
await until("Esc closes the window opened from the settings", async () => !(await dialog().isVisible()));
const one = await cli("--pick", "1");
check("numbers are chosen in the command", one.code === 0 && one.text.includes("notes"), one.text);
check("unknown numbers are refused", (await cli("--pick", "9")).code !== 1);
check("no window errors", problems.length === 0, problems.join(" / "));
await env.stop();

const plain = await testEnv("herdr-none", { onboarding: true });
app = await plain.launch({ packaged });
page = await app.firstWindow();
await until("without herdr the welcome screen comes right away", () => page.getByRole("dialog", { name: "Handler를 시작합니다" }).isVisible());
await sleep(1000);
check("without herdr nothing is asked", !(await page.locator("body").innerText()).includes("herdr"));
await page.screenshot({ path: join(shotRoot, "herdr-import-6-none.png") });
await plain.stop();
console.log(failed ? `FAIL ${failed}` : "all the same");
process.exit(failed ? 1 : 0);
