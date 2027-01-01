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
const configDir = join(root, ".tmp", "dev-agent-ui-g068");
process.env.HANDLER_CONFIG_DIR = configDir;
const home = join(root, ".tmp", "dau-home");
ownHome(home);
const { requestOnce } = await guard(configDir);
const work = join(configDir, process.env.E2E_WORK ?? "work");
mkdirSync(work, { recursive: true });
const sessionId = execFileSync(process.execPath, [join(root, "scripts", "make-long-session.mjs"), home, work, "20"], { encoding: "utf8" }).trim();
const shotDir = shotRoot;
let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${label}: ${JSON.stringify(detail)}`);
};
const app = await electron.launch({ args: ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", join(root, "packages", "app")], env: { ...process.env } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("pageerror", e.message));
page.on("console", (m) => { if (m.text().startsWith("AGDBG")) console.log(m.text()); });
await page.waitForSelector("#panes", { timeout: 20_000 });
await waitDaemon(requestOnce);
await sleep(1500);
const id = (await requestOnce("agent.ui.open", { placement: "workspace", cwd: work, model: "haiku", focus: true, resume: sessionId })).pane.pane_id;
if (process.env.STATEPROBE) {
  void (async () => {
    let last = "";
    for (let i = 0; i < 60; i += 1) {
      const h = await requestOnce("agent.ui.history", { pane_id: id }).catch(() => null);
      const now = h ? `${h.state.status} trust=${h.state.trust_required} msgs=${h.messages.length} sid=${h.state.session_id?.slice(0, 8)}` : "none";
      if (now !== last) console.log(`STATEPROBE ${i * 100}ms ${now}`);
      last = now;
      await sleep(100);
    }
  })();
}
for (let i = 0; i < 40; i += 1) {
  const h = await requestOnce("agent.ui.history", { pane_id: id });
  if (h.state.trust_required) {
    await requestOnce("agent.ui.trust", { pane_id: id, accept: true });
    break;
  }
  if (["idle", "working"].includes(h.state.status)) break;
  await sleep(250);
}
await sleep(3000);
const items = (paneId) => page.$eval(`.pane-agent[data-pane-id="${paneId}"] .ag-transcript`, (t) => t.children.length).catch(() => -1);
const hist = await requestOnce("agent.ui.history", { pane_id: id });
console.log("daemon history", hist.messages.length, hist.state.status, hist.state.session_id, hist.state.trust_required);
if (process.env.STATEPROBE) console.log("ui", JSON.stringify(await page.evaluate((s) => { const p = document.querySelector(s); return { trust: !!p.querySelector(".ag-sealed-trust"), items: p.querySelector(".ag-transcript").children.length, text: p.querySelector(".ag-transcript").textContent.slice(0, 120), status: p.querySelector(".ag-activity")?.textContent?.slice(0, 80) }; }, `.pane-agent[data-pane-id="${id}"]`)));
const original = await items(id);
check("resumed pane shows history", original >= 80, { original });
const before = new Set((await requestOnce("pane.list", {})).panes.map((p) => p.pane_id));
await page.click(`.pane-agent[data-pane-id="${id}"] .ag-input`);
await page.keyboard.type("/fork");
await sleep(300);
await page.keyboard.press("Escape");
await page.keyboard.press("Enter");
let forked = null;
for (let i = 0; i < 40 && !forked; i += 1) {
  await sleep(250);
  forked = (await requestOnce("pane.list", {})).panes.find((p) => !before.has(p.pane_id) && p.kind === "agent")?.pane_id ?? null;
}
check("fork opens new agent pane", !!forked, { forked });
const counts = {};
const started = Date.now();
for (const at of [2500, 6000, 12000]) {
  await sleep(Math.max(0, at - (Date.now() - started)));
  counts[at] = await items(forked);
}
await page.screenshot({ path: join(shotDir, "handler-dev-agent-ui-g068-01-forked.png") });
const forkState = (await requestOnce("agent.ui.history", { pane_id: forked })).state;
check("forked pane shows earlier conversation", counts[12000] >= original - 2, { original, counts, status: forkState.status, session: forkState.session_id, error: forkState.error });
check("forked pane has its own session id", forkState.session_id !== sessionId, { session: forkState.session_id, sessionId });
console.log(failures ? `result: ${failures} failed` : "result: all passed");
await app.close();
