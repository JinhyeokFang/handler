import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startMockAnthropic } from "../scripts/mock-anthropic.mjs";
import { testEnv } from "../scripts/test-env.mjs";
import { demoProject, here } from "./kit.mjs";

export const language = process.argv.includes("--ko") ? "ko" : "en";
export const only = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));

export async function fakeClaude(answer) {
  const mock = await startMockAnthropic();
  const server = createServer(async (request, response) => {
    const chunks = await Array.fromAsync(request);
    const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !["host", "content-length", "connection"].includes(name)));
    const given = await fetch(`${mock.url}${request.url}`, { method: request.method, headers, body: chunks.length > 0 ? Buffer.concat(chunks) : undefined });
    response.writeHead(given.status, { "content-type": given.headers.get("content-type") ?? "application/json" });
    response.end((await given.text()).replace(/답: (?:[^"\\]|\\.)*/g, answer));
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  return {
    use({ home }, project) {
      writeFileSync(join(home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [project]: { hasTrustDialogAccepted: true } } }));
      Object.assign(process.env, { ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
    },
    close() {
      server.close();
      mock.close();
    },
  };
}

export async function openWindow(name, before = async () => undefined) {
  const images = join(here, "images", language);
  mkdirSync(images, { recursive: true });
  const env = await testEnv(`${name}-${language}-${only[0] ?? "all"}`, { language });
  const { requestOnce: call } = env;
  const project = join(env.home, "orbit");
  const git = demoProject(project);
  writeFileSync(join(env.home, ".zshrc"), `PS1='%F{cyan}%1~%f $ '\nexport HANDLER_CONFIG_DIR='${env.configDir}'\n`);
  writeFileSync(join(env.configDir, "config.toml"), `onboarding = false\n\n[ui]\nlanguage = "${language}"\n\n[ui.toast]\ndelivery = "handler"\n\n[ui.sound]\nenabled = false\n`);
  await before(env, project);

  const app = await env.launch();
  await app.evaluate(({ app: electron, BrowserWindow }) => {
    electron.setActivationPolicy("accessory");
    for (const window of BrowserWindow.getAllWindows()) window.blur();
  });
  await app.evaluate(({ ipcMain }) => {
    globalThis.menu = { items: [], pick: null };
    globalThis.copied = "";
    ipcMain.removeAllListeners("handler:clipboard-write");
    ipcMain.on("handler:clipboard-write", (_event, text) => void (globalThis.copied = text));
    ipcMain.removeHandler("handler:context-menu");
    ipcMain.handle("handler:context-menu", (_event, items) => {
      globalThis.menu.items = items.map(({ label }) => label);
      return items.findIndex(({ label }) => label === globalThis.menu.pick);
    });
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.waitForSelector("#panes .pane .xterm-screen", { timeout: 30_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1120, 700));

  const clean = () => page.evaluate(() => document.querySelectorAll(".toast").forEach((toast) => toast.remove()));
  const snapshot = async () => (await call("session.snapshot")).snapshot;
  const first = (await snapshot()).workspaces[0].workspace_id;
  await call("workspace.create", { cwd: project, label: "orbit", focus: true });
  await call("workspace.close", { workspace_id: first });
  await sleep(1000);
  const terminal = async () => (await snapshot()).panes.find(({ kind }) => kind === "terminal").pane_id;
  const type = async (text) => call("pane.send_text", { pane_id: await terminal(), text: `${text}\r` });
  return {
    env,
    call,
    page,
    errors,
    project,
    git,
    snapshot,
    terminal,
    type,
    act: (id) => call("plugin.action.invoke", { action_id: id }),
    async choose(target, label) {
      await app.evaluate((_electron, pick) => void (globalThis.menu.pick = pick), label);
      await target.click({ button: "right" });
      await sleep(500);
      return app.evaluate(() => globalThis.menu.items);
    },
    clean,
    copied: () => app.evaluate(() => globalThis.copied),
    async leave() {
      for (let count = 0; count < 3; count += 1) {
        if ((await page.locator(".layer-backdrop:visible, .popup-frame, .search-panel, #sidebar .sidebar-dashboard.active").count()) === 0) return;
        await page.keyboard.press("Escape");
        await sleep(300);
      }
    },
    async shot(file, { notices = false } = {}) {
      await sleep(350);
      if (!notices) await clean();
      await page.screenshot({ path: join(images, `${file}.png`) });
    },
    fail: (file) => page.screenshot({ path: join(env.configDir, `failed-${file}.png`) }),
  };
}
