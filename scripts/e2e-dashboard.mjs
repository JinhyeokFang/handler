import { _electron as electron } from "playwright";
import { build } from "esbuild";
import { copyFileSync, cpSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { guardedShared, shotRoot } from "./test-env.mjs";
import { approvalCss } from "../packages/app/approval-css-plugin.mjs";
import { locales, localesDir } from "../packages/app/locales-plugin.mjs";
import { ownHome } from "./own-home.mjs";

const repo = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const root = join(repo, ".tmp", "dev-dash");
const configDir = join(root, "config");
const testHome = join(root, "home");
const appDir = join(repo, "packages/app");
const outDir = join(appDir, "dist-dev-dash");
const shotDir = shotRoot;
for (const key of Object.keys(process.env)) if (/^(HANDLER?_|HERDR_|CLAUDE)/.test(key)) delete process.env[key];
process.env.HANDLER_CONFIG_DIR = configDir;
ownHome(testHome);
process.env.ZDOTDIR = testHome;
const { requestOnce, writeConfigValue, apiSocketPath } = await guardedShared();
for (const [name, path] of Object.entries({ socket: apiSocketPath(), home: homedir(), config: configDir })) {
  if (!path.startsWith(root + sep)) throw new Error(`refusing to run: ${name} ${path} is outside ${root}`);
}
if (await requestOnce("ping").then(() => true, () => false)) throw new Error("refusing to run: a daemon already answers on the test socket");

rmSync(root, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
mkdirSync(shotDir, { recursive: true });
mkdirSync(configDir, { recursive: true });
const cfgPath = join(configDir, "config.toml");
writeFileSync(cfgPath, "onboarding = false\n\n[keys]\nclose_pane = \"cmd+w\"\n\n[folders]\nscreenshots = \"~/screenshots\"\n");
writeConfigValue("theme", "auto_switch", true, cfgPath);
const shots = join(testHome, "screenshots");
mkdirSync(shots, { recursive: true });
copyFileSync(join(appDir, "assets", readdirSync(join(appDir, "assets")).find((name) => name.endsWith(".png"))), join(shots, "ABC-1-screen.png"));
await Promise.all([
  build({ entryPoints: [join(appDir, "src/main/main.ts")], outfile: join(outDir, "main.js"), bundle: true, platform: "node", format: "esm", target: "node22", external: ["electron", "@handler/daemon"], logLevel: "error" }),
  build({ entryPoints: [join(appDir, "src/preload/window.ts")], outfile: join(outDir, "window.cjs"), bundle: true, platform: "node", format: "cjs", target: "node22", external: ["electron"], logLevel: "error" }),
  build({ entryPoints: [join(appDir, "src/renderer/app.ts")], outfile: join(outDir, "renderer.js"), bundle: true, platform: "browser", format: "iife", target: "chrome130", loader: { ".css": "css" }, external: ["font-finder", "util"], logLevel: "error", plugins: [locales, approvalCss] }),
]);
copyFileSync(join(appDir, "src/renderer/index.html"), join(outDir, "index.html"));
cpSync(localesDir, join(outDir, "locales"), { recursive: true });

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};
const app = await electron.launch({ args: ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", join(outDir, "main.js")], env: { ...process.env } });
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.waitForSelector(".sidebar-dashboard", { timeout: 20000 });
  const snapshot = async () => (await requestOnce("session.snapshot")).snapshot;
  await requestOnce("workspace.create", { label: "시험 팀", focus: true, cwd: testHome });
  const workspace = (await snapshot()).workspaces.find((item) => item.label === "시험 팀");
  const paneOf = async (label) => {
    const snap = await snapshot();
    const tab = snap.tabs.find((item) => item.workspace_id === workspace.workspace_id && item.label === label);
    return snap.panes.find((item) => item.tab_id === tab?.tab_id)?.pane_id;
  };
  for (const label of ["그림", "글"]) await requestOnce("tab.create", { workspace_id: workspace.workspace_id, label, focus: false, cwd: testHome });
  const paneA = await paneOf("그림");
  const paneB = await paneOf("글");
  const report = (pane_id, state) => requestOnce("pane.report_agent", { pane_id, agent: "claude", source: "smoke-dash", state });
  await report(paneA, "working");
  await report(paneB, "blocked");
  await sleep(1500);

  const requests = () => app.evaluate(() => globalThis.__dashRequests ?? 0);
  await app.evaluate(({ ipcMain }) => {
    const original = ipcMain._invokeHandlers?.get("handler:request");
    if (!original) return;
    globalThis.__dashRequests = 0;
    ipcMain.removeHandler("handler:request");
    ipcMain.handle("handler:request", (event, method, params) => {
      if (method === "ext.pane.activity") globalThis.__dashRequests += 1;
      return original(event, method, params);
    });
  });
  check("sidebar badge", (await page.textContent(".sidebar-dashboard-count")) === "1");
  const size = () => page.evaluate(() => document.querySelector(".pane.focused")?.getBoundingClientRect().width);
  const before = await size();
  await page.click(".sidebar-dashboard");
  await page.waitForSelector(".dash-member", { timeout: 5000 });
  await sleep(500);
  check("the terminal keeps its size", (await size()) === before, String(before));
  check("waiting for an answer", (await page.locator(".dash-need").count()) === 1, await page.locator(".dash-needs").innerText());
  check("one line per pane", (await page.locator(".dash-teams").innerText()).includes("그림"), await page.locator(".dash-teams").innerText());
  check("without workspace records there are no recent results", (await page.locator(".dash-result").count()) === 0);
  await page.screenshot({ path: join(shotDir, "handler-dash-dark.png") });

  await page.keyboard.press("2");
  await page.waitForSelector(".dash-media-card", { timeout: 5000 });
  await page.fill(".dash-search", "abc-1");
  check("found in the archive by ticket", (await page.locator(".dash-media-card").count()) === 1);
  await page.locator(".dash-media-card").first().click();
  await page.waitForFunction(() => (document.querySelector(".dash-media-view img")?.naturalWidth ?? 0) > 0, null, { timeout: 5000 });
  await page.screenshot({ path: join(shotDir, "handler-dash-media.png") });
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Escape");
  await page.keyboard.press("1");

  const hold = `hold:${paneB} 쉬는 중`;
  await page.evaluate((key) => window.handler.request("client.ui_state.set", { collapsed_space_keys: [key] }), hold);
  await page.reload();
  await page.waitForSelector(".sidebar-dashboard", { timeout: 20000 });
  await sleep(1000);
  check("a held pane leaves the approval count", (await page.locator(".sidebar-dashboard-count").count()) === 0);
  check("the dashboard opens again after a reload", (await page.locator("#dash-view:not(.hidden)").count()) === 1);
  await page.waitForSelector("button.dash-held", { timeout: 5000 });
  check("the reason for holding shows", (await page.locator("button.dash-held").innerText()).includes("쉬는 중") && (await page.locator(".dash-need").count()) === 0);
  await page.locator(".dash-section.dash-held button", { hasText: "보류 풀기" }).click();
  await sleep(400);
  check("releasing the hold counts it again", (await page.locator(".dash-need").count()) === 1);

  const count = (await snapshot()).panes.length;
  await page.keyboard.press("Meta+w");
  await sleep(600);
  check("Cmd+W closes only the dashboard", (await page.locator("#dash-view.hidden").count()) === 1 && (await snapshot()).panes.length === count);
  await page.keyboard.press("Meta+0");
  await page.waitForSelector("#dash-view:not(.hidden) .dash-need", { timeout: 5000 });
  const target = await page.locator(".dash-need").first().getAttribute("data-key");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await sleep(900);
  const focused = (await snapshot()).focused_pane_id;
  check("Enter goes to the pane", target === `need:${focused}` && (await page.locator("#dash-view.hidden").count()) === 1, `${target} ${focused}`);
  await report(paneA, "idle");
  await page.evaluate(() => {
    const real = Date.now.bind(Date);
    Date.now = () => real() + 7 * 3600_000;
  });
  await page.keyboard.press("Meta+0");
  await page.waitForSelector("button.dash-idle", { timeout: 5000 });
  await page.locator(`[data-key="idle:${paneA}"]`).click();
  await page.locator(".dash-heading-actions button:not([data-key])").click();
  await page.waitForSelector(".dash-heading-actions .danger, .dash-idle-note", { timeout: 10000 });
  await page.screenshot({ path: join(shotDir, "handler-dash-idle.png") });
  await page.locator(".dash-heading-actions .danger").click();
  await sleep(2500);
  check("only the chosen cleanup candidates end", !(await snapshot()).panes.some((pane) => pane.pane_id === paneA) && (await snapshot()).panes.some((pane) => pane.pane_id === paneB));
  await page.keyboard.press("Escape");
  await sleep(400);
  const closedAt = await requests();
  await sleep(3500);
  check("closing doesn't ask", closedAt > 0 && (await requests()) === closedAt, String(closedAt));
  check("no window errors", errors.length === 0, errors.slice(0, 3).join(" | "));
} finally {
  await app.close().catch(() => undefined);
  await requestOnce("server.stop").catch(() => undefined);
  rmSync(outDir, { recursive: true, force: true });
}
console.log(failed === 0 ? "ok" : `failed ${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
