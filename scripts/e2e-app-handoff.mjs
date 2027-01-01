import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { inside, root, shotRoot, SHOWN, testEnv } from "./test-env.mjs";

if (process.env.HANDLER_TEST_COPIED_APP !== "1") {
  console.log("Skipped. This test copies the packaged app, signs the copy again, and opens it. Set HANDLER_TEST_COPIED_APP=1 to run it.");
  process.exit(2);
}
const shots = shotRoot;
const throttled = process.argv.includes("--throttled");
const env = await testEnv("dev-update", { zdotdir: true });
writeFileSync(join(env.configDir, "config.toml"), 'onboarding = false\n[session]\nnew_agent_permission_mode = "auto"\n');
const { requestOnce: call, configDir, home } = env;
const cwd = realpathSync(env.work("work"));
writeFileSync(join(home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [cwd]: { hasTrustDialogAccepted: true } } }));
writeFileSync(join(cwd, "p.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGP4z8CAB+GTG8HSALfKY52fTcuYAAAAAElFTkSuQmCC", "base64"));
const { startMockAnthropic } = await import("./mock-anthropic.mjs");
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });

let failed = 0;
const check = (name, ok, detail) => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name} ${JSON.stringify(detail ?? null)}`);
};
const until = async (fn, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const value = await Promise.resolve().then(fn).catch(() => null);
    if (value) return value;
  }
  return null;
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const daemonPid = () => Number(readFileSync(join(configDir, "daemon.pid"), "utf8"));

const apps = join(configDir, "apps");
mkdirSync(apps, { recursive: true });
const installed = join(apps, "Handler.app");
const builds = [];
function makeBuild(name) {
  const path = join(apps, `${name}.app`);
  execFileSync("cp", ["-Rc", join(root, "dist", "Handler.app"), path]);
  appendFileSync(join(path, "Contents", "Resources", "app", "dist", "main.js"), `\n/* ${name} */\n`);
  appendFileSync(join(path, "Contents", "Resources", "app", "dist", "daemon.js"), `\n/* ${name} */\n`);
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", "--identifier", "local.handler.app", path], { stdio: "ignore" });
  builds.push(path);
  return path;
}
function install(path, stamp) {
  if (existsSync(installed)) renameSync(installed, join(apps, `Handler.app.prev-${stamp}`));
  renameSync(path, installed);
}
const userData = join(configDir, "user-data");
const cli = (args) =>
  new Promise((resolve) => {
    const child = spawn(join(installed, "Contents", "Resources", "bin", "handler"), args, { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    child.on("exit", (code) => resolve({ code, out: out.trim() }));
  });

const watcher = join(configDir, "winwatch");
execFileSync("swiftc", ["-O", "-o", watcher, join(root, "scripts", "winwatch.swift")]);
function watch(seconds) {
  const child = spawn(watcher, [String(seconds)], { stdio: ["ignore", "pipe", "ignore"] });
  let out = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  return {
    async stop() {
      child.kill();
      return out.split("\n").slice(0, -1).map((line) => JSON.parse(line));
    },
  };
}

const { _electron, chromium } = await import("playwright");
const connected = [];
async function attach() {
  const port = await until(() => readFileSync(join(userData, "DevToolsActivePort"), "utf8").split("\n")[0]);
  const browser = await until(() => chromium.connectOverCDP(`http://127.0.0.1:${port}`));
  connected.push(browser);
  return { browser, pages: () => browser.contexts().flatMap((context) => context.pages()).filter((page) => page.url().includes("index.html")) };
}
const appPid = () => {
  const found = env.leftovers().filter((pid) => {
    const command = spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" }).stdout.trim();
    return `${command} `.startsWith(`${join(installed, "Contents", "MacOS", "Handler")} `);
  });
  return found;
};

const frontPid = () => Number(/pid"?\s*=\s*(\d+)/.exec(spawnSync("sh", ["-c", "lsappinfo info -only pid $(lsappinfo front)"], { encoding: "utf8" }).stdout)?.[1]);

const view = (page) =>
  page.evaluate(() => {
    const agent = [...document.querySelectorAll(".pane-agent")].find((pane) => pane.offsetParent);
    const list = agent?.querySelector(".ag-transcript");
    const first = list && [...list.querySelectorAll("[data-seq], .ag-user, .ag-text")].find((item) => item.getBoundingClientRect().bottom > list.getBoundingClientRect().top + 4);
    return {
      tab: document.querySelector(".tab.active, .tab.focused")?.textContent ?? null,
      panes: document.querySelectorAll(".pane").length,
      composer: agent?.querySelector(".ag-input")?.value ?? null,
      attachments: agent?.querySelectorAll(".ag-attachment").length ?? null,
      caret: agent?.querySelector(".ag-input")?.selectionStart ?? null,
      fromBottom: list ? Math.round(list.scrollHeight - list.scrollTop - list.clientHeight) : null,
      firstText: first?.textContent.slice(0, 40) ?? null,
      firstTop: first && list ? Math.round(first.getBoundingClientRect().top - list.getBoundingClientRect().top) : null,
      terminal: [...document.querySelectorAll(".pane")].filter((pane) => pane.offsetParent && pane.querySelector(".xterm-screen")).map((pane) => window.__handlerDebug.screenText(pane.dataset.paneId))[0] ?? null,
      focused: document.activeElement?.className ?? null,
    };
  });

let app;
let exitCode = 1;
try {
  if (!inside(installed)) throw new Error(installed);
  makeBuild("one");
  install(join(apps, "one.app"), "0");
  app = await _electron.launch({ executablePath: join(installed, "Contents", "MacOS", "Handler"), args: [`--user-data-dir=${userData}`, ...(throttled ? [] : SHOWN)], env: { ...process.env }, timeout: 60_000 });
  await until(() => call("ping"));
  const where = await app.evaluate(({ app: electron }) => electron.getPath("userData"));
  check("the test app's data folder is inside the test folder", inside(where, configDir), where);
  const page = await app.firstWindow();
  await page.waitForSelector("#panes .pane", { timeout: 30_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 140, y: 90, width: 1240, height: 780 }));

  const snapshot = async () => (await call("session.snapshot")).snapshot;
  const terminal = (await snapshot()).focused_pane_id;
  await call("pane.write", { pane_id: terminal, data: "for n in $(seq 1 200); do echo line-$n; done; i=0; while :; do i=$((i+1)); echo tick $i $$; sleep 0.5; done\r" });
  const open = async (placement, params = {}) => {
    const id = (await call("agent.ui.open", { placement, cwd, focus: true, model: "haiku", ...params })).pane.pane_id;
    await until(async () => (await call("agent.ui.history", { pane_id: id })).state.status === "idle", 60_000);
    return id;
  };
  const history = (id) => call("agent.ui.history", { pane_id: id });
  const status = async (id) => (await history(id)).state.status;
  const agent = await open("split");
  const back = await open("tab", { permission_mode: "bypassPermissions" });
  check("a new Claude pane is in auto", (await history(agent)).state.permission_mode === "auto", (await history(agent)).state.permission_mode);
  await call("agent.ui.send", { pane_id: back, text: "BACK 백그라운드로 돌려" });
  await until(async () => mock.requests.some((r) => r.main && r.tail.some((t) => t.includes("[tool_result"))) && (await status(back)) === "idle", 30_000);
  await call("agent.ui.send", { pane_id: agent, text: "1부터 400까지 세어 줘" });
  await until(async () => (await status(agent)) === "working");
  await until(async () => (await status(agent)) === "idle", 40_000);
  for (let i = 1; i <= 12; i += 1) {
    await call("agent.ui.send", { pane_id: agent, text: `지난 말 ${i} ${"긴 글 ".repeat(60)}` });
    await until(async () => (await status(agent)) === "idle" && (await history(agent)).messages.length > i * 2);
  }
  await call("agent.ui.send", { pane_id: agent, text: "LONG 도는 턴" });
  await until(async () => (await status(agent)) === "working");
  const agentTab = (await snapshot()).panes.find((pane) => pane.pane_id === agent).tab_id;
  await call("tab.focus", { tab_id: agentTab });
  const agentPane = `.pane-agent[data-pane-id="${agent}"]`;
  await page.waitForSelector(`${agentPane} .ag-input`);
  await page.click(`${agentPane} .ag-input`);
  await page.keyboard.type("쓰다 만 글입니다 abc");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.$eval(`${agentPane} .ag-transcript`, (list) => {
    list.dispatchEvent(new WheelEvent("wheel", { deltaY: -900, bubbles: true }));
    list.scrollTop = Math.max(0, list.scrollHeight - list.clientHeight - 900);
  });
  await page.evaluate(async (path) => {
    const bytes = Uint8Array.from(atob(path), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], "p.png", { type: "image/png" }));
    document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, readFileSync(join(cwd, "p.png")).toString("base64"));
  await until(async () => (await view(page)).attachments === 1);
  await sleep(1200);

  const claudePid = async (id) => (await call("pane.process_info", { pane_id: id })).process_info.foreground_process_group_id ?? null;
  const ticks = async () => [...(await call("pane.read", { pane_id: terminal, source: "visible" })).read.text.matchAll(/tick (\d+) (\d+)/g)].map((m) => ({ n: Number(m[1]), pid: Number(m[2]) }));
  const holder = () => {
    const pids = env.leftovers().filter((pid) => /holder/.test(spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" }).stdout));
    return pids.sort((a, b) => a - b);
  };

  const oldApp = app.process().pid;
  const facts = async () => ({ holder: holder(), agent: await claudePid(agent), back: await claudePid(back), shell: (await ticks()).at(-1)?.pid });
  const beforeFacts = await facts();
  const before = await view(page);
  const beforeDaemon = daemonPid();
  const beforeBounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => window.getBounds()));
  const wasFront = frontPid() === oldApp;
  await page.screenshot({ path: join(shots, "handler-update-before.png") });
  const requestsBefore = mock.requests.length;

  makeBuild("two");
  install(join(apps, "two.app"), "1");
  const recording = watch(120);
  await until(async () => true);
  const started = Date.now();
  const typing = (async () => {
    await page.click(`${agentPane} .ag-input`);
    await page.keyboard.press("End");
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.type(String(i % 10)).catch(() => undefined);
      await sleep(300);
    }
  })().catch(() => undefined);
  const updated = cli(["update", "--handoff"]);
  await typing;
  const typedView = await view(page).catch(() => null);
  const result = await updated;
  const took = Date.now() - started;
  check("handler update --handoff", result.code === 0 && result.out.includes("windows handed off"), { ...result, took });
  await until(() => !alive(oldApp), 10_000);
  check("old app ended", !alive(oldApp), oldApp);
  await sleep(800);
  const frames = await recording.stop();
  const newApp = appPid().find((pid) => pid !== oldApp);
  const isFront = frontPid() === newApp;
  check("the new app is running", Boolean(newApp), { oldApp, newApp });
  const ours = frames.map((frame) => ({ at: frame.at, windows: frame.windows.filter((window) => window.pid === oldApp || window.pid === newApp) }));
  const firstNew = ours.find((frame) => frame.windows.some((window) => window.pid === newApp && window.alpha === 1));
  const seenOld = ours.filter((frame) => frame.windows.some((window) => window.pid === oldApp));
  const bare = ours.filter((frame) => !frame.windows.some((window) => window.alpha === 1));
  const longest = ours.reduce((max, frame, i) => Math.max(max, i > 0 ? frame.at - ours[i - 1].at : 0), 0);
  check("a window was visible the whole time", ours.length > 50 && bare.length === 0, { 표본: ours.length, 빈표본: bare.length, 가장긴간격ms: longest });
  check("the old window goes away after the new one shows", Boolean(firstNew) && seenOld.length > 0 && seenOld.at(-1).at >= firstNew.at, { 겹친ms: firstNew ? seenOld.at(-1)?.at - firstNew.at : null });
  const places = [...new Set(ours.flatMap((frame) => frame.windows.filter((window) => window.alpha === 1 && window.w > 400).map((window) => `${window.x},${window.y},${window.w},${window.h}`)))];
  check("the visible window never changes place or size", places.length === 1, places);

  const next = await attach();
  const nextPage = await until(() => next.pages()[0]);
  const after = await view(nextPage);
  await nextPage.screenshot({ path: join(shots, "handler-update-after.png") });
  check("draft", after.composer === typedView?.composer && after.composer.startsWith("쓰다 만 글입니다 abc"), { 전: typedView?.composer, 후: after.composer });
  check("attached picture", after.attachments === before.attachments, after.attachments);
  check("conversation scroll position", after.firstText === typedView?.firstText && Math.abs(after.firstTop - typedView.firstTop) <= 2, { 전: [typedView?.firstText, typedView?.firstTop, typedView?.fromBottom], 후: [after.firstText, after.firstTop, after.fromBottom] });
  check("cursor place", after.focused === typedView?.focused && after.caret === typedView?.caret, { 전: [typedView?.focused, typedView?.caret], 후: [after.focused, after.caret] });
  check("the app in front stays in front", isFront === wasFront, { 전: wasFront, 후: isFront });
  check("number of panes", after.panes === before.panes, after.panes);
  check("terminal screen", /tick \d+/.test(after.terminal ?? ""), after.terminal?.slice(-60));
  const afterFacts = await facts();
  check("holder, claude, and shell processes stay", JSON.stringify(afterFacts) === JSON.stringify(beforeFacts), { 전: beforeFacts, 후: afterFacts });
  check("the daemon changed to the new version", daemonPid() !== beforeDaemon, { 전: beforeDaemon, 후: daemonPid() });
  check("the running turn continues", ["working", "idle"].includes(await status(agent)), await status(agent));
  await until(async () => (await status(agent)) === "idle", 40_000);
  const spoken = async (id) => (await history(id)).messages.map((m) => m.message);
  const flat = JSON.stringify([await spoken(agent), await spoken(back)]);
  check("the turn runs to its end", flat.includes("long-done"), null);
  check("no interruption mark or automatic message", !flat.includes("handler_interrupted") && !flat.includes("[Handler 자동 메시지]"), null);
  check("no notice that the earlier session ended", !/previous session|session ended|이전 세션|task-notification/.test(flat), null);
  await call("agent.ui.send", { pane_id: back, text: "넘긴 뒤 다음 말" });
  await until(async () => mock.requests.some((r) => r.main && r.tail.some((t) => t.includes("넘긴 뒤 다음 말"))) && (await status(back)) === "idle");
  const sent = mock.requests.filter((r) => r.main).slice(-1)[0]?.raw ?? "{}";
  const told = JSON.stringify(JSON.parse(sent).messages ?? null);
  check("background tasks live, and the model isn't told they ended", told !== "null" && !/task-notification|previous session|was stopped|session ended/i.test(told) && spawnSync("pgrep", ["-f", "sleep 600"], { encoding: "utf8" }).stdout.trim() !== "", /.{0,80}(task-notification|previous session|was stopped|session ended).{0,160}/i.exec(told)?.[0]);
  check("no model request is sent again during the move", mock.requests.filter((r) => r.main && r.tail.some((t) => t.includes("LONG 도는 턴"))).length === 1, { 전: requestsBefore, 후: mock.requests.length });

  const again = await cli(["update", "--handoff"]);
  check("the same version doesn't change the window", again.code === 0 && again.out.includes("already runs") && alive(newApp), again);

  makeBuild("broken");
  writeFileSync(join(apps, "broken.app", "Contents", "Resources", "app", "dist", "main.js"), "process.exit(3);\n");
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", "--identifier", "local.handler.app", join(apps, "broken.app")], { stdio: "ignore" });
  install(join(apps, "broken.app"), "2");
  const refused = await new Promise((resolve) => {
    const child = spawn(join(apps, "Handler.app.prev-2", "Contents", "Resources", "bin", "handler"), ["update", "--handoff"], { env: { ...process.env, HANDLER_APP_BUNDLE: installed }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stderr.on("data", (chunk) => (out += chunk));
    child.on("exit", (code) => resolve({ code, out: out.trim() }));
  });
  const kept = await view(nextPage).catch((error) => error.message);
  check("if the new app can't start, the window in use stays", refused.code === 1 && alive(newApp) && kept.composer === after.composer, { refused, composer: kept.composer });

  rmSync(installed, { recursive: true, force: true });
  makeBuild("three");
  install(join(apps, "three.app"), "3");
  const menuWatch = watch(120);
  const menuPid = newApp;
  const third = await cli(["update", "--handoff"]);
  await until(() => !alive(menuPid), 10_000);
  await sleep(500);
  const menuFrames = await menuWatch.stop();
  const lastApp = appPid().find((pid) => pid !== menuPid);
  const menuBare = menuFrames.filter((frame) => !frame.windows.some((window) => (window.pid === menuPid || window.pid === lastApp) && window.alpha === 1));
  check("the app that took over hands over to the next version too", third.code === 0 && Boolean(lastApp) && menuBare.length === 0, { ...third, lastApp, 표본: menuFrames.length, 빈표본: menuBare.length });
  const last = await attach();
  const lastView = await until(async () => view(last.pages()[0]));
  check("the draft stays after two moves", lastView?.composer === after.composer && lastView?.attachments === 1, lastView?.composer);
  exitCode = failed === 0 ? 0 : 1;
} catch (error) {
  failed += 1;
  console.log("the test stopped halfway", error);
} finally {
  for (const browser of connected) await browser.close().catch(() => undefined);
  await app?.close().catch(() => undefined);
  await call("server.stop").catch(() => undefined);
  await sleep(1500);
  const left = await env.stop();
  if (left.length > 0) console.log(`ended ${left.length} leftover processes`);
  mock.close();
  const lsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
  for (const name of readdirSync(apps)) spawnSync(lsregister, ["-u", join(apps, name)]);
  rmSync(apps, { recursive: true, force: true });
}
console.log(failed === 0 ? "all the same" : `FAIL ${failed}`);
process.exit(exitCode);
