import { _electron as electron } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { shotRoot, testEnv, tmpRoot } from "./test-env.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const env = await testEnv("dext", { home: join(tmpRoot, "dev-ext-home", "dext"), freshHome: true });
const { home: fakeHome, configDir } = env;
const bin = env.bin;
const { requestOnce } = env.shared;
env.seedUsage();
env.seedSessions(env.work("past"));

const keys = [
  ["prefix+f", "handler.search.open"],
  ["prefix+shift+i", "handler.side.toggle-folder"],
];
writeFileSync(join(configDir, "config.toml"), keys.map(([key, command]) => `[[keys.command]]\nkey = "${key}"\ntype = "plugin_action"\ncommand = "${command}"\n`).join("\n"));

const repo = join(configDir, "repo");
mkdirSync(join(repo, "src"), { recursive: true });
writeFileSync(join(repo, "README.md"), "# Handler test\n\nThis line has a typo hear.\n\n- one\n- two\n");
writeFileSync(join(repo, "src", "app.ts"), "export function add(a: number, b: number): number {\n  return a + b;\n}\n");
writeFileSync(join(repo, "notes.py"), "print('hello')\n");
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
git("init", "-q", "-b", "main");
git("add", ".");
git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init");
writeFileSync(join(repo, "src", "app.ts"), "export function add(a: number, b: number): number {\n  return a + b + 0;\n}\n");
writeFileSync(join(repo, "new.md"), "# New\n");

const appDir = join(root, "packages", "app");
const shotDir = shotRoot;
const results = [];
const log = (label, value) => console.log(`${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  log(ok ? "ok" : "FAIL", `${name}${detail ? ` (${detail})` : ""}`);
};
const shot = async (page, name) => {
  const path = join(shotDir, `handler-dev-ext-${name}.png`);
  await page.screenshot({ path });
  log("screenshot", path);
};
const snapshot = async () => (await requestOnce("session.snapshot")).snapshot;
const sideOf = (now) => now.panes.find((pane) => pane.plugin?.plugin_id === "handler.side" && pane.tab_id === now.focused_tab_id);
const sideViewOf = (now) => (sideOf(now) ? now.tabs.find((tab) => tab.tab_id === now.focused_tab_id)?.side?.view : undefined);
const prefix = async (page, key) => {
  await page.keyboard.press("Control+b");
  await sleep(80);
  await page.keyboard.press(key);
  await sleep(1200);
};
const attempt = async (name, work) => {
  try {
    await work();
  } catch (error) {
    check(name, false, String(error?.message ?? error).split("\n")[0]);
    await shot(page, `fail-${name.replace(/[^A-Za-z0-9-]+/g, "_")}`).catch(() => undefined);
    await requestOnce("popup.close").catch(() => undefined);
    await page.keyboard.press("Escape").catch(() => undefined);
    for (const pane of (await snapshot()).panes.filter((p) => p.kind === "plugin")) await requestOnce("pane.close", { pane_id: pane.pane_id }).catch(() => undefined);
  }
};

const app = await electron.launch({ args: ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", appDir], env: { ...process.env } });
await app.evaluate(({ app: electronApp, BrowserWindow, clipboard }) => {
  let held = "";
  clipboard.writeText = (text) => (held = text);
  clipboard.readText = () => held;
  electronApp.setActivationPolicy("accessory");
  for (const window of BrowserWindow.getAllWindows()) window.blur();
});
const page = await app.firstWindow();
page.setDefaultTimeout(8000);
await page.waitForSelector(".pane .xterm-screen", { timeout: 20_000 });
await sleep(1000);
let snap = await snapshot();
const repoTab = await requestOnce("tab.create", { workspace_id: snap.focused_workspace_id, cwd: repo, focus: true, label: "ABC-12 repo" });
const shell = repoTab.root_pane?.pane_id ?? repoTab.tab?.root_pane_id ?? (await snapshot()).focused_pane_id;
page.on("close", () => log("window", "닫힘"));
page.on("crash", () => log("window", "renderer crash"));
page.on("console", (message) => {
  if (message.type() === "error") log("console", message.text().slice(0, 300));
});
const second = await requestOnce("tab.create", { workspace_id: snap.focused_workspace_id, focus: false, label: "server logs" }).catch(() => null);
await sleep(1500);
await page.click(".pane .xterm-screen");

await attempt("P-045 search window", async () => {
  await prefix(page, "f");
  await page.waitForSelector(".search-panel .search-row", { timeout: 5000 });
  const recent = await page.locator(".search-panel .search-row").allTextContents();
  check("P-045 prefix+f opens the search window with recent tabs", recent.length >= 1 && (await page.locator(".search-chip.active").textContent()) === "모두", recent.join(" | "));
  await shot(page, "bar");
  await page.keyboard.type("serv");
  await sleep(400);
  const filtered = await page.locator(".search-panel .search-row").allTextContents();
  check("P-049 filters and highlights the search", filtered.length >= 1 && filtered[0].includes("server logs") && (await page.locator(".search-panel .search-row mark").count()) > 0, filtered.join(" | "));
  await page.keyboard.press("Enter");
  await sleep(800);
  snap = await snapshot();
  const target = snap.tabs.find((tab) => tab.label === "server logs");
  check("P-052 Enter goes to the tab", !!target && snap.focused_tab_id === target.tab_id);
  await requestOnce("pane.focus", { pane_id: shell });
  await sleep(500);
  await page.click(".pane .xterm-screen");
  await prefix(page, "f");
  await page.keyboard.press("!");
  await sleep(300);
  const chips = await page.locator(".search-chip.active").allTextContents();
  check("P-051 ! filter", chips.join("|") === "워크스페이스·탭·칸|! 승인 대기", chips.join(" | "));
  await page.keyboard.press("Escape");
  await sleep(500);
  check("P-052 Esc closes it", (await page.locator(".search-panel").count()) === 0);
});

await attempt("P-071 file viewer", async () => {
  await page.click(".pane .xterm-screen");
  await prefix(page, "Shift+I");
  await page.waitForSelector(".hx-root .hx-row", { timeout: 8000 });
  await sleep(1200);
  snap = await snapshot();
  check("P-071 the folder opens in the side panel with the cursor in it", sideOf(snap)?.pane_id === snap.focused_pane_id && sideViewOf(snap) === "folder");
  const tree = (await page.locator(".hx-root .hx-row").allTextContents()).join(" | ");
  const srcRow = page.locator(".hx-root .hx-row", { hasText: "src" }).first();
  check("P-074 marks changed files (src dot, new.md ?)", tree.includes("new.md?") && (await srcRow.locator("svg.hx-st-working").count()) === 1, tree);
  await page.keyboard.press("c");
  await sleep(600);
  const changed = (await page.locator(".hx-root .hx-row").allTextContents()).join(" | ");
  check("P-074 c shows only changed files", changed.includes("app.tsM") && !changed.includes("README.md"), changed);
  await page.keyboard.press("]");
  await sleep(1200);
  const head = await page.locator(".hx-root .hx-header.hx-muted").first().textContent();
  check("P-073·P-074 ] opens the next changed file in the editor", head.includes("app.ts") && (await page.locator(".hx-root .hx-editor").count()) > 0, head);
  await page.keyboard.press("v");
  await page.waitForSelector(".hx-diff-add", { timeout: 5000 });
  check("P-073 diff lines", (await page.locator(".hx-diff-add").count()) > 0);
  await shot(page, "viewer-diff");
  await page.keyboard.press("c");
  await sleep(500);
  await page.keyboard.press("f");
  await page.keyboard.type("readme");
  await sleep(300);
  await page.keyboard.press("Enter");
  await sleep(1200);
  check("P-073·P-075 f finds README and renders it", (await page.locator(".hx-root .live-document h1").count()) > 0);
  await shot(page, "viewer-markdown");
  await page.keyboard.press("Escape");
  await page.keyboard.press("s");
  await page.keyboard.type("return");
  await sleep(300);
  await page.keyboard.press("Enter");
  await sleep(1500);
  const search = await page.locator(".hx-overlay-box .hx-row").allTextContents().catch(() => []);
  if (search.length > 0) {
    check("P-075 s searches the contents", search.join(" ").includes("src/app.ts:2"), search.join(" | "));
    await page.keyboard.press("Enter");
    await sleep(1200);
  } else {
    await sleep(1200);
  }
  const code = await page.evaluate(() => {
    const area = document.activeElement;
    if (!area.classList.contains("hx-editor-area")) return "";
    const node = getSelection().focusNode;
    return (node.nodeType === Node.TEXT_NODE ? node.parentElement : node).closest(".hx-editor-line").textContent;
  });
  await page.keyboard.press("Escape");
  check("P-075 opens at the found line", code.includes("return a + b"), code);
  await page.keyboard.press("?");
  await sleep(300);
  check("P-076 ? help", (await page.locator(".hx-overlay-box").textContent()).includes("단축키"));
  await page.keyboard.press("Escape");
  await page.keyboard.press("q");
  await sleep(800);
  snap = await snapshot();
  check("P-071 q closes it", !sideOf(snap));
});

if (second) await requestOnce("tab.close", { tab_id: second.tab.tab_id }).catch(() => undefined);
await sleep(2000);
await app.close();
await requestOnce("server.stop").catch(() => undefined);
log("result", `${results.filter((r) => r.ok).length}/${results.length} ok`);
