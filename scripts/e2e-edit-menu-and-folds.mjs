import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { borrowClipboard, shotRoot, testEnv } from "./test-env.mjs";

const shots = shotRoot;
const env = await testEnv("dev-input", { zdotdir: true });
const { requestOnce: call, configDir, home } = env;
const cwd = realpathSync(env.work("work"));
writeFileSync(join(home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [cwd]: { hasTrustDialogAccepted: true } } }));
const { startMockAnthropic } = await import("./mock-anthropic.mjs");
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });

let failed = 0;
const check = (name, ok, detail) => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name} ${JSON.stringify(detail ?? null)}`);
};
const until = async (fn, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) {
    const value = await Promise.resolve().then(fn).catch(() => null);
    if (value) return value;
  }
  return null;
};
const history = (id) => call("agent.ui.history", { pane_id: id });
const mode = async (id) => (await history(id)).state.permission_mode;
const status = async (id) => (await history(id)).state.status;
const idle = (id) => until(async () => (await status(id)) === "idle", 40_000);
const open = async (params = {}) => {
  const id = (await call("agent.ui.open", { placement: "tab", cwd, focus: true, model: "haiku", ...params })).pane.pane_id;
  await idle(id);
  return id;
};
const config = (text) => {
  writeFileSync(join(configDir, "config.toml"), text);
  return call("server.reload_config");
};

writeFileSync(join(env.configDir, "config.toml"), 'onboarding = false\n[session]\nnew_agent_permission_mode = "auto"\n');
let app = await env.launch();
try {
  let page = await app.firstWindow();
  await page.waitForSelector("#panes .pane", { timeout: 30_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 160, y: 110, width: 1240, height: 780 }));
  const terminal = (await call("session.snapshot")).snapshot.focused_pane_id;

  const menu = await app.evaluate(({ Menu }) => {
    const items = Menu.getApplicationMenu().items.flatMap((top) => top.submenu?.items ?? []);
    return Object.fromEntries(Object.entries({ cut: "잘라내기", undo: "실행 취소", redo: "다시 실행", copy: "복사", selectall: "모두 선택" }).map(([name, label]) => [name, items.find((item) => item.label === label)?.accelerator ?? null]));
  });
  check("the Edit menu has Cmd+X, Z, and Shift+Z", menu.cut === "CmdOrCtrl+X" && menu.undo === "CmdOrCtrl+Z" && menu.redo === "CmdOrCtrl+Shift+Z", menu);

  const agent = await open();
  const first = await mode(agent);
  const act = (role) => app.evaluate(({ BrowserWindow }, name) => BrowserWindow.getAllWindows()[0].webContents[name](), role);
  const edit = async (name, selector) => {
    const field = page.locator(selector).first();
    await field.click();
    await field.fill("");
    await page.keyboard.type("잘라낼 글", { delay: 5 });
    const typed = await field.inputValue();
    await field.evaluate((element) => element.select());
    await act("cut");
    const cut = await until(async () => (await field.inputValue()) === "");
    const board = await app.evaluate(({ clipboard }) => clipboard.readText());
    await act("undo");
    const undone = await until(async () => (await field.inputValue()) === typed, 3000);
    await act("redo");
    const redone = await until(async () => (await field.inputValue()) === "", 3000);
    check(`${name}: cut, undo, redo`, typed === "잘라낼 글" && cut && board === typed && undone && redone, { typed, cut, board: board === typed, undone, redone });
    await field.fill("");
  };
  await borrowClipboard(async () => {
    await edit("Claude 입력창", `.pane-agent[data-pane-id="${agent}"] .ag-input`);
    await call("pane.focus", { pane_id: terminal });
    await sleep(300);
    await app.evaluate(({ Menu }) => {
      const walk = (items) => items.flatMap((item) => [item, ...walk(item.submenu?.items ?? [])]);
      walk(Menu.getApplicationMenu().items).find((item) => item.label.startsWith("찾기")).click();
    });
    await page.waitForSelector(".terminal-find-input", { state: "visible" });
    await edit("찾기 막대", ".terminal-find-input");
    await page.locator(".terminal-find-input").press("Escape");
    await app.evaluate(({ Menu }) => {
      const walk = (items) => items.flatMap((item) => [item, ...walk(item.submenu?.items ?? [])]);
      walk(Menu.getApplicationMenu().items).find((item) => /^설정/.test(item.label)).click();
    });
    await page.waitForSelector(".st-search-input", { state: "visible" });
    await edit("설정 입력칸", ".st-search-input");
    await page.screenshot({ path: join(shots, "handler-input-settings.png") });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  });

  await call("pane.focus", { pane_id: agent });
  const pane = `.pane-agent[data-pane-id="${agent}"]`;
  await page.waitForSelector(`${pane} .ag-input`);
  const bash = () =>
    page.$$eval(`${pane} .ag-tool`, (cards) =>
      cards.filter((card) => card.querySelector(".ag-tool-name")?.textContent === "Bash").map((card) => ({
        state: ["running", "done", "error", "rejected"].find((name) => card.classList.contains(name)),
        closed: card.classList.contains("collapsed"),
        line: card.querySelector(".ag-tool-args")?.textContent,
        tail: card.querySelector(".ag-tool-tail")?.textContent ?? "",
        bodyShown: (card.querySelector(".ag-tool-body")?.offsetHeight ?? 0) > 0,
        command: card.querySelector(".ag-tool-command")?.textContent ?? null,
        text: card.querySelector(".ag-tool-body")?.textContent ?? "",
      })),
    );
  await call("agent.ui.set_permission_mode", { pane_id: agent, mode: "acceptEdits" });
  await until(async () => (await mode(agent)) === "acceptEdits");
  await call("agent.ui.send", { pane_id: agent, text: "TOOL 하나" });
  const running = await until(async () => (await bash()).find((card) => card.state === "running"));
  check("a running Bash is folded", running?.closed && !running.bodyShown, running);
  await idle(agent);
  const done = (await bash()).at(-1);
  check("a successful Bash folds to its one-line description", done.state === "done" && done.closed && !done.bodyShown && done.line === "wait", done);
  const command = `echo ${Array.from({ length: 20 }, (_, i) => `out-${i + 1}`).join("; echo ")}`;
  await call("agent.ui.send", { pane_id: agent, text: `Bash 도구로 ${command} 를 그대로 실행해` });
  await until(async () => (await bash()).length === 2 && (await bash())[1].state === "done");
  await idle(agent);
  await page.locator(`${pane} .ag-tool-head`).last().click();
  const opened = (await bash()).at(-1);
  check("a click shows the whole command and output", !opened.closed && opened.bodyShown && opened.command === command && opened.text.includes("out-1") && opened.text.includes("out-20"), { command: opened.command, bodyShown: opened.bodyShown });
  await page.screenshot({ path: join(shots, "handler-bash-open.png") });
  await call("agent.ui.send", { pane_id: agent, text: "Bash 도구로 ls ./no-such-place 를 그대로 실행해" });
  await until(async () => (await bash()).length === 3 && (await bash())[2].state === "error");
  await idle(agent);
  const list = await bash();
  check("a failed Bash is folded too", list[2].state === "error" && list[2].closed && !list[2].bodyShown && list[2].tail.includes("실패"), list[2]);
  check("opened ones stay open and the rest stay folded", !list[1].closed && list[0].closed, list.map((card) => card.closed));
  await page.screenshot({ path: join(shots, "handler-bash-folded.png") });
  await page.click(`${pane} .ag-input`);
  await page.keyboard.press("Control+o");
  await sleep(300);
  const all = await bash();
  await page.keyboard.press("Control+o");
  await sleep(300);
  const back = await bash();
  check("Ctrl+O opens all and folds them again", all.every((card) => !card.closed) && back[0].closed && !back[1].closed, { 펼침: all.map((c) => c.closed), 접음: back.map((c) => c.closed) });
  const asking = await open({ permission_mode: "default" });
  const askingPane = `.pane-agent[data-pane-id="${asking}"]`;
  await page.waitForSelector(`${askingPane} .ag-input`);
  await call("agent.ui.send", { pane_id: asking, text: "ASK 하나" });
  await until(async () => (await history(asking)).requests.length > 0);
  await sleep(300);
  const waiting = await page.$eval(`${askingPane} .ag-tool`, (card) => ({ closed: card.classList.contains("collapsed"), shown: card.querySelector(".ag-tool-body")?.offsetHeight > 0, tail: card.querySelector(".ag-tool-tail")?.textContent ?? "" })).catch(() => null);
  check("a Bash waiting for approval is folded and the window to answer appears", waiting !== null && waiting.closed && !waiting.shown && waiting.tail.includes("답 기다림") && (await page.locator(`${askingPane} .ag-dialog-area > *`).count()) > 0, waiting);
  await page.screenshot({ path: join(shots, "handler-bash-asking.png") });
  const card = (await history(asking)).requests[0];
  await call("agent.ui.respond", { pane_id: asking, request_id: card.id, result: { behavior: "allow", updatedInput: card.input } });
  await idle(asking);

  const modes = { 탭: first };
  modes.나누기 = await mode(await open({ placement: "split" }));
  modes["new workspace"] = await mode(await open({ placement: "workspace" }));
  const session = (await history(agent)).state.session_id;
  const forked = (await call("agent.ui.fork", { pane_id: asking, placement: "tab", focus: false })).pane.pane_id;
  await idle(forked);
  modes["duplicate (the original is in default)"] = await mode(forked);
  modes["resumed session"] = await mode(await open({ resume: session }));
  check("new panes are all in auto", Object.values(modes).every((value) => value === "auto"), modes);
  check("a mode chosen by hand stays", (await mode(asking)) === "default", await mode(asking));

  const before = new Set((await call("session.snapshot")).snapshot.panes.map((entry) => entry.pane_id));
  await page.locator(".tab-new").click();
  await page.waitForSelector(".launcher");
  await page.locator(".launcher-row", { hasText: "Claude" }).first().click();
  const chosen = await until(async () => (await call("session.snapshot")).snapshot.panes.find((entry) => !before.has(entry.pane_id))?.pane_id);
  await until(async () => (await history(chosen)).state.permission_mode);
  check("Claude opened from the chooser is in auto too", (await mode(chosen)) === "auto", await mode(chosen));

  await call("agent.ui.set_permission_mode", { pane_id: agent, mode: "plan" });
  await until(async () => (await mode(agent)) === "plan");
  await config('[session]\nnew_agent_permission_mode = "acceptEdits"\n');
  const configured = await open();
  check("changed by the config key", (await mode(configured)) === "acceptEdits", await mode(configured));
  const workspace = (await call("session.snapshot")).snapshot.panes.find((entry) => entry.pane_id === configured).workspace_id;
  await call("workspace.update_settings", { workspace_id: workspace, settings: { permission_mode: "plan" } });
  const team = await open({ workspace_id: workspace });
  check("workspace settings come before the config file", (await mode(team)) === "plan", await mode(team));
  await config("");

  await app.close();
  await call("server.stop");
  await until(async () => !(await call("ping").then(() => true, () => false)));
  app = await env.launch();
  page = await app.firstWindow();
  const restored = { 계획: await until(() => mode(agent), 40_000), 기본: await until(() => mode(asking), 40_000), 수정허용: await until(() => mode(configured), 40_000) };
  check("panes keep their mode after a restart", restored.계획 === "plan" && restored.기본 === "default" && restored.수정허용 === "acceptEdits", restored);
} catch (error) {
  failed += 1;
  console.log("the test stopped halfway", error);
} finally {
  const left = await env.stop();
  if (left.length > 0) console.log(`ended ${left.length} leftover processes`);
  mock.close();
}
console.log(failed === 0 ? "all the same" : `FAIL ${failed}`);
process.exit(failed === 0 ? 0 : 1);
