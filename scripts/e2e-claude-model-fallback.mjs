import { _electron as electron } from "playwright";
import { guard, waitDaemon } from "./claude-pane-env.mjs";
import { shotRoot } from "./test-env.mjs";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ownHome } from "./own-home.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const configDir = join(root, ".tmp", "dev-agent-ui-g036");
process.env.HANDLER_CONFIG_DIR = configDir;
for (const key of Object.keys(process.env)) {
  if (key.startsWith("HERDR_") || key.startsWith("CLAUDE") || key === "CLAUDECODE" || (/^HANDLER?_/.test(key) && key !== "HANDLER_CONFIG_DIR")) delete process.env[key];
}
ownHome(join(root, ".tmp", "dau-home"));
const { requestOnce } = await guard(configDir);
const work = join(configDir, "work");
mkdirSync(work, { recursive: true });
const shotDir = shotRoot;
let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${label}: ${JSON.stringify(detail)}`);
};
const app = await electron.launch({ args: ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", join(root, "packages", "app")], env: { ...process.env } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("pageerror", e.message));
await page.waitForSelector("#panes", { timeout: 20_000 });
await waitDaemon(requestOnce);
await sleep(1500);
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
await sleep(2000);
await app.evaluate(({ ipcMain }) => {
  const handlers = ipcMain._invokeHandlers;
  const original = handlers.get("handler:request");
  globalThis.__sent = [];
  handlers.set("handler:request", (event, method, params) => {
    if (method === "agent.ui.respond") {
      globalThis.__sent.push({ method, params });
      return Promise.resolve({ type: "ok" });
    }
    return original(event, method, params);
  });
});
const request = (rid) => ({
  id: rid, kind: "dialog", tool_name: "refusal_fallback_prompt", tool_use_id: null, input: {}, title: null, display_name: null, description: null, decision_reason: null, blocked_path: null, suggestions: [], default_to_no: false, no_always: false, agent_id: null,
  payload: { originalModel: "claude-opus-5-5", fallbackModel: "claude-sonnet-5-5", apiRefusalCategory: "cyber" },
});
const inject = (rid) => app.evaluate(({ BrowserWindow }, envelope) => {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send("handler:events", [envelope]);
}, { event: "agent_request", data: { pane_id: id, request: request(rid) } });
const pane = `.pane-agent[data-pane-id="${id}"]`;
await inject("g036-a");
await page.waitForSelector(`${pane} .ag-permission`, { timeout: 5000 });
await sleep(400);
await page.screenshot({ path: join(shotDir, "handler-dev-agent-ui-g036-01-dialog.png") });
const text = await page.textContent(`${pane} .ag-permission`);
check("dialog shows models and choices", text.includes("claude-opus-5-5 → claude-sonnet-5-5 (cyber)") && text.includes("claude-sonnet-5-5") && text.includes("멈추기"), text);
await page.keyboard.press("1");
await sleep(500);
let sent = await app.evaluate(() => globalThis.__sent);
check("1 answers retry_fallback", sent.at(-1)?.params?.request_id === "g036-a" && sent.at(-1)?.params?.result?.result === "retry_fallback" && sent.at(-1)?.params?.result?.behavior === "completed", sent.at(-1));
check("dialog closes after answer", !(await page.isVisible(`${pane} .ag-permission`)), {});
await inject("g036-b");
await page.waitForSelector(`${pane} .ag-permission`, { timeout: 5000 });
await page.keyboard.press("Escape");
await sleep(500);
sent = await app.evaluate(() => globalThis.__sent);
check("Esc answers cancelled", sent.at(-1)?.params?.request_id === "g036-b" && sent.at(-1)?.params?.result?.behavior === "cancelled", sent.at(-1));
await inject("g036-c");
await page.waitForSelector(`${pane} .ag-permission`, { timeout: 5000 });
await page.keyboard.press("2");
await sleep(500);
sent = await app.evaluate(() => globalThis.__sent);
check("2 (Stop) answers cancelled", sent.at(-1)?.params?.request_id === "g036-c" && sent.at(-1)?.params?.result?.behavior === "cancelled", sent.at(-1));
console.log(failures ? `result: ${failures} failed` : "result: all passed");
await app.close();
