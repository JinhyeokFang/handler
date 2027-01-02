import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { root, shotRoot, testEnv } from "./test-env.mjs";

const env = await testEnv("first-agent", { onboarding: true });
const bin = env.work("agents");
writeFileSync(join(bin, "codex"), `#!/bin/sh\nexec env FAKE_AGENT=codex FAKE_AGENT_HOME='${env.home}' '${process.execPath}' '${join(root, "scripts/fixtures/agents/codex.mjs")}' "$@"\n`, { mode: 0o755 });
process.env.PATH = `${bin}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`;
delete process.env.HANDLER_CLAUDE_EXECUTABLE;
const config = () => (existsSync(join(env.configDir, "config.toml")) ? readFileSync(join(env.configDir, "config.toml"), "utf8") : "");
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name}${detail && !ok ? `: ${String(detail).slice(0, 400)}` : ""}`);
};
const until = async (label, test, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) {
    const value = await Promise.resolve(test()).catch(() => null);
    if (value) return value;
  }
  throw new Error(`timed out: ${label}`);
};

const app = await env.launch();
const page = await app.firstWindow();
try {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860));
  const dialog = page.locator(".onboarding");
  const radio = (agent) => dialog.locator(`[data-agent="${agent}"]`);
  await until("the welcome screen shows agents", async () => (await dialog.locator("[data-agent]").count()) === 24);
  await until("the installed one is chosen", async () => (await radio("codex").getAttribute("aria-checked")) === "true");
  check("without Claude the installed agent is chosen", /\[agents\]\s*\ndefault = "codex"/.test(config()), config());
  check("the ones that aren't here say so", /설치 안 됨/.test(await radio("claude").innerText()));
  await page.screenshot({ path: join(shotRoot, "first-agent-welcome.png") });
  await radio("gemini").click();
  await until("another one can be chosen", () => /default = "gemini"/.test(config()));
  await radio("codex").click();
  await until("and changed back", () => /default = "codex"/.test(config()));
  await dialog.locator(".dialog-button.primary").click();
  await until("the welcome screen closes", async () => !(await dialog.isVisible()));
  await page.waitForSelector(".pane");
  await sleep(600);
  await page.keyboard.press("Control+b");
  await page.keyboard.press("c");
  await page.waitForSelector(".launcher");
  const rows = await page.locator(".launcher-row").allInnerTexts();
  check("a new tab offers the chosen agent", /Codex/.test(rows[1]) && /Codex/.test(rows[2]) && !rows.some((row) => /^C\s+Claude/.test(row)), rows.slice(0, 5).join(" / "));
  await page.screenshot({ path: join(shotRoot, "first-agent-new-tab.png") });
  await page.keyboard.press("c");
  const pane = page.locator(".pane.focused .pane-agent");
  await until("Codex opens", async () => /매번 묻기/.test(await pane.innerText()));
  await pane.locator("textarea").first().fill("hello without Claude");
  await page.keyboard.press("Enter");
  await until("it answers", async () => /Echo .*hello without Claude/.test(await pane.innerText()));
  check("it works without Claude", true);
  await page.screenshot({ path: join(shotRoot, "first-agent-answer.png") });
  await page.click(".sidebar-dashboard");
  await page.waitForSelector("#dash-view:not(.hidden)");
  await sleep(1500);
  const board = (await page.locator("#dash-view").innerText()).replaceAll("hello without Claude", "");
  check("the dashboard shows Codex usage and no Claude usage", /Codex 사용량/.test(board) && /세션 \(5시간\)/.test(board) && /12%/.test(board) && /40%/.test(board) && !/Claude/.test(board), board);
  await page.screenshot({ path: join(shotRoot, "first-agent-dashboard.png") });
  await page.click("#dash-view .dash-header > .icon-button");
  await env.requestOnce("plugin.link", { path: join(root, "scripts/fixtures/agents/plugin") });
  await until("the plugin's agent is known", async () => (await env.requestOnce("agent.ui.providers", {})).providers.some(({ agent }) => agent === "own-agent"));
  await sleep(600);
  await pane.locator("textarea").first().focus();
  await page.keyboard.press("Control+b");
  await page.keyboard.press("s");
  await page.waitForSelector(".st-panel");
  const choices = () => page.locator('.st-body select[aria-label="기본 에이전트"]');
  await page.locator('.st-nav-item[data-page="handler"]').click();
  await choices().waitFor();
  check("settings offer the plugin's agent as the default", (await choices().locator("option").allInnerTexts()).includes("Own Agent"));
  await page.locator('.st-nav-item[data-page="team"]').click();
  await choices().waitFor();
  check("a workspace can use the plugin's agent", (await choices().locator("option").allInnerTexts()).includes("Own Agent"));
  await choices().selectOption("own-agent");
  const mode = page.locator('.st-body select[aria-label="워크스페이스 권한 모드"]');
  await until("the choices follow the agent", async () => /Own Agent 설정대로/.test((await mode.locator("option").allInnerTexts()).join()));
  await page.screenshot({ path: join(shotRoot, "first-agent-workspace.png") });
  await choices().selectOption("");
  await sleep(400);
  await until("the settings close", async () => {
    await page.keyboard.press("Escape");
    await sleep(200);
    return (await page.locator(".st-panel").count()) === 0;
  });
  await page.click(".sidebar-search");
  await page.waitForSelector(".search-panel");
  await page.keyboard.type("Own Agent");
  await until("search finds a new tab with the plugin's agent", async () => /새 탭: Own Agent/.test((await page.locator(".search-panel .search-row").allInnerTexts()).join("\n")));
  check("search offers the plugin's agent", true);
} catch (error) {
  check("ran to the end", false, error.message);
  await page.screenshot({ path: join(shotRoot, "first-agent-failed.png") }).catch(() => undefined);
} finally {
  await env.stop();
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
