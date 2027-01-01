import { _electron as electron } from "playwright";
import { guard, waitDaemon } from "./claude-pane-env.mjs";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ownHome } from "./own-home.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const configDir = join(root, ".tmp", "dev-agent-ui-imecdp");
process.env.HANDLER_CONFIG_DIR = configDir;
ownHome(join(root, ".tmp", "dau-home"));
const { requestOnce } = await guard(configDir);
const work = join(configDir, "work");
mkdirSync(work, { recursive: true });
let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${label}: ${JSON.stringify(detail ?? {}).slice(0, 300)}`);
};
const app = await electron.launch({ args: ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", join(root, "packages", "app")], env: { ...process.env } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("pageerror", e.message));
await page.waitForSelector("#panes", { timeout: 20_000 });
await waitDaemon(requestOnce);
const id = (await requestOnce("agent.ui.open", { placement: "workspace", cwd: work, model: "haiku", focus: true })).pane.pane_id;
for (let i = 0; i < 40; i += 1) {
  const h = await requestOnce("agent.ui.history", { pane_id: id });
  if (h.state.trust_required) {
    await requestOnce("agent.ui.trust", { pane_id: id, accept: true });
    break;
  }
  if (["idle", "working"].includes(h.state.status)) break;
  await sleep(250);
}
await sleep(1500);
const pane = `.pane-agent[data-pane-id="${id}"]`;
await page.click(`${pane} .ag-input`);
const cdp = await page.context().newCDPSession(page);
await page.evaluate((sel) => {
  const t = document.querySelector(sel);
  window.__mut = 0;
  new MutationObserver((list) => { window.__mut += list.length; }).observe(t.closest(".ag-composer") ?? t.parentElement.parentElement, { subtree: true, childList: true, attributes: true });
  window.__heights = [];
  new ResizeObserver(() => window.__heights.push(t.style.height)).observe(t);
}, `${pane} .ag-input`);
const compose = async (steps, commit) => {
  for (const text of steps) {
    await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
    await sleep(40);
  }
  await cdp.send("Input.insertText", { text: commit });
  await sleep(40);
};
await compose(["ㅇ", "아", "안"], "안");
const midMut = await page.evaluate(() => window.__mut);
await compose(["ㄴ", "녀", "녕"], "녕");
await compose(["ㅎ", "하"], "하");
await compose(["ㅅ", "세"], "세");
await cdp.send("Input.imeSetComposition", { text: "ㅇ", selectionStart: 1, selectionEnd: 1 });
await sleep(30);
await cdp.send("Input.imeSetComposition", { text: "요", selectionStart: 1, selectionEnd: 1 });
await sleep(30);
const duringValue = await page.inputValue(`${pane} .ag-input`);
const sendDisabledDuring = await page.$eval(`${pane} .ag-send`, (b) => b.disabled);
await cdp.send("Input.insertText", { text: "요" });
await sleep(200);
const value = await page.inputValue(`${pane} .ag-input`);
check("composition keeps syllables", value === "안녕하세요", value);
check("value during composition", duringValue === "안녕하세요", duringValue);
const sendEnabled = await page.$eval(`${pane} .ag-send`, (b) => !b.disabled);
check("send button updates after composition ends", sendEnabled, { sendDisabledDuring });
await page.keyboard.press("Enter");
await sleep(1500);
const hist = await requestOnce("agent.ui.history", { pane_id: id });
const user = hist.messages.map((m) => m.message).filter((m) => m?.type === "user").pop();
check("sends Hangul", JSON.stringify(user?.message?.content ?? "").includes("안녕하세요"), user?.message?.content);
console.log("mutations after first syllable", midMut);
console.log(failures ? `result: ${failures} failed` : "result: all passed");
await app.close();
