import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startFakeMcp, startSilentServer } from "./fake-mcp.mjs";
import { shotRoot } from "./test-env.mjs";

const part = process.argv[2] ?? "window";
const shots = join(shotRoot, "mcp");
mkdirSync(shots, { recursive: true });
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"}: ${name}${ok || !detail ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
};
const until = async (test, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
    const value = await test();
    if (value) return value;
  }
  return null;
};
const notes = await startFakeMcp({ name: "notes" });
const spares = await startFakeMcp({ name: "spare" });
const silent = await startSilentServer();

function seed(home, work, more = {}) {
  const local = (name) => ({ command: process.execPath, args: [join(import.meta.dirname, "fake-mcp.mjs"), name] });
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ deniedMcpServers: [{ serverName: "shut" }], permissions: { allow: ["mcp__notes"] } }));
  let saved = {};
  try {
    saved = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8"));
  } catch {
    saved = {};
  }
  writeFileSync(
    join(home, ".claude.json"),
    JSON.stringify({
      ...saved,
      hasCompletedOnboarding: true,
      projects: { [work]: { hasTrustDialogAccepted: true } },
      mcpServers: { files: local("files"), notes: { type: "http", url: notes.url }, spare: { type: "http", url: spares.url }, broken: { command: "/nowhere/mcp-server", args: [] }, shut: local("shut"), odd: { type: "http" }, ...more },
    }),
  );
}

async function linkIn(url, id) {
  const page = await (await fetch(url)).text();
  return new RegExp(`id="${id}" href="([^"]+)"`).exec(page)[1].replaceAll("&amp;", "&");
}

function filesWith(dir, words) {
  const found = [];
  const look = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) look(path);
      else if (entry.isFile() && entry.name !== ".credentials.json" && statSync(path).size < 50_000_000) {
        const text = readFileSync(path, "latin1");
        if (words.some((word) => text.includes(word))) found.push(path);
      }
    }
  };
  look(dir);
  return found;
}

async function inWindow() {
  const { testEnv } = await import("./test-env.mjs");
  const { startMockAnthropic } = await import("./mock-anthropic.mjs");
  const env = await testEnv("dev-mcp-window");
  const mock = await startMockAnthropic();
  Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
  const work = env.work("work");
  seed(env.home, work, { silent: { type: "http", url: silent.url } });
  const app = await env.launch();
  await app.evaluate(({ app: electronApp, BrowserWindow, shell }) => {
    electronApp.setActivationPolicy("accessory");
    globalThis.opened = [];
    shell.openExternal = async (url) => void globalThis.opened.push(url);
    for (const window of BrowserWindow.getAllWindows()) window.blur();
  });
  const opened = () => app.evaluate(() => globalThis.opened);
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.waitForSelector(".sidebar-dashboard", { timeout: 20_000 });
    const open = async () => (await env.requestOnce("agent.ui.open", { placement: "workspace", cwd: work, model: "haiku", focus: true, permission_mode: "default" })).pane.pane_id;
    const other = await open();
    const pane = await open();
    const status = async (id, name) => (await env.requestOnce("mcp.list", { pane_id: id })).servers.find((server) => server.name === name)?.status;
    check("two panes are ready and notes waits for a sign-in", !!(await until(async () => (await status(pane, "notes").catch(() => null)) === "needs-auth" && (await status(other, "notes").catch(() => null)) === "needs-auth", 40_000)));

    const input = page.locator(".ag-composer textarea:visible").first();
    await input.click();
    await input.pressSequentially("/mcp", { delay: 30 });
    const offered = page.locator(".ag-composer, .ag-popup, .ag-suggestions").getByText("MCP 서버 관리하기").first();
    check("it is in the / suggestions", !!(await until(() => offered.isVisible(), 5_000)));
    await page.screenshot({ path: join(shots, "1-suggestion.png") });
    await input.press("Enter");
    const dialog = page.locator(".ag-mcp:visible");
    await dialog.waitFor();
    const row = (name) => dialog.locator(".st-item", { has: page.locator(".mcp-name", { hasText: new RegExp(`^${name}$`) }) });
    const says = (name, text, ms = 15_000) => until(async () => (await row(name).innerText().catch(() => "")).includes(text), ms);
    check("server list and status", !!(await says("files", "연결됨")) && !!(await says("notes", "로그인 필요")) && !!(await says("shut", "막힘")));
    check("reason for a failed connection", !!(await says("broken", "연결 실패")) && (await row("broken").innerText()).includes("ENOENT"), await row("broken").innerText());
    check("reason for a wrong setting", (await row("odd").innerText()).includes("url"), await row("odd").innerText());
    check("a blocked server can't be turned on", await row("shut").locator(".st-switch").isDisabled());
    await row("files").locator(".st-row-main").click();
    check("tool list and full names", !!(await says("files", "mcp__files__say_hello")) && (await row("files").innerText()).includes("지우거나 바꿈"));
    await page.screenshot({ path: join(shots, "2-list-and-tools.png") });

    await row("notes").getByRole("button", { name: "로그인", exact: true }).click();
    const first = await until(async () => (await opened())[0]);
    check("signing in opens a browser", !!first && first.startsWith(notes.url.replace("/mcp", "/authorize")));
    check("screen while waiting", !!(await says("notes", "로그인 기다리는 중")));
    check("the address isn't on the screen", !(await page.locator("body").innerText()).includes("code_challenge"));
    await page.screenshot({ path: join(shots, "3-waiting-for-sign-in.png") });
    await fetch(await linkIn(first, "refuse"));
    check("a refusal shows the reason and can be tried again", !!(await says("notes", "로그인을 마치지 못했습니다")) && (await row("notes").getByRole("button", { name: "로그인", exact: true }).isVisible()));
    await page.screenshot({ path: join(shots, "4-refused.png") });

    await row("notes").getByRole("button", { name: "로그인", exact: true }).click();
    const second = await until(async () => (await opened())[1]);
    const { chromium } = await import("playwright");
    const caches = join(env.realHome, "Library", "Caches", "ms-playwright");
    const shell = readdirSync(caches).filter((each) => each.startsWith("chromium_headless_shell-")).sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1])).flatMap((each) => readdirSync(join(caches, each)).filter((inner) => inner.startsWith("chrome-")).map((inner) => join(caches, each, inner, "chrome-headless-shell")))[0];
    const browser = await chromium.launch({ executablePath: shell });
    const login = await browser.newPage();
    await login.goto(second);
    await login.click("#allow");
    await login.waitForURL(/localhost/);
    await browser.close();
    check("finishing in the browser changes it to connected", !!(await says("notes", "연결됨", 20_000)));
    check("another pane with the same server connects too", !!(await until(async () => (await status(other, "notes")) === "connected")));
    if (!(await row("notes").innerText()).includes("mcp__notes__say_hello")) await row("notes").locator(".st-row-main").click();
    check("tools of the signed-in server", !!(await says("notes", "mcp__notes__say_hello")));
    await page.screenshot({ path: join(shots, "5-signed-in.png") });

    const press = (name, label) => row(name).getByRole("button", { name: label, exact: true }).click();
    await press("notes", "다시 연결");
    check("reconnect", !!(await until(() => page.getByText("notes에 다시 연결했습니다.").first().isVisible())) && !!(await says("notes", "연결됨")));
    await page.screenshot({ path: join(shots, "6-1-reconnect.png") });
    await row("broken").locator(".st-row-main").click();
    await press("broken", "다시 연결");
    check("a failure is announced and the reason shows in one place", !!(await until(async () => (await dialog.locator(".ag-mcp-message").innerText()) === "broken에 연결하지 못했습니다.")) && (await dialog.innerText()).split("ENOENT").length === 2, await dialog.innerText());
    await page.screenshot({ path: join(shots, "6-2-connection-failed.png") });
    await row("notes").locator(".st-switch").click();
    check("turn off", !!(await says("notes", "꺼짐")));
    await page.screenshot({ path: join(shots, "6-3-off.png") });
    await row("notes").locator(".st-switch").click();
    check("turn on", !!(await says("notes", "연결됨")));
    await page.screenshot({ path: join(shots, "6-4-on.png") });

    await row("silent").locator(".st-row-main").click();
    const silentBefore = Date.now();
    await press("silent", "다시 연결");
    await until(() => row("silent").getByRole("button", { name: "다시 연결" }).isDisabled());
    await page.evaluate((cwd) => window.handler.request("tab.create", { cwd, focus: false }), work);
    const took = Date.now() - silentBefore;
    check("a new tab opens right away while connecting to a server that doesn't answer", took < 5_000 && (await row("silent").getByRole("button", { name: "다시 연결" }).isDisabled()), `${took}ms`);
    console.log(`${took}ms to the new tab`);
    check("buttons of other servers work meanwhile", (await row("silent").getByRole("button", { name: "다시 연결" }).isDisabled()) && !(await row("notes").locator(".st-switch").isDisabled()));
    await page.screenshot({ path: join(shots, "6-5-silent-server.png") });

    await page.keyboard.press("Escape");
    check("Esc closes it", !!(await until(async () => !(await dialog.isVisible()))));
    await input.fill("mcp__notes__say_hello 도구로 인사해");
    await input.press("Enter");
    check("Claude uses the tool", !!(await until(() => notes.seen.calls.includes("tools/call"), 60_000)));
    await until(async () => /끝났습니다/.test(await page.locator(".agent-pane:visible, .ag-root:visible, body").first().innerText()));
    await page.screenshot({ path: join(shots, "7-tool-use.png") });

    await input.fill("/mcp disable files");
    await input.press("Enter");
    check("/mcp disable <server>", !!(await until(async () => (await status(pane, "files")) === "disabled")));
    await input.fill("/mcp enable all");
    await input.press("Enter");
    check("/mcp enable all", !!(await until(async () => (await status(pane, "files")) === "connected")));
    await input.fill("/mcp stop");
    await input.press("Enter");
    check("a missing argument is reported", !!(await until(() => page.getByText("reconnect, enable, disable만 됩니다").first().isVisible())));

    await input.fill("/mcp");
    await input.press("Enter");
    await dialog.waitFor();
    if (!(await row("notes").getByRole("button", { name: "로그인 지우기" }).isVisible())) await row("notes").locator(".st-row-main").click();
    await press("notes", "로그인 지우기");
    check("clearing the sign-in", !!(await says("notes", "로그인 필요", 20_000)) && notes.seen.revoked.length > 0);
    check("the sign-in is cleared in the other pane too", !!(await until(async () => (await status(other, "notes")) === "needs-auth")));
    await page.screenshot({ path: join(shots, "8-sign-in-cleared.png") });
    await page.keyboard.press("Escape");
    await env.requestOnce("pane.focus", { pane_id: other });
    const otherInput = page.locator(".ag-composer textarea:visible").first();
    await until(async () => (await env.requestOnce("session.snapshot")).snapshot.focused_pane_id === other);
    await otherInput.fill("/mcp");
    await otherInput.press("Enter");
    check("the other pane's window shows that a sign-in is needed", !!(await says("notes", "로그인 필요")) && !!(await says("files", "연결됨")));
    await page.screenshot({ path: join(shots, "8-2-other-pane.png") });
    await page.keyboard.press("Escape");

    await page.getByText("설정", { exact: true }).first().click();
    await page.locator('.settings-tab[data-page="mcp"]').click();
    const settings = page.locator(".settings-panel:visible");
    const setting = settings.locator(".st-item", { has: page.locator(".mcp-name", { hasText: /^spare$/ }) });
    await setting.waitFor({ timeout: 15_000 });
    await setting.getByRole("button", { name: "로그인", exact: true }).click();
    const third = await until(async () => (await opened())[2]);
    check("signing in opens from the settings too", !!third);
    await setting.locator("input").fill(await linkIn(third, "allow"));
    await page.screenshot({ path: join(shots, "9-paste-in-settings.png") });
    await setting.getByRole("button", { name: "확인", exact: true }).click();
    check("pasting the address in the settings signs in", !!(await until(async () => (await setting.innerText()).includes("연결됨"), 20_000)), await setting.innerText());
    await page.screenshot({ path: join(shots, "10-settings.png") });
    check("no window errors", errors.length === 0, errors);
    const asked = (await opened()).flatMap((url) => ["state", "code_challenge"].map((key) => new URL(url).searchParams.get(key)));
    const secrets = [...notes.seen.tokens, ...spares.seen.tokens, ...notes.seen.revoked, ...notes.seen.codes, ...spares.seen.codes, ...asked];
    const leaks = [env.configDir, env.home].flatMap((dir) => filesWith(dir, secrets));
    check("addresses and tokens don't stay in the logs", leaks.length === 0, leaks);
  } finally {
    mock.close();
    await env.stop();
  }
}

async function inTerminal() {
  const { tuiEnv } = await import("./tui-env.mjs");
  process.env.TUI_SHOTS = shots;
  const t = await tuiEnv("mcp");
  const cwd = t.work("project");
  seed(t.home, cwd);
  try {
    const { workspace } = await t.call("workspace.create", { cwd, label: "시험 팀", focus: true });
    const { pane } = await t.call("agent.ui.open", { placement: "tab", workspace_id: workspace.workspace_id, cwd, model: "haiku", focus: true });
    const status = async (name) => (await t.call("mcp.list", { pane_id: pane.pane_id }).catch(() => ({ servers: [] }))).servers.find((server) => server.name === name)?.status;
    check("the pane is ready", !!(await until(async () => (await status("notes")) === "needs-auth", 40_000)));
    const tui = t.open(40, 20);
    await tui.wait(/Claude Code|할 일을 입력/);
    if (!/할 일을 입력/.test(await tui.text())) await tui.tapText("Claude Code", 500);
    await tui.wait(/할 일을 입력/);
    await tui.type("/mcp");
    await tui.wait(/MCP 서버 관리/);
    check("it is in the / suggestions", true);
    await tui.key("\r", 800);
    const list = await tui.wait(/notes[\s\S]*로그인 필요/);
    check("the list and status show at 40×20", /files/.test(list) && /연결됨 · 도구 2개/.test(list) && /연결 실패/.test(list) && /막힘/.test(list), list);
    await t.shot(tui, "S4-1-list.png", "40×20: /mcp list");
    await tui.tapText("notes", 400);
    await tui.wait(/› 로그인/);
    await t.shot(tui, "S4-2-server.png", "40×20: a server that needs a sign-in");
    await tui.key("\r", 800);
    const screen = await tui.wait(/주소 붙여 넣고/);
    const address = /https?:\/\/\S+/.exec(screen.split("\n").map((line) => line.replace(/^\s*│ ?/, "").replace(/ *│\s*$/, "").trim()).join(""))?.[0] ?? "";
    check("the whole sign-in address shows", address.includes("/authorize?") && screen.includes("브라우저에서 이 주소를"), screen);
    await t.shot(tui, "S4-3-sign-in-address.png", "40×20: the sign-in address and the box to paste into");
    await tui.key("\x03", 300);
    await tui.type("/mcp");
    await tui.key("\r", 800);
    await tui.wait(/로그인 기다리는 중/);
    await tui.tapText("notes", 500);
    check("the address shows after closing and reopening", /authorize\?/.test(await tui.text()), await tui.text());
    await tui.key("\x19", 300);
    const copied = Buffer.from([...tui.raw.matchAll(/\x1b\]52;c;([A-Za-z0-9+/=]+)/g)].at(-1)?.[1] ?? "", "base64").toString();
    check("Ctrl+Y copies the address", copied.startsWith(notes.url.replace("/mcp", "/authorize?")), copied);
    await tui.type(`\x1b[200~${await linkIn(copied, "allow")}\x1b[201~`);
    await sleep(400);
    await t.shot(tui, "S4-4-pasted.png", "40×20: the returned address pasted");
    await tui.key("\r", 500);
    const done = await tui.wait(/연결됨[\s\S]*say_hello/, 20_000);
    check("pasting connects it", (await status("notes")) === "connected" && /로그인 지우기/.test(done), done);
    await t.shot(tui, "S4-5-connected.png", "40×20: the signed-in server");
    await tui.key("\x1b", 300);
    check("Esc goes back to the list", /broken/.test(await tui.text()), await tui.text());
    await tui.key("\x1b", 300);
    await tui.type("/mcp disable files");
    await tui.key("\r", 500);
    check("/mcp disable <server>", !!(await until(async () => (await status("files")) === "disabled")));
  } finally {
    await t.done();
  }
}

try {
  await (part === "tui" ? inTerminal() : inWindow());
} catch (error) {
  failed += 1;
  console.error(error);
}
notes.close();
spares.close();
silent.close();
console.log(failed === 0 ? "all the same" : `${failed} FAIL`);
process.exit(failed === 0 ? 0 : 1);
