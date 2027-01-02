import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startMockAnthropic } from "./mock-anthropic.mjs";
import { root, shotRoot, testEnv } from "./test-env.mjs";

const env = await testEnv("e2e-search-preview");
const cwd = realpathSync(env.work("work"));
execFileSync("git", ["init", "-q", cwd]);
const bin = env.work("agents");
const big = realpathSync(mkdtempSync(join(tmpdir(), "handler-big-")));
const AT = "2026-12-01T00:00:00.000Z";
const CODEX = "019c625b-b900-7000-8000-000000000001";
const GEMINI = "4f6c2f0e-0000-4000-8000-000000000001";
const put = (path, entries) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
};
put(join(env.home, ".codex/sessions/2026/12/01", `rollout-2026-12-01T00-00-00-${CODEX}.jsonl`), [
  { timestamp: AT, type: "session_meta", payload: { id: CODEX, timestamp: AT, cwd, originator: "codex_cli", cli_version: "1", source: "cli" } },
  { timestamp: AT, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "빨간 우산을 어디에 뒀는지 찾아 줘" }] } },
  { timestamp: AT, type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "**빨간 우산**은 현관 옆에 있습니다." }] } },
  ...Array.from({ length: 600 }, (_, index) => ({ timestamp: new Date(Date.parse(AT) + 1000 * (index + 1)).toISOString(), type: "response_item", payload: { type: "message", role: index % 2 ? "assistant" : "user", content: [{ type: index % 2 ? "output_text" : "input_text", text: `이어진 말 ${index}` }] } })),
]);
put(join(env.home, ".gemini/tmp/work/chats/session-2026-12-02T00-00-4f6c2f0e.jsonl"), [
  { sessionId: GEMINI, projectHash: "h", startTime: AT, lastUpdated: AT, kind: "main" },
  { id: "1", timestamp: "2026-12-02T00:00:00.000Z", type: "user", content: [{ text: "노란 장화를 정리해 줘" }] },
]);
writeFileSync(join(env.home, ".gemini/tmp/work/.project_root"), cwd);
mkdirSync(join(env.home, ".fake-agents"), { recursive: true });
writeFileSync(join(env.home, ".fake-agents", "acp.json"), JSON.stringify({ [GEMINI]: { cwd, updatedAt: AT, updates: [{ sessionUpdate: "user_message_chunk", content: { type: "text", text: "노란 장화를 정리해 줘" } }, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "장화를 신발장에 넣었습니다." } }] } }));
const deep = Array.from({ length: 12 }, (_, index) => `깊이${index}`).join("/");
mkdirSync(join(big, deep), { recursive: true });
mkdirSync(join(big, "wide"));
for (let index = 0; index < 50_100; index += 1) writeFileSync(join(big, "wide", `f${index}`), "");
writeFileSync(join(big, "많은글.txt"), "되풀이말\n".repeat(300));
writeFileSync(join(big, deep, "숨은글.txt"), "첫 줄\n깊은 폴더에만 있는 파란수첩\n");
writeFileSync(join(bin, "gemini"), `#!/bin/sh\nexec '${process.execPath}' '${join(root, "packages/daemon/dist/agent/providers/fake/acp.js")}' "$@"\n`, { mode: 0o755 });
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [cwd]: { hasTrustDialogAccepted: true } } }));
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin` });
const { findClaudeExecutable } = await import(join(root, "packages/daemon/dist/agent/runtime/executable.js"));
const claude = findClaudeExecutable({ PATH: `${env.realHome}/.local/bin` });
if (claude) process.env.HANDLER_CLAUDE_EXECUTABLE = claude;

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"}: ${name}${detail === "" ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
};
const req = env.requestOnce;
const until = async (test, ms = 20_000) => {
  let last;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if ((last = await test())) return last;
  return last;
};

const app = await env.launch();
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => check("window errors", false, error.message));
  const cdp = await page.context().newCDPSession(page);
  const size = async (width, height) => {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await until(() => page.evaluate((wanted) => innerWidth === wanted, width));
    await sleep(300);
  };
  const shot = (name) => page.screenshot({ path: join(shotRoot, `search-preview-${name}.png`) });
  const preview = page.locator(".search-preview");
  const field = page.locator(".search-input input");
  const open = async () => {
    await page.locator(".sidebar-search").click();
    await page.waitForSelector(".search-panel");
  };
  const close = async () => {
    for (let count = 0; count < 4 && (await page.locator(".search-panel, .peek-frame").count()) > 0; count += 1) {
      await page.keyboard.press("Escape");
      await sleep(150);
    }
  };
  const find = async (words) => {
    await page.keyboard.press("Control+u");
    await page.keyboard.type(words);
  };
  const choose = async (text) => {
    for (let count = 0; count < 20; count += 1) {
      if ((await page.locator(".search-row.selected").innerText().catch(() => "")).includes(text)) return true;
      await page.keyboard.press("ArrowDown");
      await sleep(30);
    }
    return false;
  };

  await size(1280, 800);
  await page.waitForSelector(".xterm-screen", { timeout: 30_000 });
  const made = await req("workspace.create", { cwd, label: "미리보기 시험", focus: true });
  const shell = made.root_pane.pane_id;
  await req("tab.rename", { tab_id: made.tab.tab_id, label: "서버 기록" });
  const { pane: talk } = await req("agent.ui.open", { placement: "tab", workspace_id: made.workspace.workspace_id, cwd, label: "우산 대화", prompt: "우산 이야기를 들려 줘", focus: false });
  await req("tab.rename", { tab_id: talk.tab_id, label: "대화 칸" });
  await req("pane.send_text", { pane_id: shell, text: "printf '터미널-%s\\n' 지금화면" });
  await req("pane.send_keys", { pane_id: shell, keys: ["enter"] });
  const answered = await until(async () => {
    const { read } = await req("pane.read", { pane_id: talk.pane_id, source: "recent", lines: 50, format: "text" });
    return read.text.includes("⏺") && read.text;
  });
  check("the Claude pane answered", !!answered, String(answered).slice(0, 120));
  const spoken = String(answered).split("\n").find((line) => line.startsWith("⏺"))?.slice(2, 20);

  writeFileSync(join(cwd, "메모.txt"), "메모\n");
  await page.click(".tab-new");
  await page.locator('.launcher-row[data-choice="folder"]').click();
  const folder = await until(async () => {
    const now = (await req("session.snapshot")).snapshot;
    return now.panes.find((pane) => pane.kind === "plugin" && pane.tab_id === now.focused_tab_id);
  });
  await req("tab.rename", { tab_id: folder.tab_id, label: "폴더 탭" });
  await page.locator(".hx-row", { hasText: "메모.txt" }).first().waitFor();
  await req("tab.focus", { tab_id: made.tab.tab_id });
  await sleep(500);
  await open();
  await find("폴더 탭");
  await choose("폴더 탭");
  await until(async () => (await preview.innerText()).includes("메모.txt"));
  check("S1 a folder tab is shown as it is", (await preview.innerText()).includes("메모.txt"));
  await shot("plugin-1280");
  await page.keyboard.press("Enter");
  check("the folder tab is whole again when it is opened", !!(await until(() => page.locator("#panes .hx-row", { hasText: "메모.txt" }).filter({ visible: true }).count(), 5000)));
  await shot("plugin-opened");
  await req("tab.focus", { tab_id: made.tab.tab_id });
  await sleep(300);
  await open();
  await find("대화 칸");
  await choose("대화 칸");
  await until(async () => (await preview.innerText()).includes("우산 이야기를 들려 줘"));
  const said = await preview.innerText();
  check("S1 a Claude pane shows its last conversation", said.includes("우산 이야기를 들려 줘") && said.includes(spoken) && !said.includes("───"), said.slice(0, 200));
  await shot("claude-1280");
  await req("agent.ui.send", { pane_id: talk.pane_id, text: "Bash 도구로 touch g1.txt 를 실행해" });
  await until(async () => (await req("agent.ui.history", { pane_id: talk.pane_id })).requests.length > 0);
  await until(async () => (await preview.innerText()).includes("승인 대기"), 6000);
  const asked = await preview.innerText();
  check("S1 a conversation waiting for approval says what it waits for, in the app's words", asked.includes("승인 대기 · Bash touch g1.txt") && !/Do you want|Esc to|Working…/.test(asked), asked.slice(-200));
  await shot("waiting-1280");
  const [pending] = (await req("agent.ui.history", { pane_id: talk.pane_id })).requests;
  await req("agent.ui.interrupt", { pane_id: talk.pane_id });
  await until(async () => (await req("agent.ui.history", { pane_id: talk.pane_id })).requests.every(({ id }) => id !== pending.id));
  await find("서버 기록");
  await choose("서버 기록");
  await until(async () => (await preview.innerText()).includes("터미널-지금화면"));
  check("S1 a terminal pane shows its screen", (await preview.innerText()).includes("터미널-지금화면"));
  await req("pane.send_text", { pane_id: shell, text: "echo 나중에-나온-$((40+2))" });
  await req("pane.send_keys", { pane_id: shell, keys: ["enter"] });
  check("S1 what the terminal prints later appears", !!(await until(async () => (await preview.innerText()).includes("나중에-나온-42"), 6000)));
  await shot("terminal-1280");

  for (let count = 0; count < 12; count += 1) await req("tab.create", { workspace_id: made.workspace.workspace_id, cwd, label: `빠른 이동 ${count}`, focus: false });
  const geometry = () =>
    page.evaluate(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      const [panel, list, view] = [box(".search-panel"), box(".search-results"), box(".search-preview")];
      const wide = [...document.querySelectorAll(".search-results, .search-preview")].filter((each) => each.scrollWidth > each.clientWidth + 1).map((each) => each.className);
      return { panel: [panel.left, panel.right, panel.top, panel.bottom].map(Math.round), list: [list.left, list.right, list.top, list.bottom].map(Math.round), view: [view.left, view.right, view.top, view.bottom].map(Math.round), wide, window: [innerWidth, innerHeight] };
    });
  for (const [width, height] of [[1280, 800], [1920, 1080], [900, 700]]) {
    await size(width, height);
    await page.keyboard.press("Control+u");
    await page.keyboard.press("Tab");
    await choose("대화 칸");
    await until(async () => (await preview.innerText()).includes("우산 이야기를 들려 줘"));
    await shot(`size-${width}`);
    const now = await geometry();
    const apart = now.list[1] <= now.view[0] || now.list[3] <= now.view[2];
    const inside = now.panel[0] >= 0 && now.panel[1] <= width && now.panel[3] <= height && now.view[1] <= now.panel[1] && now.view[3] <= now.panel[3] && now.list[3] <= now.panel[3];
    check(`S3 at ${width} the list and the preview are side by side and whole`, apart && inside && now.wide.length === 0 && now.view[3] - now.view[2] > 100, now);
    await page.keyboard.press("Shift+Tab");
  }
  await size(1280, 800);

  await find("빠른 이동");
  await until(async () => (await page.locator(".search-row").count()) >= 5);
  const rows = await page.locator(".search-row").count();
  const took = await page.evaluate(async () => {
    const input = document.querySelector(".search-input input");
    const times = [];
    for (let count = 0; count < 30; count += 1) {
      const from = performance.now();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true }));
      times.push(performance.now() - from);
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    return Math.max(...times);
  });
  check("moving fast through the list isn't held up by the preview", took < 50, `${took.toFixed(1)}ms, ${rows} rows`);

  await choose("빠른 이동");
  await until(async () => (await preview.innerText()).includes("빠른 이동"));
  await find("없는말없는말");
  await until(async () => (await page.locator(".search-results").innerText()).includes("검색 결과가 없습니다"));
  await sleep(300);
  check("nothing is previewed when nothing is found", (await preview.innerText()).trim() === "", await preview.innerText());
  await shot("nothing-found");
  await page.keyboard.press("Control+u");

  await page.keyboard.press("Control+o");
  check("S2 ctrl+o hides the preview", await preview.isHidden());
  await close();
  await open();
  check("S2 it stays hidden when the search is opened again", await preview.isHidden());
  await shot("off-1280");
  const kept = await until(() => readFileSync(join(env.configDir, "app-prefs.json"), "utf8").includes('"handler.search.preview":"off"') || /"handler\.search\.preview":\s*"off"/.test(readFileSync(join(env.configDir, "app-prefs.json"), "utf8")), 3000).catch(() => false);
  check("S2 the choice is saved for the next start", kept === true);
  await page.keyboard.press("Control+o");
  check("S2 ctrl+o shows it again", await preview.isVisible());

  await find("빨간 우산");
  const codex = page.locator(".search-row", { hasText: "Codex" });
  await codex.waitFor();
  check("S5 a talk kept by Codex is found with its name", (await codex.innerText()).includes("빨간 우산"), await codex.innerText());
  await until(async () => (await preview.innerText()).includes("현관 옆"));
  await shot("codex-found");
  await codex.click();
  await page.waitForSelector(".chat-read-message");
  const read = await page.locator(".peek-frame").innerText();
  check("S5 a talk of an agent that isn't installed is read", read.includes("현관 옆에 있습니다") && read.includes("Codex"), read.slice(0, 200));
  const mark = await page.locator(".chat-read-message.now").evaluate((element) => {
    const [own, frame] = [element.getBoundingClientRect(), element.closest(".peek-body").getBoundingClientRect()];
    return { text: element.innerText, seen: own.top >= frame.top && own.bottom <= frame.bottom };
  });
  check("S5 reading starts at the found words", mark.seen && mark.text.includes("빨간 우산"), mark);
  await shot("codex-read");
  await close();
  await open();
  await find("노란 장화");
  const gemini = page.locator(".search-row", { hasText: "Gemini" });
  await gemini.waitFor();
  await gemini.click();
  const opened = await until(async () => (await req("session.snapshot")).snapshot.panes.find((pane) => pane.agent === "gemini"));
  check("S5 a talk of an installed agent is continued with that agent", !!opened && (await until(async () => (await req("pane.get", { pane_id: opened.pane_id })).pane.agent_session?.value === GEMINI)), opened?.agent_session ?? "");
  const resumed = await until(async () => {
    const words = await page.locator(".pane.focused .pane-agent").innerText().catch(() => "");
    return words.includes("장화를 신발장에 넣었습니다") && words;
  }, 8000);
  check("S5 the continued talk shows what was said before and hasn't ended", !!resumed && !resumed.includes("세션이 끝났습니다"), String(resumed).slice(0, 200));
  await shot("gemini-open");

  const far = await req("workspace.create", { cwd: big, label: "큰 폴더", focus: true });
  await until(async () => (await req("session.snapshot")).snapshot.focused_workspace_id === far.workspace.workspace_id);
  await sleep(1500);
  await open();
  await find("파란수첩");
  const found = page.locator(".search-row", { hasText: "숨은글.txt" });
  await found.waitFor({ timeout: 25_000 });
  check("S4 text only in a deep folder of a large folder is found", (await found.innerText()).includes("파란수첩"), await found.innerText());
  await choose("숨은글.txt");
  await until(async () => (await preview.innerText()).includes("첫 줄"));
  await shot("deep-file");
  await find("되풀이말");
  await until(async () => (await page.locator(".search-results").innerText()).includes("처음 200곳까지만"));
  check("S4 when only the first places were found the result says so", (await page.locator(".search-results").innerText()).includes("처음 200곳까지만 찾았습니다"));
  await until(async () => (await preview.innerText()).includes("되풀이말"));
  await shot("first-200");
  const direct = await req("ext.fs.search", { root: big, query: "없는말", timeout_ms: 1 });
  check("S4 a search that stopped early says so", direct.stopped === true, direct);
} catch (error) {
  check("the test ran to its end", false, String(error.stack ?? error).slice(0, 600));
} finally {
  rmSync(big, { recursive: true, force: true });
  await env.stop();
  mock.close?.();
}
console.log(failed === 0 ? "all passed" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
