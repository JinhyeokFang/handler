import { _electron as electron } from "playwright";
import { guard, waitDaemon } from "./claude-pane-env.mjs";
import { shotRoot } from "./test-env.mjs";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ownHome } from "./own-home.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const configDir = join(root, ".tmp", "dev-agent-ui-g092");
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
const hour = 3600;
const now = Math.floor(Date.now() / 1000);
const resets = { five_hour: now + 3 * hour, seven_day: now + 100 * hour, seven_day_opus: now - hour };
writeFileSync(
  join(configDir, "claude-usage.json"),
  JSON.stringify({ default: { five_hour: { used: 69, resets_at: resets.five_hour, at: Date.now() }, seven_day: { used: 63, resets_at: resets.seven_day, at: Date.now() }, seven_day_opus: { used: 40, resets_at: resets.seven_day_opus, at: Date.now() } } }),
);
const app = await electron.launch({ args: ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", join(root, "packages", "app")], env: { ...process.env } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("pageerror", e.message));
page.on("console", (m) => { if (m.text().startsWith("SLDBG")) console.log(m.text()); });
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
const input = join(process.env.HOME, "statusline-input.json");
rmSync(input, { force: true });
const send = (message, seq) => app.evaluate(({ BrowserWindow }, envelope) => {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send("handler:events", [envelope]);
}, { event: "agent_message", data: { pane_id: id, seq, message } });
await send({ type: "system", subtype: "init", cwd: work, session_id: "s", model: "claude-haiku-4-5", tools: [], mcp_servers: [], permissionMode: "default", slash_commands: [], apiKeySource: "none", output_style: "default", uuid: "init-x", claude_code_version: "2.1.346" }, 90001);
for (let i = 0; i < 40 && !existsSync(input); i += 1) await sleep(250);
const data = existsSync(input) ? JSON.parse(readFileSync(input, "utf8")) : null;
check("fake statusLine ran", !!data, {});
check("rate_limits five_hour/seven_day from the readings the daemon keeps", data?.rate_limits?.five_hour?.used_percentage === 69 && data?.rate_limits?.five_hour?.resets_at === resets.five_hour && data?.rate_limits?.seven_day?.used_percentage === 63 && data?.rate_limits?.seven_day?.resets_at === resets.seven_day, data?.rate_limits);
check("a window that already reset is left out", !!data?.rate_limits && !("seven_day_opus" in data.rate_limits), data?.rate_limits);
await sleep(800);
await page.screenshot({ path: join(shotDir, "handler-dev-agent-ui-g092-01-statusline.png") });
await page.click(`.pane-agent[data-pane-id="${id}"] .ag-more-button`);
const status = `.ag-more-row[data-key="status"] .ag-statusline`;
await page.waitForSelector(status, { timeout: 5000 }).catch(() => null);
await page.screenshot({ path: join(shotDir, "handler-dev-agent-ui-g092-02-more.png") });
const lines = await page.$$eval(status, (nodes) => nodes.map((n) => ({ text: n.textContent, red: [...n.querySelectorAll("span")].some((s) => s.style.color && s.textContent.startsWith("SL-red")) })));
check("status line text shown", lines.some((l) => l.text.includes("SL-ok")), lines.map((l) => l.text.slice(0, 40)));
check("long colored line kept", lines.some((l) => l.red && l.text.includes("x".repeat(100))), lines.map((l) => ({ len: l.text.length, red: l.red })));
check("second line shown", lines.some((l) => l.text === "SL-second-line"), {});
console.log(failures ? `result: ${failures} failed` : "result: all passed");
await app.close();

