import { _electron as electron } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { shotRoot, testEnv, tmpRoot } from "./test-env.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const env = await testEnv("dext3", { home: join(tmpRoot, "dev-ext-home", "dext3"), freshHome: true });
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
  const path = join(shotDir, `handler-dev-ext-usage-${name}.png`);
  await page.screenshot({ path });
  log("screenshot", path);
};
const snapshot = async () => (await requestOnce("session.snapshot")).snapshot;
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
    await requestOnce("popup.close").catch(() => undefined);
    for (const pane of (await snapshot()).panes.filter((p) => p.kind === "plugin")) await requestOnce("pane.close", { pane_id: pane.pane_id }).catch(() => undefined);
  }
};

const app = await electron.launch({ args: ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", appDir], env: { ...process.env } });
const page = await app.firstWindow();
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


await attempt("Claude usage in the menu", async () => {
  const t0 = Date.now();
  const details = await requestOnce("ext.usage.details", {});
  log("first call of ext.usage.details", `${Date.now() - t0}ms, limits ${details.limits.length}, models_week ${details.models_week.length}`);
  const t1 = Date.now();
  await requestOnce("ext.usage.details", {});
  log("second call of ext.usage.details", `${Date.now() - t1}ms`);
  const clicked = await app.evaluate(({ Menu }) => {
    const find = (items) => {
      for (const item of items) {
        if (String(item.label).includes("Claude 사용량")) return item;
        const sub = item.submenu ? find(item.submenu.items) : null;
        if (sub) return sub;
      }
      return null;
    };
    const item = find(Menu.getApplicationMenu()?.items ?? []);
    if (!item) return false;
    item.click();
    return true;
  });
  check("the View menu has Claude usage", clicked);
  await page.waitForSelector(".hx-root .hx-table", { timeout: 20000 });
  await sleep(1000);
  const text = await page.locator(".hx-root").first().textContent();
  check("used, remaining, and reset time per limit", text.includes("남은 양") && text.includes("초기화"), text.slice(0, 160));
  check("usage table per model", (await page.locator(".hx-root .hx-table tr").count()) > 2);
  check("last update time and refresh button", /\d+(초|분|시간) 전 받은 값/.test(text) && (await page.locator(".hx-root button", { hasText: "새로고침" }).count()) === 1);
  await shot(page, "details");
  await page.locator(".hx-root button", { hasText: "새로고침" }).click();
  await sleep(4000);
  check("the table stays after a refresh", (await page.locator(".hx-root .hx-table").count()) > 0);
  await page.keyboard.press("Escape");
});

await sleep(1500);
await app.close();
await requestOnce("server.stop").catch(() => undefined);
log("result", `${results.filter((r) => r.ok).length}/${results.length} ok`);
