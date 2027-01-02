import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { root, shotRoot, testEnv } from "./test-env.mjs";

process.env.HANDLER_OPEN_APPROVALS = "1";
const env = await testEnv("e2e-agent-kinds");
const cwd = realpathSync(env.work("work"));
const bin = env.work("agents");
const fakes = join(root, "packages/daemon/dist/agent/providers/fake");
const note = join(cwd, "note.txt");
for (const [name, fake] of [["codex", "codex"], ["gemini", "acp"], ["mastracode", "acp"], ["pi", "pi"]]) {
  writeFileSync(join(bin, name), `#!/bin/sh\nexec env ${name === "mastracode" ? "FAKE_ACP=no-load" : ""} '${process.execPath}' '${join(fakes, `${fake}.js`)}' "$@"\n`, { mode: 0o755 });
}
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [cwd]: { hasTrustDialogAccepted: true } } }));
writeFileSync(join(env.configDir, "config.toml"), "onboarding = false\n");
const { startMockAnthropic } = await import("./mock-anthropic.mjs");
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin` });
const { findClaudeExecutable } = await import(join(root, "packages/daemon/dist/agent/runtime/executable.js"));
const editor = join(bin, "editor");
const edited = join(env.home, "edited-file");
writeFileSync(editor, `#!/bin/sh\nprintf ' and more' >> "$1"\n{ echo "$1"; ls -ld "$(dirname "$1")"; } > '${edited}'\n`, { mode: 0o755 });
process.env.VISUAL = editor;
const claude = findClaudeExecutable({ PATH: `${env.realHome}/.local/bin` });
if (claude) process.env.HANDLER_CLAUDE_EXECUTABLE = claude;
mkdirSync(shotRoot, { recursive: true });

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name}${detail && !ok ? `: ${detail}` : ""}`);
};
const until = async (label, test, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    const value = await test();
    if (value) return value;
  }
  throw new Error(`timed out: ${label}`);
};

const app = await env.launch();
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(10_000);
  page.on("console", (message) => message.type() === "error" && console.log(`  ${message.text().slice(0, 300)}`));
  page.on("pageerror", (error) => check("window errors", false, error.message));
  await app.evaluate(({ BrowserWindow, shell }) => {
    globalThis.opened = [];
    shell.openExternal = async (url) => void globalThis.opened.push(url);
    BrowserWindow.getAllWindows()[0].setContentSize(1280, 820);
  });
  await page.waitForSelector("#panes", { timeout: 20000 });
  await env.requestOnce("workspace.create", { cwd, label: "agents", focus: true });
  await page.waitForSelector(".pane.focused .xterm-screen");
  await page.waitForTimeout(800);
  const pane = page.locator(".pane.focused .pane-agent");
  const text = () => pane.innerText();
  const shot = (name) => page.screenshot({ path: join(shotRoot, `agent-kinds-${name}.png`) });
  const tab = async () => {
    await page.keyboard.press("Control+b");
    await page.keyboard.press("c");
    await page.waitForSelector(".launcher");
  };
  const pick = async (name) => {
    await tab();
    await page.keyboard.press("a");
    await page.waitForSelector(".agents-dialog .task-folder");
    await page.keyboard.type(name);
  };
  const send = async (words) => {
    await pane.locator("textarea").first().fill(words);
    await page.keyboard.press("Enter");
  };
  const card = async () => {
    await pane.locator(".ag-dialog").waitFor();
    await sleep(900);
  };
  const idle = () => until("answer ended", async () => (await env.requestOnce("pane.list", {})).panes.find((item) => item.focused)?.agent_status !== "working" && !(await pane.locator(".ag-spinner, .ag-dialog").count()));

  await tab();
  await shot("launcher");
  await page.keyboard.press("a");
  await page.waitForSelector(".agents-dialog .task-folder");
  const listed = await page.locator(".agents-dialog .task-folder").allInnerTexts();
  check("23 kinds are listed, installed ones first", listed.length === 23 && /Codex|Gemini|MastraCode/.test(listed[0]), listed.slice(0, 4).join(" / "));
  await shot("agents");
  await page.keyboard.type("codex");
  await page.keyboard.press("Enter");
  await pane.waitFor();
  await until("on", async () => (await pane.locator(".ag-mode").count()) > 0);
  await send("slow hello codex");
  await until("working", async () => (await pane.locator(".ag-spinner").count()) > 0);
  await shot("codex-working");
  await idle();
  check("Codex answers in the conversation view", /Turn 1: slow hello codex/.test(await text()), await text());
  await shot("codex-answer");
  const footer = await pane.locator(".ag-footer-row").innerText();
  check("the buttons for what Codex can do are there, and the account button isn't", /원격/.test(footer) && !/계정/.test(footer) && /매번 묻기/.test(footer), footer);
  check("edit and resend, duplicate from here, and copy are there", (await pane.locator(".ag-edit-open").count()) > 0 && (await pane.locator(".ag-fork-point").count()) > 0 && (await pane.locator(".ag-copy-text").count()) > 0);

  writeFileSync(note, "first\nsecond\n");
  await send("edit it");
  await card();
  const asked = await pane.locator(".ag-dialog").innerText();
  check("the approval card shows the lines to change and the choices", /changed/.test(asked) && /허용/.test(asked) && /거절하고 계속하기/.test(asked) && /거절하고 멈추기/.test(asked), asked);
  await shot("codex-approval");
  await page.keyboard.press("Escape");
  await idle();
  check("refusing leaves the file unchanged", readFileSync(note, "utf8") === "first\nsecond\n");
  await send("edit it");
  await card();
  await page.keyboard.press("Enter");
  await idle();
  check("allowing changes the file and lists it", readFileSync(note, "utf8") === "first\nchanged\n" && /수정한 파일 1개/.test(await text()), await text());
  await shot("codex-changed");
  await send("run it");
  await card();
  await shot("codex-command");
  await page.keyboard.press("2");
  await idle();
  check("allowing a command shows its result", /echo ran/.test(await text()));

  await pane.locator(".ag-mode").click();
  await pane.locator(".ag-dialog, .ag-list").first().waitFor();
  check("a run mode is chosen from a list with descriptions", /모두 허용/.test(await text()));
  await shot("codex-modes");
  await page.keyboard.press("Escape");
  await pane.locator(".ag-model").click();
  await until("model list", async () => /Fake Small/.test(await text()));
  await shot("codex-models");
  await page.keyboard.press("Escape");

  const { panes } = await env.requestOnce("pane.list", {});
  await env.requestOnce("tab.close", { tab_id: panes.find((item) => item.focused).tab_id });
  await env.requestOnce("tab.reopen", {});
  await until("reopened conversation", async () => /slow hello codex/.test(await text().catch(() => "")));
  await idle();
  await send("are you there");
  await until("answered after reopening", async () => /: are you there/.test(await text()));
  await idle();
  check("closing and reopening shows the earlier conversation and continues it", (await text()).match(/slow hello codex/g).length >= 2);
  await shot("codex-reopened");
  const codex = (await env.requestOnce("pane.list", {})).panes.find((item) => item.focused).pane_id;
  const mode = (name) => env.requestOnce("agent.ui.set_permission_mode", { pane_id: codex, mode: name });
  await mode("full");
  await send("slow work");
  await until("working", async () => (await pane.locator(".ag-spinner").count()) > 0);
  await sleep(300);
  await mode("ask");
  const still = await until("mark of the earlier mode", async () => (await pane.locator(".ag-turn-mode").count()) > 0 && (await pane.locator(".ag-footer-row").innerText()));
  check("changing the mode during an answer shows that the answer uses the earlier mode", /매번 묻기/.test(still) && /지금 답은 「모두 허용」로 실행 중/.test(still), still);
  await shot("codex-turn-mode");
  await send("run it");
  await sleep(500);
  check("a message sent after the change doesn't join the current answer", (await env.requestOnce("agent.ui.history", { pane_id: codex })).state.queued.length === 1);
  await env.requestOnce("agent.ui.interrupt", { pane_id: codex });
  await card();
  check("the next answer asks in the new mode", /echo ran/.test(await pane.locator(".ag-dialog").innerText()) && (await pane.locator(".ag-turn-mode").count()) === 0);
  await page.keyboard.press("Escape");
  await idle();

  await pick("gemini");
  await page.keyboard.press("Enter");
  await until("Gemini", async () => /Ask|ask/.test(await pane.locator(".ag-footer-row").innerText().catch(() => "")));
  await send("think and plan then edit");
  await card();
  await shot("gemini-approval");
  await page.keyboard.press("Enter");
  await idle();
  check("Gemini asks with the choices the agent gave and answers", /Echo \(fast\)/.test(await text()), await text());
  await shot("gemini");
  await send("split it");
  await card();
  const whole = await pane.locator(".ag-dialog").innerText();
  check("the approval card shows the command, arguments, folder, and unknown values", ["bash -c 'rm -rf build'", "실행 폴더: /tmp/place", "sandbox", "false", "Clean the build"].every((part) => whole.includes(part)), whole);
  await shot("gemini-command");
  await page.keyboard.press("Escape");
  await idle();

  await pick("pi");
  await page.keyboard.press("Enter");
  const unasked = await until("Pi", async () => (await pane.locator(".ag-approval").count().catch(() => 0)) > 0 && (await pane.locator(".ag-footer-row").innerText()));
  check("a pane whose agent doesn't ask says so", /묻지 않고 실행/.test(unasked), unasked);
  await shot("pi");
  await pane.locator("textarea").first().fill("draft words");
  await page.keyboard.press("Control+g");
  await until("text edited in the outside editor", async () => (await pane.locator("textarea").first().inputValue().catch(() => "")) === "draft words and more");
  const [file, folder] = readFileSync(edited, "utf8").trim().split("\n");
  await until("temporary file deleted", () => !existsSync(file));
  check("text handed to the outside editor goes in a folder only the owner can open and is deleted afterwards", folder.startsWith("drwx------") && !existsSync(dirname(file)), file);
  await pane.locator("textarea").first().fill("");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(720, 820));
  await sleep(500);
  check("nothing folds even in a narrow window", await pane.locator(".ag-approval").isVisible());
  await shot("pi-narrow");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820));
  await sleep(300);

  await pick("kimi");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".install-dialog");
  const guide = await page.locator(".install-dialog").innerText();
  check("an agent that isn't installed shows how to install it", /Kimi Code가 설치돼 있지 않습니다/.test(guide) && /설치 안내 열기/.test(guide), guide);
  await shot("missing");
  await page.locator(".install-dialog .primary").click();
  check("the official guide opens", (await app.evaluate(() => globalThis.opened)).some((url) => url.includes("moonshotai")));

  await tab();
  await page.keyboard.press("n");
  await page.waitForSelector(".task-dialog select");
  await until("agents in the task window", async () => (await page.locator(".task-dialog select").first().locator("option").count()) === 5);
  await page.locator(".task-dialog select").first().selectOption("codex");
  await page.locator(".task-prompt").fill("first job");
  await shot("task");
  await page.locator(".task-dialog .primary").click();
  await until("task", async () => /Turn 1: first job/.test(await text().catch(() => "")));
  check("a new task goes to Codex", true);
  await shot("sidebar");

  if (claude) {
    await tab();
    await page.keyboard.press("c");
    await until("Claude pane", async () => /원격/.test(await pane.locator(".ag-footer").innerText().catch(() => "")));
    for (const width of [1280, 1920]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size, 900), width);
      await sleep(500);
      await shot(`claude-${width}`);
    }
    const keys = await pane.locator(".ag-footer-row > *").evaluateAll((nodes) => nodes.map((node) => node.dataset.key ?? "").filter(Boolean));
    check("a Claude pane keeps its permission mode, model, remote, and folder", ["mode", "model", "remote", "cwd"].every((key) => keys.includes(key)), keys.join(" "));
  }
} catch (error) {
  check("ran to the end", false, error.message);
  await (await app.firstWindow()).screenshot({ path: join(shotRoot, "agent-kinds-failed.png") }).catch(() => undefined);
} finally {
  await env.stop();
  mock.close?.();
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
