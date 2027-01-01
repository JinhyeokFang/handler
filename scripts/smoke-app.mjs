import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { packagedApp, testEnv } from "./test-env.mjs";

const args = process.argv.slice(2);
const packaged = args.includes("--packaged");
const only = args.find((arg) => !arg.startsWith("--"))?.split(",") ?? null;
const keep = args.includes("--keep");

const env = await testEnv("smoke-app");
const { requestOnce, root, configDir } = env;
if (packaged && !packagedApp()) {
  console.log("✗ dist/Handler.app is missing; run npm run package first");
  process.exit(1);
}
if (!packaged && !existsSync(join(root, "packages", "app", "dist", "main.js"))) {
  console.log("✗ packages/app/dist is missing; run npm run build first");
  process.exit(1);
}

const shots = env.work("shots");
const repo = env.work("repo");
writeFileSync(join(repo, "README.md"), "# smoke\n\nhandle 화면 스모크.\n");
const report = [];
const wanted = (name) => !only || only.some((item) => name === item || name.startsWith(`${item}/`));

const app = await env.launch({ packaged, colorScheme: null });
const page = await app.firstWindow();
const errors = [];
page.on("console", (message) => {
  if (message.type() === "error") errors.push(message.text());
});
page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));

const textOf = (selector) =>
  page.evaluate((sel) => {
    const node = sel ? document.querySelector(sel) : null;
    if (!node) return { found: false, text: 0, media: false };
    const text = (node.innerText ?? "").trim().length;
    const media = !!node.querySelector("img, canvas, svg, webview, iframe, video, .xterm-screen");
    return { found: true, text, media };
  }, selector);

const command = (name) =>
  app.evaluate(({ BrowserWindow }, value) => {
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send("handler:command", value);
  }, name);

const lastLayer = "#layers > :last-child";

const step = async (name, open, probe, close) => {
  if (!wanted(name)) return;
  const before = errors.length;
  let found = false;
  let text = 0;
  let media = false;
  let failure = null;
  try {
    const selector = await open();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await sleep(250);
      ({ found, text, media } = await textOf(selector ?? probe));
      if (found && (text > 0 || media)) break;
    }
  } catch (error) {
    failure = String(error?.message ?? error).split("\n")[0];
  }
  const file = join(shots, `${name.replaceAll("/", "__")}.png`);
  await page.screenshot({ path: file }).catch(() => undefined);
  const stepErrors = errors.slice(before);
  if (failure) stepErrors.unshift(failure);
  const blank = !found || (text === 0 && !media);
  report.push({ route: name, textLength: text, blank, missing: !found, errors: stepErrors, screenshot: file });
  try {
    await close?.();
  } catch {}
  await page.keyboard.press("Escape").catch(() => undefined);
  await sleep(300);
};

await page.waitForSelector(".pane .xterm-screen", { timeout: 60_000 }).catch(() => undefined);
await sleep(1000);
let snapshot = (await requestOnce("session.snapshot")).snapshot;
const tab = await requestOnce("tab.create", { workspace_id: snapshot.focused_workspace_id, cwd: repo, focus: true, label: "smoke" });
const shell = tab.root_pane?.pane_id ?? tab.tab?.root_pane_id ?? (await requestOnce("session.snapshot")).snapshot.focused_pane_id;
await sleep(800);

await step("main/terminal", async () => null, ".pane .xterm-screen");
await step("main/sidebar", async () => null, "#sidebar");
await step("main/tabs", async () => null, "#tabs");
await step("overlay/help", () => command("help").then(() => lastLayer));
await step("view/settings", () => command("settings").then(() => "#set-view:not(.hidden)"));
await step("overlay/goto", () => command("goto").then(() => lastLayer));
await step("view/dashboard", () => command("dashboard").then(() => "#dash-view:not(.hidden)"), null, () => command("dashboard"));
await step("menu/claude-usage", () => command("claude-usage").then(() => lastLayer), null, () => requestOnce("popup.close").catch(() => undefined));

let agentPane = null;
await step(
  "pane/agent",
  async () => {
    const opened = await requestOnce("agent.ui.open", { placement: "tab", cwd: repo, focus: true });
    agentPane = opened.pane?.pane_id ?? null;
    return agentPane ? `.pane[data-pane-id="${agentPane}"]` : null;
  },
  null,
  () => (agentPane ? requestOnce("pane.close", { pane_id: agentPane }) : undefined),
);

const plugins = (await requestOnce("plugin.list")).plugins ?? [];
for (const plugin of plugins.filter((item) => item.missing_tools.length === 0)) {
  for (const pane of plugin.panes ?? []) {
    const name = `plugin/${plugin.plugin_id}/${pane.id}`;
    let opened = null;
    await step(
      name,
      async () => {
        await requestOnce("pane.focus", { pane_id: shell }).catch(() => undefined);
        const placement = pane.placement ?? "split";
        const request = { plugin_id: plugin.plugin_id, entrypoint: pane.id, placement, focus: true };
        if (placement === "split" || placement === "zoomed") Object.assign(request, { target_pane_id: shell, direction: "right" });
        const result = await requestOnce("plugin.pane.open", request);
        opened = result.plugin_pane?.pane?.pane_id ?? result.pane?.pane_id ?? null;
        if (placement === "popup") return lastLayer;
        return opened ? `.pane[data-pane-id="${opened}"]` : null;
      },
      null,
      async () => {
        await requestOnce("popup.close").catch(() => undefined);
        if (opened) await requestOnce("plugin.pane.close", { pane_id: opened }).catch(() => requestOnce("pane.close", { pane_id: opened }).catch(() => undefined));
      },
    );
  }
}

if (packaged) {
  const cli = join(root, "dist", "Handler.app", "Contents", "Resources", "bin", "handler");
  const CLI = [["workspace", "list"], ["agent", "list"], ["--help"], ["--default-config"], ["--skill"], ["api", "schema", "--json"], ...["bash", "zsh", "fish", "elvish", "powershell"].map((shellName) => ["completion", shellName])];
  for (const cliArgs of CLI.filter((item) => wanted(`cli/${item.join(" ")}`))) {
    const result = spawnSync(cli, cliArgs, { encoding: "utf8", timeout: 20_000, maxBuffer: 64 * 1024 * 1024 });
    const text = (result.stdout ?? "").trim().length;
    const failed = result.status === 0 ? [] : [(result.stderr || result.error?.message || `exit ${result.status}`).trim().split("\n")[0]];
    report.push({ route: `cli/${cliArgs.join(" ")}`, textLength: text, blank: text === 0, missing: false, errors: failed });
  }
}

writeFileSync(join(shots, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
for (const item of report) {
  const bad = item.errors.length > 0 || item.blank;
  console.log(`${bad ? "✗" : "✓"} ${item.route.padEnd(44)} ${String(item.textLength).padStart(5)} characters${item.missing ? " · no screen" : item.blank ? " · empty screen" : ""}${item.errors.length ? ` · ${item.errors.length} errors: ${item.errors[0].slice(0, 140)}` : ""}`);
}
console.log(`\nscreenshots and report.json: ${shots}`);
const left = keep ? [] : await env.stop();
if (left.length > 0) console.log(`ended leftover test processes by PID: ${left.join(", ")}`);
process.exit(report.some((item) => item.errors.length > 0 || item.blank) ? 1 : 0);
