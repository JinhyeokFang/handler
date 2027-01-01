import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { startMockAnthropic } from "./mock-anthropic.mjs";
import { root, testEnv } from "./test-env.mjs";

const env = await testEnv("dev-new");
const repo = realpathSync(env.work("repo"));
const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdio: "ignore" });
git("init", "-q", "-b", "ABC-77-branch");
writeFileSync(join(repo, "a.txt"), "a\n");
git("add", ".");
git("commit", "-qm", "a");
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [repo]: { hasTrustDialogAccepted: true } } }));
const mark = join(env.configDir, "command-ran");
const config = (ui) => writeFileSync(join(env.configDir, "config.toml"), `[ui]\n${ui}\n\n[session]\nkeep_agents_alive = true\n\n[[keys.command]]\nkey = "prefix+alt+y"\ntype = "shell"\ncommand = "touch '${mark}'"\n`);
config("dim_inactive_panes = true");
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"}: ${name}${detail === "" ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
};
const req = env.requestOnce;
const until = async (test, ms = 15000) => {
  let last;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if ((last = await test())) return last;
  return last;
};
const step = async (name, run) => {
  try {
    await run();
  } catch (error) {
    check(name, false, String(error.stack ?? error).slice(0, 400));
  }
};

const app = await env.launch();
const page = await app.firstWindow();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.waitForSelector(".xterm-screen", { timeout: 30000 });
await app.evaluate(({ app: electron, ipcMain, Tray }) => {
  ipcMain.removeHandler("handler:context-menu");
  ipcMain.handle("handler:context-menu", (_event, items) => items.findIndex((item) => item.label === globalThis.pick));
  globalThis.trayTitles = [];
  const original = Tray.prototype.setTitle;
  Tray.prototype.setTitle = function (title, ...rest) {
    globalThis.trayTitles.push(title);
    return original.call(this, title, ...rest);
  };
  globalThis.hides = 0;
  const hide = electron.hide.bind(electron);
  electron.hide = () => {
    globalThis.hides += 1;
    hide();
  };
});
const text = (selector) => page.locator(selector).allInnerTexts();
const ws = await req("workspace.create", { cwd: repo, focus: true, label: "새기능" });
const first = ws.root_pane.pane_id;
const tab = ws.tab.tab_id;

await step("A-08", async () => {
  const { pane } = await req("pane.split", { target_pane_id: first, direction: "right", focus: true });
  await page.waitForFunction(() => document.querySelectorAll("#panes .pane").length === 2);
  await sleep(500);
  const drag = async (from, to, fx, fy) => {
    const a = await page.locator(`.pane[data-pane-id="${from}"] .pane-title`).boundingBox();
    const b = await page.locator(`.pane[data-pane-id="${to}"]`).boundingBox();
    await page.mouse.move(a.x + 30, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 });
    await page.mouse.move(b.x + b.width * fx, b.y + b.height * fy, { steps: 4 });
    await page.mouse.up();
    await sleep(700);
  };
  const box = (id) => page.locator(`.pane[data-pane-id="${id}"]`).boundingBox();
  await drag(first, pane.pane_id, 0.5, 0.5);
  const swapped = [await box(first), await box(pane.pane_id)];
  check("A-08 dropping a pane header in the middle of another pane swaps them", swapped[0].x > swapped[1].x, swapped.map((r) => Math.round(r.x)));
  await drag(first, pane.pane_id, 0.5, 0.95);
  const docked = [await box(first), await box(pane.pane_id)];
  check("A-08 dropping it at the bottom puts it below that pane", docked[0].y > docked[1].y && Math.abs(docked[0].x - docked[1].x) < 3, docked.map((r) => [Math.round(r.x), Math.round(r.y)]));
  const names = await text(`.pane[data-pane-id="${first}"] .pane-title`);
  const head = await until(async () => (await text(`.pane[data-pane-id="${first}"] .pane-title`)).find((t) => t.includes("ABC-77-branch")));
  check("A-11 the pane header shows the folder and branch", Boolean(head?.includes("repo")), head ?? names);
  const dim = await page.evaluate((id) => {
    const of = (el) => getComputedStyle(el.querySelector(".pane-body"), "::after");
    const other = [...document.querySelectorAll("#panes .pane")].find((p) => !p.classList.contains("focused"));
    const focused = document.querySelector("#panes .pane.focused");
    return [of(other).content, of(focused).content, id];
  }, first);
  check("A-19 only panes not in use are dimmed", dim[0] !== "none" && dim[1] === "none", dim.slice(0, 2));
});

await step("A-20", async () => {
  const cell = () => page.evaluate(() => {
    const screen = document.querySelector("#panes .xterm-screen").getBoundingClientRect();
    return [screen.width, screen.height];
  });
  const read = async () => (await req("pane.layout", { pane_id: first }).catch(() => null)) && cell();
  const before = await read();
  const rows = async () => {
    await req("pane.send_input", { pane_id: first, text: "clear; stty size", keys: ["Enter"] });
    await sleep(700);
    const out = (await req("pane.read", { pane_id: first, source: "visible" })).read.text;
    return /(\d+) (\d+)/.exec(out)?.slice(1).map(Number);
  };
  const size = await rows();
  config("dim_inactive_panes = false\nline_height = 1.6\nletter_spacing = 3\nfont_weight = \"600\"\nfont_ligatures = false");
  await req("server.reload_config");
  await sleep(1200);
  const after = await rows();
  check("A-20 a larger line height and letter spacing reduce rows and columns right away", after[0] < size[0] && after[1] < size[1], { size, after, before });
  config("dim_inactive_panes = true");
  await req("server.reload_config");
  await sleep(800);
});

await step("A-09", async () => {
  for (let i = 0; i < 24; i++) await req("tab.create", { workspace_id: ws.workspace.workspace_id, focus: false, label: `긴 이름의 탭 ${i}` });
  await req("tab.focus", { tab_id: tab });
  await sleep(700);
  const hidden = await page.evaluate(() => {
    const view = document.querySelector(".tab-scroll.left").parentElement;
    const items = [...view.querySelectorAll(".tab-item")];
    const scroller = items[0].parentElement.getBoundingClientRect();
    return [document.querySelector(".tab-scroll.right .tab-hidden-count").textContent, items.filter((t) => t.getBoundingClientRect().right > scroller.right + 1).length];
  });
  check("A-09 the number of hidden tabs shows", Number(hidden[0]) > 0 && Number(hidden[0]) === hidden[1], hidden);
  const tabs = (await req("tab.list", { workspace_id: ws.workspace.workspace_id })).tabs;
  for (const t of tabs) if (t.tab_id !== tab) await req("tab.close", { tab_id: t.tab_id });
  await sleep(500);
});

const open = async (label) => {
  const { pane } = await req("agent.ui.open", { placement: "tab", cwd: repo, focus: false, permission_mode: "default" });
  await req("pane.rename", { pane_id: pane.pane_id, label });
  await until(async () => (await req("agent.ui.history", { pane_id: pane.pane_id })).state.status === "idle", 30000);
  return pane;
};
const one = await open("하나");
const two = await open("둘");

await step("A-13", async () => {
  await page.locator(".sidebar-heading").first().locator("span", { hasText: "워크스페이스" }).click();
  await page.waitForSelector(".sidebar-heading.folded");
  const folded = [await page.locator(".workspace-item").count(), (await text(".sidebar-heading.folded .section-count"))[0]];
  check("A-13 folding a section hides its items and shows how many agents are inside", folded[0] === 0 && folded[1] === "2", folded);
  await page.locator(".sidebar-heading.folded").first().locator("span", { hasText: "워크스페이스" }).click();
  await page.waitForSelector(".workspace-item");
});

await step("A-15", async () => {
  const before = (await req("session.snapshot")).snapshot.focused_pane_id;
  await app.evaluate(({ Menu }) => {
    const walk = (items) => items.flatMap((item) => [item, ...walk(item.submenu?.items ?? [])]);
    walk(Menu.getApplicationMenu().items).find((item) => item.label === "검색…").click();
  });
  await page.waitForSelector(".search-panel");
  await page.keyboard.type("하나");
  await page.waitForFunction(() => document.querySelector(".search-row.selected")?.textContent.includes("하나"));
  await page.keyboard.press("Control+o");
  await page.waitForSelector(".peek-frame .pane-agent", { timeout: 5000 });
  const shown = await page.locator(".peek-frame .pane-agent").getAttribute("data-pane-id");
  const now = (await req("session.snapshot")).snapshot.focused_pane_id;
  check("A-15 another pane is viewed in place and the focus stays", now === before && shown === one.pane_id, [before, now, shown]);
  await page.keyboard.press("Escape");
  await sleep(400);
  check("A-15 Esc closes it", (await page.locator(".peek-frame").count()) === 0);
  await page.keyboard.press("Escape");
});

await step("A-14", async () => {
  await page.locator(".tab-new").click();
  await page.waitForSelector(".launcher");
  const rows = await text(".launcher-row");
  await page.keyboard.press("3");
  check("A-14 3 in the + menu runs my command", Boolean(await until(() => existsSync(mark), 6000)), rows.map((r) => r.replace(/\n/g, " ")));
});

await step("number in the menu bar", async () => {
  await req("agent.ui.send", { pane_id: one.pane_id, text: "Bash 도구로 touch g1.txt 를 실행해" });
  await until(async () => (await req("agent.ui.history", { pane_id: one.pane_id })).requests.length > 0, 15000);
  const waiting = (await req("agent.ui.history", { pane_id: one.pane_id })).requests.length;
  const title = await until(async () => (await app.evaluate(() => globalThis.trayTitles.at(-1))) || null, 5000);
  console.log(`menu bar text: ${JSON.stringify(title)}, ${waiting} approval requests`);
  if (waiting > 0) {
    check("the menu bar shows how many wait for input", /1/.test(title ?? ""), title);
    const badge = await app.evaluate(({ app: electron }) => electron.dock?.getBadge());
    check("A-17 the Dock icon shows how many wait for an answer", badge === "1", badge);
    await req("agent.ui.interrupt", { pane_id: one.pane_id }).catch(() => null);
    await sleep(500);
  } else check("A-17 couldn't make an approval request", false);
});

await step("long text pasted", async () => {
  await req("pane.focus", { pane_id: two.pane_id });
  const box = page.locator(`.pane[data-pane-id="${two.pane_id}"] textarea`).first();
  await box.click();
  const long = Array.from({ length: 1200 }, (_, i) => `긴 글 ${i} 번째 줄입니다`).join("\n");
  await box.evaluate((el, value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    if (el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }))) document.execCommand("insertText", false, value);
  }, long);
  await sleep(300);
  const shown = await box.inputValue();
  check("long text shows as it is", shown === long, shown.slice(0, 80));
  await page.keyboard.press("Enter");
  const sent = await until(async () => JSON.stringify((await req("agent.ui.history", { pane_id: two.pane_id })).messages).includes("긴 글 1199 번째 줄입니다"), 8000);
  check("it is in the sent text to the end", Boolean(sent));
  await until(async () => (await req("agent.ui.history", { pane_id: two.pane_id })).state.status === "idle", 20000);
  const huge = Array.from({ length: 6000 }, (_, i) => `아주 긴 글 ${i} 번째`).join("\n");
  await box.evaluate((el, value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, huge);
  const dir = join(env.configDir, "agent-pastes");
  const pasted = () => (existsSync(dir) ? readdirSync(dir, { recursive: true }).filter((f) => statSync(join(dir, f)).isFile()) : []);
  const saved = await until(() => pasted().find((f) => readFileSync(join(dir, f), "utf8").trim() === huge), 8000);
  check("text over 50,000 characters is saved as a file", saved, saved || pasted().map((f) => `${f} ${statSync(join(dir, f)).size}바이트`).join(", ") || "파일 없음");
  const attached = page.locator(`.pane[data-pane-id="${two.pane_id}"] .ag-attachments > .ag-attachment`);
  check("the saved file is attached to the input box", await until(async () => (await attached.count()) === 1, 4000), await attached.count());
  await box.click();
  await page.keyboard.press("Enter");
  await until(async () => (await req("agent.ui.history", { pane_id: two.pane_id })).state.status === "idle", 20000);
});

await step("related sessions", async () => {
  await page.locator(`.pane[data-pane-id="${two.pane_id}"]`).first().click();
  const seen = await until(async () => (await text(`.pane[data-pane-id="${two.pane_id}"]`)).join(" ").match(/관련 세션 \d+/)?.[0], 8000);
  check("another session on the same ticket shows", seen === "관련 세션 1", seen ?? "없음");
});

await step("Claude starts again", async () => {
  const pid = () => execFileSync("/bin/ps", ["-A", "-E", "-ww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n").map((l) => l.trim().split(/\s+/)).find((r) => r.includes(`HANDLER_PANE_ID=${two.pane_id}`) && r.includes(`HOME=${env.home}`) && /claude/.test(r[1] ?? ""))?.[0];
  const old = pid();
  check("found the Claude process", Boolean(old), old ?? "없음");
  if (!old) return;
  process.kill(Number(old), "SIGKILL");
  const reborn = await until(() => {
    const now = pid();
    return now && now !== old ? now : null;
  }, 20000);
  check("Claude starts again after it dies", Boolean(reborn), { old, reborn: reborn ?? null });
});

await step("A-27", async () => {
  const run = promisify(execFile);
  const cli = async (...args) => (await run(env.bin, args, { env: process.env })).stdout;
  const table = await cli("agent", "list", "--format", "table");
  check("A-27 agent list --format table prints a table", !table.trim().startsWith("{") && table.includes(one.pane_id), table.trim().split("\n").map((l) => l.replace(/ +/g, " ")));
  const json = JSON.parse(await cli("agent", "list"));
  check("A-27 without a format it prints JSON", json.result.agents.length === 2, json.result.agents.length);
  const began = Date.now();
  await req("agent.ui.send", { pane_id: two.pane_id, text: "SLOW w1" });
  await until(async () => (await req("agent.ui.history", { pane_id: two.pane_id })).state.status === "working", 8000);
  await cli("agent", "wait", two.pane_id, "--timeout", "30000");
  const status = (await req("agent.ui.history", { pane_id: two.pane_id })).state.status;
  check("A-27 agent wait waits until the work ends", status === "idle" && Date.now() - began > 800, `${Date.now() - began}ms ${status}`);
});

await step("A-16", async () => {
  const file = join(env.configDir, "shot.png");
  execFileSync(env.bin, ["app", "shot", file], { env: process.env });
  const head = readFileSync(file);
  check("A-16 handler app shot saves a picture of the window", head.subarray(1, 4).toString() === "PNG" && head.length > 20000, `${head.readUInt32BE(16)}×${head.readUInt32BE(20)}, ${head.length}바이트`);
});

await step("A-29", async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await sleep(600);
  const left = await app.evaluate(({ BrowserWindow }) => [BrowserWindow.getAllWindows().length, globalThis.hides]);
  check("A-29 the red close button hides the app instead of closing the window", left[0] === 1 && left[1] === 1, left);
});

check("no window errors", errors.length === 0, errors.slice(0, 3));
await env.stop();
console.log(`${failed === 0 ? "all ok" : `FAIL ${failed}`}`);
process.exit(failed === 0 ? 0 : 1);
