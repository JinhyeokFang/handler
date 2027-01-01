import { _electron as electron } from "playwright";
import { guard, waitDaemon } from "./claude-pane-env.mjs";
import { shotRoot } from "./test-env.mjs";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ownHome } from "./own-home.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const configDir = join(root, ".tmp", "dev-agent-ui-panes");
process.env.HANDLER_CONFIG_DIR = configDir;
for (const key of Object.keys(process.env)) {
  if (key.startsWith("HERDR_") || key.startsWith("CLAUDE") || key === "CLAUDECODE" || (/^HANDLER?_/.test(key) && key !== "HANDLER_CONFIG_DIR")) delete process.env[key];
}
ownHome(join(root, ".tmp", "dau-home"));
const { requestOnce } = await guard(configDir);
mkdirSync(join(configDir, "work"), { recursive: true });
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
const a = (await requestOnce("agent.ui.open", { placement: "tab", cwd: join(configDir, "work"), model: "haiku", focus: true })).pane.pane_id;
await sleep(1500);
const b = (await requestOnce("pane.split", { target_pane_id: a, direction: "right", focus: false, command: "while true; do printf '\\033]2;t%s\\007' $RANDOM; sleep 0.2; done" })).pane.pane_id;
await sleep(1500);
const state = () => page.evaluate(() => ({
  panes: [...document.querySelectorAll("#panes .pane")].map((p) => p.dataset.paneId),
  focused: [...document.querySelectorAll("#panes .pane.focused")].map((p) => p.dataset.paneId),
  active: document.activeElement?.closest(".pane")?.dataset.paneId ?? null,
}));
let s = await state();
check("split shows two panes", s.panes.length === 2 && s.panes.includes(a) && s.panes.includes(b), s);
await requestOnce("pane.focus", { pane_id: b });
await sleep(800);
s = await state();
check("focus moves to terminal pane", s.focused.length === 1 && s.focused[0] === b && s.active === b, s);
await page.click(`.pane[data-pane-id="${a}"] .ag-transcript`);
await sleep(800);
s = await state();
check("click focuses agent pane", s.focused[0] === a && s.active === a, s);
await requestOnce("pane.zoom", { pane_id: a }).catch((e) => console.log("zoom err", e.message));
await sleep(800);
s = await state();
check("zoom shows one pane", s.panes.length === 1 && s.panes[0] === a, s);
await requestOnce("pane.zoom", { pane_id: a }).catch(() => null);
await sleep(800);
s = await state();
check("unzoom shows two panes", s.panes.length === 2, s);
await requestOnce("pane.close", { pane_id: b });
await sleep(800);
s = await state();
check("close leaves one pane", s.panes.length === 1 && s.panes[0] === a && s.active === a, s);
await page.screenshot({ path: join(shotRoot, "claude-panes.png") });
console.log(failures ? `result: ${failures} failed` : "result: all passed");
await app.close();
