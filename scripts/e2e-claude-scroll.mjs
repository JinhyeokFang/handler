import { _electron as electron } from "playwright";
import { guard, waitDaemon } from "./claude-pane-env.mjs";
import { shotRoot } from "./test-env.mjs";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ownHome } from "./own-home.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const configDir = join(root, ".tmp", process.env.E2E_DIR ?? "dev-agent-ui-scroll");
process.env.HANDLER_CONFIG_DIR = configDir;
for (const key of Object.keys(process.env)) {
  if (key.startsWith("HERDR_") || key.startsWith("CLAUDE") || key === "CLAUDECODE" || (/^HANDLER?_/.test(key) && key !== "HANDLER_CONFIG_DIR")) delete process.env[key];
}
const home = join(root, ".tmp", "dau-home");
ownHome(home);
const { requestOnce } = await guard(configDir);
const work = join(configDir, "work");
mkdirSync(work, { recursive: true });
const turns = process.env.E2E_TURNS ?? "300";
const sessionId = execFileSync(process.execPath, [join(root, "scripts", "make-long-session.mjs"), home, work, turns], { encoding: "utf8" }).trim();
const shotDir = shotRoot;
const tag = process.env.E2E_TAG ?? "a";
const log = (label, value) => console.log(`${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  log(`${ok ? "PASS" : "FAIL"} ${label}`, detail);
};

const app = await electron.launch({ args: ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", join(root, "packages", "app")], env: { ...process.env } });
const page = await app.firstWindow();
page.on("pageerror", (error) => log("pageerror", error.message));

await page.waitForSelector("#panes", { timeout: 20_000 });
await waitDaemon(requestOnce);
await sleep(1500);

let step = 0;
const shot = async (name) => {
  step += 1;
  const path = join(shotDir, `handler-dev-agent-ui-scroll-${tag}-${String(step).padStart(2, "0")}-${name}.png`);
  await page.screenshot({ path });
  log("screenshot", path);
};
const sel = (id) => `.pane-agent[data-pane-id="${id}"] .ag-transcript`;
const metrics = (id) =>
  page.$eval(sel(id), (t, s) => ({ top: Math.round(t.scrollTop), height: t.scrollHeight, client: t.clientHeight, gap: Math.round(t.scrollHeight - t.scrollTop - t.clientHeight), items: t.children.length, matches: document.querySelectorAll(s).length, patched: Object.prototype.hasOwnProperty.call(t, "scrollTop") }), sel(id));

const first = await requestOnce("agent.ui.open", { placement: "tab", cwd: work, model: "haiku", focus: true, permission_mode: "default" });
await page.waitForSelector(sel(first.pane.pane_id), { timeout: 15_000 });
for (let i = 0; i < 40; i += 1) {
  const h = await requestOnce("agent.ui.history", { pane_id: first.pane.pane_id });
  if (h.state.trust_required) {
    await requestOnce("agent.ui.trust", { pane_id: first.pane.pane_id, accept: true });
    break;
  }
  if (["idle", "working"].includes(h.state.status)) break;
  await sleep(250);
}
await sleep(1500);
const hidden = await requestOnce("agent.ui.open", { placement: "tab", cwd: work, model: "haiku", focus: false, permission_mode: "default", resume: sessionId });
const hid = hidden.pane.pane_id;
log("background pane", hid);
await sleep(6000);
await requestOnce("pane.focus", { pane_id: hid });
await page.waitForSelector(sel(hid), { state: "visible", timeout: 15_000 });
await sleep(1500);
let m = await metrics(hid);
await shot("opened-in-background");
check("3 background-opened long session starts at bottom", m.gap <= 2 && m.items > 100, m);

const front = await requestOnce("agent.ui.open", { placement: "tab", cwd: work, model: "haiku", focus: true, permission_mode: "default", resume: sessionId });
const fid = front.pane.pane_id;
await page.waitForSelector(sel(fid), { state: "visible", timeout: 15_000 });
if (process.env.E2E_PROBE) {
  let last = "";
  for (let i = 0; i < 60; i += 1) {
    const now = JSON.stringify(await metrics(fid));
    if (now !== last) log(`probe ${i * 100}ms`, now);
    last = now;
    await sleep(100);
  }
} else await sleep(6000);
m = await metrics(fid);
await shot("opened-in-front");
check("3 front-opened long session starts at bottom", m.gap <= 2 && m.items > 100, m);

await requestOnce("pane.focus", { pane_id: hid });
await sleep(800);
m = await metrics(hid);
check("3 switching back keeps bottom", m.gap <= 2, m);

const settle = async () => {
  let last = -1;
  for (let i = 0; i < 40; i += 1) {
    const now = (await metrics(hid)).top;
    if (now === last) return;
    last = now;
    await sleep(150);
  }
};
const box = await page.$eval(sel(hid), (t) => {
  const r = t.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
await page.mouse.move(box.x, box.y);
for (let i = 0; i < 30; i += 1) {
  await page.mouse.wheel(0, -400);
  await sleep(20);
}
await settle();
m = await metrics(hid);
check("1 wheel up leaves bottom", m.gap > 2000, m);
for (let i = 0; i < 80; i += 1) {
  await page.mouse.wheel(0, 400);
  await sleep(20);
}
await settle();
m = await metrics(hid);
await shot("wheel-down");
check("1 wheel reaches bottom", m.gap <= 2, m);

await page.mouse.move(box.x, box.y);
await page.mouse.wheel(0, -3000);
await settle();
await page.click(`.pane-agent[data-pane-id="${hid}"] .ag-input`);
for (let i = 0; i < 60; i += 1) await page.keyboard.press("PageDown");
await sleep(500);
m = await metrics(hid);
check("1 PageDown from composer reaches bottom", m.gap <= 2, m);

await page.mouse.move(box.x, box.y);
await page.mouse.wheel(0, -3000);
await settle();
await page.click(`.pane-agent[data-pane-id="${hid}"] .ag-input`);
await page.keyboard.press("End");
await sleep(500);
m = await metrics(hid);
check("1 End from empty composer reaches bottom", m.gap <= 2, m);

await page.mouse.move(box.x, box.y);
await page.mouse.wheel(0, -3000);
await settle();
await page.click(sel(hid), { position: { x: 30, y: 30 } });
await page.keyboard.press("End");
await sleep(500);
m = await metrics(hid);
check("1 End from transcript reaches bottom", m.gap <= 2, m);
await page.keyboard.press("Home");
await sleep(500);
m = await metrics(hid);
check("1 Home from transcript reaches top", m.top === 0, m);
await page.keyboard.press("End");
await sleep(300);

const inject = async (text) => {
  await requestOnce("agent.ui.send", { pane_id: hid, text });
  await page.waitForFunction(([s, wanted]) => document.querySelector(s).textContent.includes(wanted), [sel(hid), text], { timeout: 30_000 });
  await sleep(1500);
};
await page.keyboard.press("End");
await settle();
await inject("새 메시지 따라 내려가기");
m = await metrics(hid);
await shot("follow-new");
check("2 at bottom follows new messages", m.gap <= 2, m);

await page.mouse.move(box.x, box.y);
await page.mouse.wheel(0, -1500);
await settle();
const held = await metrics(hid);
await inject("위로 올렸을 때는 멈추기");
m = await metrics(hid);
await shot("held-up");
check("2 scrolled up stays put", m.gap > 1000 && Math.abs(m.top - held.top) < 5, { held, now: m });
const button = `.pane-agent[data-pane-id="${hid}"] .ag-to-bottom`;
check("2 to-bottom button shows when scrolled up", await page.isVisible(button), {});
await requestOnce("pane.focus", { pane_id: first.pane.pane_id });
await sleep(800);
await requestOnce("pane.focus", { pane_id: hid });
await sleep(1200);
const back = await metrics(hid);
check("2 scrolled-up position survives tab switch", Math.abs(back.top - held.top) < 5, { held, back });

await page.click(button);
await sleep(600);
m = await metrics(hid);
check("2 to-bottom button scrolls to bottom and hides", m.gap <= 2 && !(await page.isVisible(button)), m);
await page.mouse.move(box.x, box.y);
await page.mouse.wheel(0, -1500);
await settle();
await page.click(`.pane-agent[data-pane-id="${hid}"] .ag-input`);
await page.keyboard.type("보내면 맨 아래로");
await page.keyboard.press("Enter");
await sleep(2000);
m = await metrics(hid);
check("2 own send jumps to bottom", m.gap <= 2, m);
await requestOnce("pane.focus", { pane_id: first.pane.pane_id });
await sleep(800);
await requestOnce("pane.focus", { pane_id: hid });
await sleep(1200);
m = await metrics(hid);
check("3 bottom survives tab switch", m.gap <= 2, m);

log("result", failures ? `${failures} failed` : "all passed");
await app.close();
process.exit(failures ? 1 : 0);
