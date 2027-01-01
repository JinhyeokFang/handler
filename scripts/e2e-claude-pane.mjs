import { _electron as electron } from "playwright";
import { startMockAnthropic } from "./mock-anthropic.mjs";
import { guard } from "./claude-pane-env.mjs";
import { shotRoot } from "./test-env.mjs";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ownHome } from "./own-home.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const configDir = join(root, ".tmp", process.env.E2E_DIR ?? "dev-agent-ui");
process.env.HANDLER_CONFIG_DIR = configDir;
for (const key of Object.keys(process.env)) {
  if (key.startsWith("HERDR_") || key.startsWith("CLAUDE") || key === "CLAUDECODE" || (/^HANDLER?_/.test(key) && key !== "HANDLER_CONFIG_DIR")) delete process.env[key];
}
if (process.env.E2E_DAEMON_REAL_HOME) throw new Error("real HOME daemon tests are not allowed");
if (process.env.E2E_HOME) ownHome(process.env.E2E_HOME);
const { requestOnce } = await guard(configDir);

const work = join(configDir, "work");
mkdirSync(work, { recursive: true });
writeFileSync(join(work, "hello.txt"), "hello\n");
const shotDir = shotRoot;
const model = process.env.E2E_MODEL ?? "haiku";
const only = process.argv[2] ?? "all";
const want = (name) => only === "all" || only.split(",").includes(name);
const log = (label, value) => console.log(`${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`);

const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
const app = await electron.launch({ args: ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", join(root, "packages", "app")], env: { ...process.env } });
const page = await app.firstWindow();
page.on("console", (msg) => {
  if (msg.type() === "error") log("console.error", msg.text());
});
const wrong = [];
const check = (name, value, detail) => {
  const ok = Array.isArray(value) ? value.length > 0 : value;
  if (!ok) wrong.push(name);
  log(`check ${name}`, { ok: !!ok, detail: detail ?? value });
};
page.on("pageerror", (error) => log("pageerror", error.message));
await page.waitForSelector("#panes", { timeout: 20_000 });
await sleep(1500);

let step = 0;
async function shot(name) {
  step += 1;
  const tag = process.env.E2E_TAG ? `${process.env.E2E_TAG}-` : "";
  const path = join(shotDir, `handler-dev-agent-ui-${tag}${String(step).padStart(2, "0")}-${name}.png`);
  await page.screenshot({ path });
  log("screenshot", path);
}

async function until(label, check, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(250);
  }
  throw new Error(`timeout: ${label}`);
}

const history = (paneId) => requestOnce("agent.ui.history", { pane_id: paneId });
const status = async (paneId) => (await history(paneId)).state.status;
const waitIdle = (paneId) => until(`${paneId} idle`, async () => (await status(paneId)) === "idle");
const pane = (paneId) => `.pane-agent[data-pane-id="${paneId}"]`;

async function typePrompt(paneId, text) {
  await page.click(`${pane(paneId)} .ag-input`);
  await page.keyboard.type(text, { delay: 5 });
  await page.keyboard.press("Enter");
}

async function asked(selector) {
  await page.waitForSelector(`${pane(id)} ${selector}`, { timeout: 20_000 });
  await sleep(800);
}

process.on("uncaughtException", async (error) => {
  log("FAIL", error.message.split("\n")[0]);
  await page.screenshot({ path: join(shotDir, "handler-dev-agent-ui-fail.png") }).catch(() => null);
  await app.close().catch(() => null);
  process.exit(1);
});
process.on("unhandledRejection", (error) => process.emit("uncaughtException", error));

const opened = await requestOnce("agent.ui.open", { placement: "tab", cwd: work, model, focus: true, permission_mode: "default" });
const id = opened.pane.pane_id;
log("agent pane", id);
await page.waitForSelector(pane(id), { timeout: 15_000 });
await sleep(1000);
if (await page.$(`${pane(id)} .ag-trust`)) {
  await shot("trust");
  await page.keyboard.press("1");
}
await until("session ready", async () => ["idle", "working"].includes(await status(id)), 60_000);
await sleep(800);
await shot("open");

if (want("darkshot")) {
  await page.emulateMedia({ colorScheme: "dark" });
  await sleep(800);
  const others = (await requestOnce("pane.list", {})).panes.filter((p) => p.kind === "agent" && p.pane_id !== id);
  if (others.length) await requestOnce("pane.focus", { pane_id: others[0].pane_id });
  await sleep(1500);
  await shot("dark-transcript");
  log("dark vars", await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return { bg: cs.getPropertyValue("--hd-bg"), text: cs.getPropertyValue("--hd-text"), scheme: matchMedia("(prefers-color-scheme: dark)").matches };
  }));
  await requestOnce("pane.focus", { pane_id: id });
  await page.waitForSelector(`${pane(id)} .ag-input`, { state: "visible", timeout: 10_000 });
}

if (want("allow")) {
  await typePrompt(id, "Bash 도구로 touch ui-allow.txt 를 실행해. 다른 도구는 쓰지 마.");
  await asked(".ag-permission");
  await shot("permission");
  await page.keyboard.press("1");
  await waitIdle(id);
  await sleep(500);
  await shot("allowed");
  log("tool card text", await page.textContent(`${pane(id)} .ag-tool.done`).catch(() => null));
}

if (want("deny")) {
  await typePrompt(id, "Bash 도구로 touch ui-deny.txt 를 실행해. 다른 도구는 쓰지 마.");
  await asked(".ag-permission");
  await page.keyboard.press("Escape");
  await waitIdle(id);
  await sleep(500);
  await shot("denied");
}

if (want("question")) {
  await typePrompt(id, "AskUserQuestion 도구로 나에게 좋아하는 색을 물어봐. 선택지는 빨강, 파랑 두 개. 답을 받으면 한 줄로 말해.");
  await asked(".ag-question");
  await shot("question");
  await page.keyboard.press("2");
  await waitIdle(id);
  await sleep(500);
  await shot("answered");
}

if (want("interrupt")) {
  await typePrompt(id, "Bash 도구로 for i in 1 2 3 4 5 6 7 8 9 10 11 12; do echo tick $i; sleep 2; done 를 그대로 실행해. 다른 도구는 쓰지 마.");
  await asked(".ag-permission");
  await page.keyboard.press("1");
  await page.waitForSelector(`${pane(id)} .ag-permission`, { state: "detached", timeout: 10_000 });
  await until("working", async () => (await status(id)) === "working", 10_000);
  await sleep(3000);
  await shot("working");
  await page.keyboard.press("Escape");
  await waitIdle(id);
  await sleep(500);
  await shot("interrupted");
}

if (want("image")) {
  const png = readFileSync(join(root, "packages", "app", "assets", "icon.png")).toString("base64");
  await page.click(`${pane(id)} .ag-input`);
  await page.evaluate(({ selector, data }) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], "icon.png", { type: "image/png" }));
    document.querySelector(selector).dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, { selector: `${pane(id)} .ag-input`, data: png });
  await page.waitForSelector(`${pane(id)} .ag-attachment`, { timeout: 5000 });
  await page.keyboard.type("이 그림의 주된 색을 한 단어로 말해.", { delay: 5 });
  await shot("image-attached");
  await page.keyboard.press("Enter");
  await until("working", async () => (await status(id)) !== "idle", 10_000).catch(() => null);
  await waitIdle(id);
  await sleep(500);
  await shot("image-answer");
}

if (want("slash")) {
  await page.click(`${pane(id)} .ag-input`);
  await page.keyboard.type("/con", { delay: 30 });
  await page.waitForSelector(`${pane(id)} .ag-completion-row`, { timeout: 10_000 });
  await sleep(300);
  await shot("slash-completion");
  log("completion", await page.$$eval(`${pane(id)} .ag-completion-label`, (rows) => rows.map((r) => r.textContent).slice(0, 6)));
  await page.keyboard.press("Control+U");
  await page.keyboard.type("/context", { delay: 10 });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await sleep(1000);
  await waitIdle(id);
  await sleep(800);
  await shot("slash-context");
}

const unfold = async () => {
  await page.$$eval(`${pane(id)} .ag-tool.collapsed > .ag-tool-head`, (heads) => heads.forEach((head) => head.click()));
  await sleep(500);
};

if (want("bash")) {
  await typePrompt(id, "!echo handler-bash-mode && ls");
  await page.waitForSelector(`${pane(id)} .ag-shell`, { timeout: 20_000 });
  await sleep(1500);
  await shot("bash-mode");
}

if (want("attach")) {
  const shotPath = join(work, "attach-test.png");
  writeFileSync(shotPath, readFileSync(join(root, "packages", "app", "assets", "icon.png")));
  const attached = await requestOnce("agent.ui.attach_image", { pane_id: id, path: shotPath, caption: "handler 아이콘 (attach_image 시험)" });
  log("attach", attached.type);
  await page.waitForSelector(`${pane(id)} figure.ag-image img[src^="blob:"]`, { timeout: 10_000 });
  await sleep(400);
  await shot("attached-image");
  await page.click(`${pane(id)} figure.ag-image img`);
  await sleep(300);
  await shot("lightbox");
  await page.keyboard.press("Escape");
}

if (want("tasks")) {
  await typePrompt(id, "TaskCreate 도구로 할 일 셋(가, 나, 다)을 만들고 TaskUpdate 로 가를 in_progress 로 해. 다른 도구는 쓰지 마.");
  await sleep(1500);
  await waitIdle(id);
  await sleep(600);
  await shot("tasks");
  log("check G-024 todos", await page.$$eval(`${pane(id)} .ag-todos-live .ag-todo`, (els) => els.map((e) => `${e.className}:${e.textContent}`)).catch(() => []));
  log("check follow bottom", await page.$eval(`${pane(id)} .ag-transcript`, (e) => e.scrollHeight - e.scrollTop - e.clientHeight));
}

if (want("ctrlu")) {
  await page.click(`${pane(id)} .ag-input`);
  await page.evaluate(() => {
    window.__keylog = [];
    window.addEventListener("keydown", (e) => window.__keylog.push(`win-capture ${e.key} ctrl=${e.ctrlKey} prevented=${e.defaultPrevented}`), true);
    document.querySelector(".ag-input")?.addEventListener("keydown", (e) => window.__keylog.push(`textarea ${e.key} ctrl=${e.ctrlKey} prevented=${e.defaultPrevented}`));
  });
  await page.keyboard.type("/con", { delay: 30 });
  await sleep(300);
  await page.keyboard.press("Control+U");
  log("keylog", await page.evaluate(() => window.__keylog.filter((l) => l.includes("ctrl=true"))));
  log("after ctrl+u", JSON.stringify(await page.inputValue(`${pane(id)} .ag-input`)));
  await page.keyboard.type("abc def", { delay: 10 });
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Control+K");
  log("after ctrl+a ctrl+k", JSON.stringify(await page.inputValue(`${pane(id)} .ag-input`)));
  await page.keyboard.press("Control+Y");
  log("after ctrl+y", JSON.stringify(await page.inputValue(`${pane(id)} .ag-input`)));
  await page.keyboard.press("Meta+A");
  await page.keyboard.press("Backspace");
}

if (want("keys")) {
  await page.click(`${pane(id)} .ag-input`);
  await page.keyboard.press("Shift+Tab");
  await sleep(600);
  await shot("mode-cycle");
  log("mode", (await history(id)).state.permission_mode);
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await sleep(300);
  log("mode back", (await history(id)).state.permission_mode);
  await page.keyboard.press("Control+O");
  await sleep(500);
  await shot("expanded");
  await page.keyboard.press("Control+O");
  await page.keyboard.type("/help");
  await page.keyboard.press("Enter");
  await page.waitForSelector(`${pane(id)} .ag-help-grid`, { timeout: 5000 });
  await shot("help");
  await page.click(`${pane(id)} .ag-composer textarea`);
  await page.waitForSelector(`${pane(id)} .ag-help-grid`, { state: "detached", timeout: 5000 });
  await page.keyboard.press("Alt+KeyP");
  await page.waitForSelector(`${pane(id)} .ag-picker`, { timeout: 5000 });
  await sleep(300);
  await shot("model-picker");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+R");
  await page.waitForSelector(`${pane(id)} .ag-picker`, { timeout: 5000 });
  await page.keyboard.type("touch", { delay: 20 });
  await sleep(300);
  await shot("history-search");
  await page.keyboard.press("Tab");
  await sleep(200);
  log("composer after history tab", await page.inputValue(`${pane(id)} .ag-input`));
  await page.keyboard.press("Control+U");
  await typePrompt(id, "/status");
  await page.waitForSelector(`${pane(id)} .ag-help-grid`, { timeout: 5000 });
  await shot("status");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await sleep(500);
  if (await page.$(`${pane(id)} .ag-rewind`)) await shot("rewind");
  await page.keyboard.press("Escape");
  await typePrompt(id, "/focus");
  await sleep(600);
  await shot("focus-view");
  await typePrompt(id, "/focus");
  await page.setViewportSize({ width: 620, height: 700 }).catch(() => null);
  await sleep(600);
  await shot("narrow");
}

if (want("sessions")) {
  await typePrompt(id, "숫자 1 만 답해.");
  await waitIdle(id);
  await typePrompt(id, "숫자 2 만 답해.");
  await waitIdle(id);
  const before = (await history(id)).messages.length;
  const sessionBefore = (await history(id)).state.session_id;
  await page.click(`${pane(id)} .ag-input`);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.waitForSelector(`${pane(id)} .ag-rewind`, { timeout: 5000 });
  await page.keyboard.press("ArrowUp");
  await shot("rewind-pick");
  await page.keyboard.press("Enter");
  await page.waitForSelector(`${pane(id)} .ag-rewind .ag-choice-label`, { timeout: 5000 });
  await page.keyboard.press("Enter");
  await until("rewound", async () => (await history(id)).messages.length < before, 30_000).catch(() => null);
  await sleep(1500);
  await shot("rewound");
  check("G-019 rewind shortens the conversation", (await history(id)).messages.length < before, { before, after: (await history(id)).messages.length });
  log("rewind", { before, after: (await history(id)).messages.length, composer: await page.inputValue(`${pane(id)} .ag-input`), sessionBefore, sessionAfter: (await history(id)).state.session_id });
  await page.keyboard.press("Meta+A");
  await page.keyboard.press("Backspace");
  await typePrompt(id, "/resume");
  await page.waitForSelector(`${pane(id)} .ag-picker`, { timeout: 10_000 });
  await sleep(400);
  await shot("resume-list");
  await page.keyboard.press("Escape");
  const sid = (await history(id)).state.session_id;
  await typePrompt(id, "/branch");
  await until("branched", async () => (await history(id)).state.session_id !== sid, 30_000).catch(() => null);
  await sleep(800);
  log("branch", { before: sid, after: (await history(id)).state.session_id });
  await shot("branched");
  const panesBefore = (await requestOnce("pane.list", {})).panes.length;
  await typePrompt(id, "/fork");
  await until("forked pane", async () => (await requestOnce("pane.list", {})).panes.length > panesBefore, 20_000).catch(() => null);
  await sleep(2500);
  await shot("forked");
  log("fork panes", { before: panesBefore, after: (await requestOnce("pane.list", {})).panes.length });
}

if (want("more")) {
  const input = `${pane(id)} .ag-input`;
  const value = () => page.inputValue(input);
  const lastText = async () => (await page.$$eval(`${pane(id)} .ag-text .ag-md`, (els) => els.map((e) => e.textContent ?? ""))).pop() ?? "";

  await page.click(input);
  await page.keyboard.type("첫 줄", { delay: 5 });
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("둘째 줄", { delay: 5 });
  check("G-001 newline in composer", (await value()) === "첫 줄\n둘째 줄", await value());
  await page.keyboard.press("Meta+A");
  await page.keyboard.press("Backspace");

  const long = Array.from({ length: 30 }, (_, i) => `line${i + 1} 내용`).join("\n");
  await page.evaluate(({ selector, text }) => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", text);
    const event = new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true });
    const box = document.querySelector(selector);
    if (box.dispatchEvent(event)) {
      box.focus();
      document.execCommand("insertText", false, text);
    }
  }, { selector: input, text: long });
  check("G-002 pasted text shows in the input box as it is", (await value()).includes(long), (await value()).slice(0, 60));
  await page.keyboard.type(" 붙인 글의 마지막 줄 첫 단어만 답해.", { delay: 5 });
  await shot("paste-chip");
  await page.keyboard.press("Enter");
  await sleep(1500);
  await waitIdle(id);
  check("G-002 answer", (await lastText()).includes("line30"), await lastText());

  await page.click(input);
  await page.keyboard.type("@hel", { delay: 40 });
  await page.waitForSelector(`${pane(id)} .ag-completion-row`, { timeout: 10_000 });
  await shot("at-completion");
  await page.keyboard.press("Tab");
  check("G-004 at insert", (await value()).startsWith("@hello.txt"), await value());
  await page.keyboard.type("파일 첫 줄을 그대로 답해. 도구는 쓰지 마.", { delay: 5 });
  await page.keyboard.press("Enter");
  await sleep(1500);
  await waitIdle(id);
  check("G-004 answer", (await lastText()).toLowerCase().includes("hello"), await lastText());

  await page.click(input);
  await page.keyboard.type("stash me", { delay: 5 });
  await page.keyboard.press("Control+s");
  const stashed = await value();
  await page.keyboard.press("Control+s");
  check("G-012 stash", stashed === "" && (await value()) === "stash me", { stashed, restored: await value() });
  await page.keyboard.press("Meta+A");
  await page.keyboard.press("Backspace");

  await typePrompt(id, "Edit 도구로 hello.txt 의 hello 를 bye 로 바꿔. 먼저 Read 로 읽어도 된다. 다른 도구는 쓰지 마.");
  await asked(".ag-permission .ag-diff");
  await shot("edit-permission");
  const allowAll = await page.$$eval(`${pane(id)} .ag-permission .ag-choice-label`, (els) => els.map((e) => e.textContent));
  await page.keyboard.press(allowAll.some((t) => t?.includes("all edits")) ? "2" : "1");
  await waitIdle(id);
  await sleep(500);
  await shot("edit-done");
  check("G-030 mode after allow all", (await history(id)).state.permission_mode, allowAll);
  await unfold();
  check("G-049 diff card", await page.$(`${pane(id)} .ag-tool.done .ag-diff-row.add`), null);
  while ((await history(id)).state.permission_mode !== "default") {
    await page.click(input);
    await page.keyboard.press("Shift+Tab");
    await sleep(400);
  }

  await typePrompt(id, "Bash 도구로 touch note.txt 를 실행해. 다른 도구는 쓰지 마.");
  await asked(".ag-permission");
  for (let i = 0; i < 3; i += 1) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab");
  await page.keyboard.type("touch 하지 말고 대답으로 '알겠습니다' 만 말해.", { delay: 5 });
  await shot("permission-note");
  await page.keyboard.press("Enter");
  await waitIdle(id);
  await sleep(500);
  check("G-031 deny note", (await lastText()).includes("알겠"), await lastText());

  await typePrompt(id, "AskUserQuestion 도구로 나에게 좋아하는 숫자를 물어봐. 선택지는 1, 2.");
  await asked(".ag-question");
  await page.keyboard.press("Escape");
  await waitIdle(id);
  await sleep(500);
  check("G-038 question esc", !(await page.$(`${pane(id)} .ag-question`)), (await history(id)).state.status);

  await typePrompt(id, "TodoWrite 도구로 할 일 세 개(가, 나, 다)를 만들고 가를 in_progress 로 해. 다른 도구는 쓰지 마.");
  await waitIdle(id);
  await sleep(500);
  await shot("todos");
  check("G-024 todos", await page.$(`${pane(id)} .ag-todos-live, ${pane(id)} .ag-tool .ag-todos`), null);

  await typePrompt(id, "/plan hello.txt 끝에 줄 하나(plan-ok)를 더하는 계획만 짧게 세워. 승인받으면 Edit 로 해.");
  await sleep(1000);
  check("G-039 plan mode", (await history(id)).state.permission_mode, null);
  await asked(".ag-plan");
  await shot("plan-card");
  check("G-040 plan text", (await page.innerText(`${pane(id)} .ag-plan`)).includes("줄 하나를 더한다"), (await page.innerText(`${pane(id)} .ag-plan`)).slice(0, 200));
  await page.keyboard.press("1");
  await until("after plan", async () => {
    if (await page.$(`${pane(id)} .ag-permission`)) await page.keyboard.press("1");
    return (await status(id)) === "idle" && !(await page.$(`${pane(id)} .ag-dialog`));
  }, 120_000);
  await sleep(500);
  await shot("plan-approved");
  check("G-040 mode after plan", (await history(id)).state.permission_mode, readFileSync(join(work, "hello.txt"), "utf8"));
  while ((await history(id)).state.permission_mode !== "default") {
    await page.click(input);
    await page.keyboard.press("Shift+Tab");
    await sleep(400);
  }

  await typePrompt(id, "/usage");
  await sleep(2000);
  await waitIdle(id);
  await sleep(800);
  await shot("usage");

  await typePrompt(id, "/color #e0457b");
  await sleep(300);
  check("G-080 color", await page.$eval(pane(id), (e) => e.style.getPropertyValue("--ag-accent")), null);
  await shot("color");
  await typePrompt(id, "/color default");

  await page.click(input);
  await page.keyboard.press("Meta+k");
  await sleep(300);
  check("G-027 cmd+k", (await page.$$(`${pane(id)} .ag-transcript > *`)).length, null);
  await typePrompt(id, "숫자 3 만 답해.");
  await sleep(1000);
  await waitIdle(id);
  check("G-027 next answer", (await lastText()).includes("3"), await lastText());

  await typePrompt(id, "/compact");
  await sleep(2000);
  await until("compacted", async () => (await status(id)) === "idle" && (await page.$(`${pane(id)} .ag-compact`)), 180_000).catch(() => null);
  await sleep(500);
  await shot("compact");
  check("G-059 compact divider", await page.$(`${pane(id)} .ag-compact`), null);

  const sidBeforeClear = (await history(id)).state.session_id;
  await typePrompt(id, "/clear");
  await sleep(3000);
  await waitIdle(id).catch(() => null);
  await sleep(800);
  await shot("clear");
  check("G-060 clear", (await history(id)).state.session_id !== sidBeforeClear, { before: sidBeforeClear, after: (await history(id)).state.session_id });

  await page.click(input);
  await page.keyboard.press("Control+c");
  await sleep(200);
  await page.keyboard.press("Control+c");
  await until("exited", async () => (await status(id)) === "exited", 20_000).catch(() => null);
  await sleep(500);
  await shot("ctrl-c-exit");
  check("G-017 exited", (await status(id)) === "exited", await status(id));
  const reopen = await page.$(`${pane(id)} .ag-exited button`);
  if (reopen) {
    await reopen.click();
    await until("reopened", async () => ["idle", "working"].includes(await status(id)), 60_000).catch(() => null);
    await sleep(800);
    await shot("reopened");
  }
  check("G-017 reopen", (await status(id)) !== "exited", await status(id));
  await typePrompt(id, "/exit");
  await until("exited2", async () => (await status(id)) === "exited", 20_000).catch(() => null);
  check("G-070 exit", (await status(id)) === "exited", await status(id));
}

if (want("editor")) {
  const input = `${pane(id)} .ag-input`;
  await page.click(input);
  await page.keyboard.type("편집 전 글", { delay: 5 });
  await page.keyboard.press("Control+g");
  let editorPane = null;
  const tabId = (await requestOnce("pane.list", {})).panes.find((p) => p.pane_id === id)?.tab_id;
  await until("editor pane", async () => {
    editorPane = (await requestOnce("pane.list", {})).panes.find((p) => p.kind === "terminal" && p.tab_id === tabId) ?? null;
    return editorPane;
  }, 10_000);
  await sleep(1500);
  await requestOnce("pane.send_text", { pane_id: editorPane.pane_id, text: "A 편집됨" });
  await requestOnce("pane.send_keys", { pane_id: editorPane.pane_id, keys: ["Escape"] });
  await requestOnce("pane.send_text", { pane_id: editorPane.pane_id, text: ":wq" });
  await requestOnce("pane.send_keys", { pane_id: editorPane.pane_id, keys: ["Enter"] });
  await sleep(3000);
  await shot("editor-returned");
  log("value G-013 after editor", JSON.stringify(await page.inputValue(input)));
  log("value G-013 editor pane gone", !(await requestOnce("pane.list", {})).panes.some((p) => p.pane_id === editorPane.pane_id));
}

if (want("d8b")) {
  const input = `${pane(id)} .ag-input`;
  const value = () => page.inputValue(input);
  const lastText = async () => (await page.$$eval(`${pane(id)} .ag-text .ag-md`, (els) => els.map((e) => e.textContent ?? ""))).pop() ?? "";
  const allowAll = async () => {
    for (let i = 0; i < 20; i += 1) {
      if (await page.$(`${pane(id)} .ag-permission`)) await page.keyboard.press("1");
      if ((await status(id)) === "idle" && !(await page.$(`${pane(id)} .ag-dialog`))) return;
      await sleep(1000);
    }
  };

  if ((await status(id)) === "exited") {
    await page.click(`${pane(id)} .ag-exited button`);
    await until("reopened for d8b", async () => (await status(id)) === "idle", 60_000);
  }
  await page.click(input);
  await page.keyboard.press("Meta+A");
  await page.keyboard.press("Backspace");
  await page.keyboard.type(":hea", { delay: 40 });
  await page.waitForSelector(`${pane(id)} .ag-completion-row`, { timeout: 5000 });
  await shot("emoji-completion");
  await page.keyboard.press("Meta+A");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("하트 :heart: 끝", { delay: 20 });
  check("G-008 emoji", (await value()).includes("❤️"), await value());
  await page.keyboard.press("Meta+A");
  await page.keyboard.press("Backspace");

  await typePrompt(id, "!echo bash-respond-test");
  await sleep(1500);
  await until("bash respond", async () => (await status(id)) === "idle" && (await lastText()).length > 0, 90_000).catch(() => null);
  await sleep(800);
  await shot("bash-respond");
  check("G-005 claude responds after !", (await page.$$(`${pane(id)} .ag-shell ~ .ag-text`)).length > 0, await lastText());

  await typePrompt(id, "1부터 120까지 숫자를 쉼표로 이어서 써. 도구는 쓰지 마.");
  await until("working", async () => (await status(id)) === "working", 15_000).catch(() => null);
  await page.click(input);
  await page.keyboard.type("숫자 7 만 답해.", { delay: 5 });
  await page.keyboard.press("Enter");
  await sleep(500);
  const queued = await page.$$(`${pane(id)} .ag-queued`);
  await shot("queued");
  check("G-016 queued row", queued.length, null);
  if (queued.length) {
    await page.keyboard.press("ArrowUp");
    await sleep(500);
    check("G-016 unqueue", (await value()).includes("숫자 7"), await value());
    await page.keyboard.press("Meta+A");
    await page.keyboard.press("Backspace");
  }
  await waitIdle(id);

  await page.click(input);
  await page.keyboard.press("Alt+KeyT");
  await sleep(500);
  check("G-022 option+t toast", await page.$eval(`${pane(id)} .ag-toast`, (e) => e.textContent).catch(() => null), null);
  await page.keyboard.press("Alt+KeyO");
  await sleep(3000);
  await waitIdle(id).catch(() => null);
  await shot("fast-mode");

  await page.keyboard.press("Alt+KeyP");
  await page.waitForSelector(`${pane(id)} .ag-picker`, { timeout: 5000 });
  const models = await page.$$eval(`${pane(id)} .ag-picker .ag-choice-label`, (els) => els.map((e) => e.textContent));
  log("models", models);
  const before = (await history(id)).state.model;
  const pickIndex = models.findIndex((m) => /sonnet/i.test(m ?? ""));
  if (pickIndex >= 0) {
    for (let i = 0; i < pickIndex; i += 1) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await sleep(1500);
    check("G-021 model changed", (await history(id)).state.model !== before, { before, after: (await history(id)).state.model });
    await requestOnce("agent.ui.set_model", { pane_id: id, model: before ?? "haiku" });
  } else {
    await page.keyboard.press("Escape");
  }

  await typePrompt(id, "Glob 도구로 *.txt 를 찾고, Read 도구로 hello.txt 를 읽고, Write 도구로 written.txt 에 'w' 한 줄을 써. 다른 도구는 쓰지 마.");
  await allowAll();
  await sleep(500);
  await shot("read-glob-write");
  await unfold();
  check("G-048 summaries", await page.$$eval(`${pane(id)} .ag-tool .ag-result.muted`, (els) => els.map((e) => e.textContent).filter((t) => /찾았습니다|읽었습니다/.test(t ?? ""))), null);
  check("G-050 write card", await page.$$eval(`${pane(id)} .ag-tool .ag-result.muted`, (els) => els.map((e) => e.textContent).filter((t) => /줄을 썼습니다|제거했습니다/.test(t ?? ""))), null);

  await typePrompt(id, "Agent 도구로 subagent_type 은 Explore, 설명은 '파일 보기' 로 하위 에이전트를 띄워 hello.txt 첫 줄을 알아 오게 해. 너는 다른 도구는 쓰지 마.");
  await allowAll();
  await sleep(500);
  await shot("subagent");
  await unfold();
  check("G-052 subagent card", await page.$$eval(`${pane(id)} .ag-tool .ag-children .ag-tool`, (els) => els.length), null);

  await typePrompt(id, "Bash 도구를 run_in_background:true 로 해서 for i in 1 2 3 4 5 6; do echo bg$i; sleep 5; done 를 실행하고 바로 끝내. 다른 도구는 쓰지 마.");
  await allowAll();
  await sleep(1500);
  await shot("background");
  check("G-053 background pill", await page.$eval(`${pane(id)} .ag-bg`, (e) => e.textContent).catch(() => null), null);
  await typePrompt(id, "/tasks");
  await sleep(800);
  await shot("tasks-list");
  const task = page.locator(".side-tasks:visible .tk-task.tk-working, .side-tasks:visible .tk-task.open").first();
  check("G-053 tasks list", (await page.locator(".side-tasks:visible .tk-task.tk-working").count()) === 1, await page.locator(".side-tasks:visible").innerText().catch(() => "사이드가 열리지 않음"));
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("handler:confirm");
    ipcMain.handle("handler:confirm", () => true);
  });
  await task.locator("button").first().click();
  await task.locator(".tk-stop").click();
  await sleep(3000);
  check("G-026/G-053 stop task", (await page.locator(".side-tasks:visible .tk-task.tk-working").count()) === 0, await page.locator(".side-tasks:visible").innerText());

  await typePrompt(id, "/focus");
  await sleep(600);
  await shot("focus-tools");
  check("G-054 focus summary", await page.$$eval(`${pane(id)} .ag-system`, (els) => els.map((e) => e.textContent).filter((t) => /도구 \d+번/.test(t ?? ""))), null);
  await typePrompt(id, "/focus");

  check("G-056 suggestion placeholder", await page.getAttribute(input, "placeholder"), null);

  await typePrompt(id, "/effort low");
  await sleep(1000);
  check("G-064 effort", (await history(id)).state.effort, null);
  await typePrompt(id, "/color #e0457b");
  check("G-080 color", await page.$eval(pane(id), (e) => e.style.getPropertyValue("--ag-accent")), null);
  await typePrompt(id, "/color default");

  await typePrompt(id, "`hello.txt` 와 `./written.txt` 두 경로를 백틱으로 감싸서 그대로 한 줄로 써. 도구는 쓰지 마.");
  await waitIdle(id);
  check("G-058 path marked", await page.$$eval(`${pane(id)} code a.ag-path, ${pane(id)} a.ag-path code`, (els) => els.map((e) => e.textContent)), null);

  await page.click(input);
  await page.keyboard.type("편집 전 글", { delay: 5 });
  await page.keyboard.press("Control+g");
  let editorPane = null;
  await until("editor pane", async () => {
    const panes = (await requestOnce("pane.list", {})).panes;
    editorPane = panes.find((p) => p.kind === "terminal" && p.pane_id !== id && p.tab_id === panes.find((q) => q.pane_id === id)?.tab_id) ?? null;
    return editorPane;
  }, 10_000).catch(() => null);
  await sleep(1500);
  await shot("editor-open");
  if (editorPane) {
    await requestOnce("pane.send_text", { pane_id: editorPane.pane_id, text: "A 편집됨" });
    await requestOnce("pane.send_keys", { pane_id: editorPane.pane_id, keys: ["Escape"] });
    await requestOnce("pane.send_text", { pane_id: editorPane.pane_id, text: ":wq" });
    await requestOnce("pane.send_keys", { pane_id: editorPane.pane_id, keys: ["Enter"] });
    await sleep(2500);
  }
  check("G-013 editor result", await value(), editorPane?.pane_id ?? null);
  await page.click(input);
  await page.keyboard.press("Meta+A");
  await page.keyboard.press("Backspace");

  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.waitForSelector(`${pane(id)} .ag-rewind`, { timeout: 5000 });
  await page.keyboard.press("Enter");
  await page.waitForSelector(`${pane(id)} .ag-rewind .ag-dialog-call`, { timeout: 10_000 });
  await sleep(400);
  await shot("rewind-options");
  check("G-019 rewind options", await page.$$eval(`${pane(id)} .ag-rewind .ag-choice-label`, (els) => els.map((e) => e.textContent)), null);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  await typePrompt(id, "/plan hello.txt 맨 끝에 clear-ok 한 줄을 더하는 계획을 아주 짧게 세워.");
  await asked(".ag-plan");
  await shot("plan-clear-option");
  const sidPlan = (await history(id)).state.session_id;
  await page.keyboard.press("1");
  await sleep(3000);
  await until("cleared", async () => (await history(id)).state.session_id !== sidPlan, 60_000).catch(() => null);
  await allowAll();
  await sleep(800);
  await shot("plan-cleared");
  check("G-042 clear and start", { sessionChanged: (await history(id)).state.session_id !== sidPlan, mode: (await history(id)).state.permission_mode }, readFileSync(join(work, "hello.txt"), "utf8"));
}

if (want("vim")) {
  const input = `${pane(id)} .ag-input`;
  await page.click(input);
  log("value G-015 label insert", await page.$eval(`${pane(id)} .ag-mode-hint`, (e) => e.textContent));
  await page.keyboard.type("abc def ghi", { delay: 10 });
  await page.keyboard.press("Escape");
  log("value G-015 label normal", await page.$eval(`${pane(id)} .ag-mode-hint`, (e) => e.textContent));
  await page.keyboard.type("0dw", { delay: 30 });
  log("value G-015 after 0dw", await page.inputValue(input));
  await page.keyboard.type("A jkl", { delay: 30 });
  log("value G-015 after A jkl", await page.inputValue(input));
  await page.keyboard.press("Escape");
  await page.keyboard.type("dd", { delay: 30 });
  log("value G-015 after dd", await page.inputValue(input));
  await shot("vim");
}

if (want("d8c")) {
  const input = `${pane(id)} .ag-input`;
  const value = () => page.inputValue(input);
  const texts = async () => page.$$eval(`${pane(id)} .ag-text .ag-md`, (els) => els.map((e) => e.textContent ?? ""));
  const lastText = async () => (await texts()).pop() ?? "";
  const val = (name, v) => log(`value ${name}`, v);
  const allowAll = async (limit = 60) => {
    for (let i = 0; i < limit; i += 1) {
      if (await page.$(`${pane(id)} .ag-permission`)) await page.keyboard.press("1");
      if ((await status(id)) === "idle" && !(await page.$(`${pane(id)} .ag-dialog`))) return;
      await sleep(1000);
    }
  };
  const home = process.env.HOME;

  await page.click(input);
  await page.keyboard.type("!echo d8c-bash", { delay: 5 });
  await page.keyboard.press("Enter");
  await sleep(1500);
  await until("bash answered", async () => (await status(id)) === "idle" && (await texts()).length > 0, 90_000).catch(() => null);
  await sleep(800);
  await shot("bash-answer");
  val("G-005 answer after !", await lastText());

  await page.click(input);
  await page.keyboard.type("/hello-skill", { delay: 10 });
  await sleep(300);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await sleep(1500);
  await waitIdle(id).catch(() => null);
  await sleep(800);
  await shot("skill");
  val("G-007 skill answer", await lastText());
  val("G-055 hook line", await page.$$eval(`${pane(id)} .ag-system`, (els) => els.map((e) => e.textContent).filter((t) => /hook-warning-test/.test(t ?? ""))));

  await sleep(2000);
  val("G-092 statusline text", await page.$eval(`${pane(id)} .ag-statusline`, (e) => e.textContent).catch(() => null));
  try {
    const sl = JSON.parse(readFileSync(join(home, "statusline-input.json"), "utf8"));
    val("G-092 statusline keys", Object.keys(sl).sort());
    val("G-092 rate_limits", sl.rate_limits ?? null);
    val("G-092 context_window", sl.context_window ?? null);
  } catch (error) {
    val("G-092 statusline input", String(error));
  }
  const rl = (await history(id)).messages.filter((m) => m.message.type === "rate_limit_event").map((m) => m.message.rate_limit_info);
  val("G-092 raw rate_limit_event", rl.slice(-3));
  try {
    const lines = readFileSync(join(home, ".claude", "history.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    val("G-010 history.jsonl tail", lines.slice(-2).map((e) => ({ display: e.display, project: e.project, keys: Object.keys(e).sort() })));
  } catch (error) {
    val("G-010 history.jsonl", String(error));
  }

  await page.click(input);
  await page.keyboard.type("1부터 300까지 숫자를 쉼표로 이어서 써. 도구는 쓰지 마.", { delay: 5 });
  await page.keyboard.press("Enter");
  await until("streaming", async () => page.$(`${pane(id)} .ag-text.streaming`), 30_000).catch(() => null);
  await sleep(700);
  await shot("streaming");
  check("G-043 streaming element", !!(await page.$(`${pane(id)} .ag-text.streaming`)));
  await waitIdle(id);

  mkdirSync(join(work, "junkdir"), { recursive: true });
  await requestOnce("agent.ui.set_permission_mode", { pane_id: id, mode: "default" });
  await requestOnce("agent.ui.send", { pane_id: id, text: "Bash 도구로 rm -rf ./junkdir 를 실행해. 다른 도구는 쓰지 마.", images: [] });
  await asked(".ag-permission");
  await shot("destructive-permission");
  val("G-032 selected", await page.$eval(`${pane(id)} .ag-permission .ag-choice.selected .ag-choice-label`, (e) => e.textContent).catch(() => null));
  val("G-032 options", await page.$$eval(`${pane(id)} .ag-permission .ag-choice-label`, (els) => els.map((e) => e.textContent)));
  await page.keyboard.press("Escape");
  await waitIdle(id);

  await requestOnce("agent.ui.set_permission_mode", { pane_id: id, mode: "dontAsk" });
  await requestOnce("agent.ui.send", { pane_id: id, text: "Bash 도구로 touch dontask.txt 를 실행해. 다른 도구는 쓰지 마.", images: [] });
  await sleep(1500);
  await allowAll(60);
  await sleep(500);
  await shot("dontask-denied");
  val("G-034 denied lines", await page.$$eval(`${pane(id)} .ag-system, ${pane(id)} .ag-tool.error .ag-result`, (els) => els.map((e) => e.textContent).slice(-3)));
  await requestOnce("agent.ui.set_permission_mode", { pane_id: id, mode: "default" });

  await requestOnce("agent.ui.send", { pane_id: id, text: "/usage", images: [] });
  await sleep(2500);
  await waitIdle(id).catch(() => null);
  await sleep(800);
  await shot("usage");
  await requestOnce("agent.ui.send", { pane_id: id, text: "/rename d8c-test-session", images: [] });
  await sleep(2500);
  await waitIdle(id).catch(() => null);
  await sleep(600);
  await shot("rename");
  val("G-065 rename output", await page.$$eval(`${pane(id)} .ag-local, ${pane(id)} .ag-text .ag-md`, (els) => els.map((e) => e.textContent).slice(-2)));

  await requestOnce("agent.ui.send", { pane_id: id, text: "/plan hello.txt 끝에 plan-a 한 줄을 더하는 계획만 아주 짧게 세워.", images: [] });
  await asked(".ag-plan");
  await page.keyboard.press("Control+g");
  await sleep(300);
  await page.keyboard.press("Meta+A");
  await page.keyboard.type("# 계획\n\nhello.txt 끝에 plan-edited 한 줄을 더한다. plan-a 는 넣지 않는다.", { delay: 5 });
  await page.keyboard.press("Control+g");
  await sleep(300);
  await shot("plan-edited");
  await page.keyboard.press("2");
  await allowAll(120);
  await sleep(500);
  await shot("plan-edited-done");
  val("G-041 file after edited plan", readFileSync(join(work, "hello.txt"), "utf8"));

  await requestOnce("agent.ui.send", { pane_id: id, text: "Agent 도구로 run_in_background:true, subagent_type Explore, 설명 '느린 조사' 로 하위 에이전트를 띄워 이 폴더 파일 목록을 천천히 3번 확인하게 해. 너는 띄우고 바로 끝내.", images: [] });
  await allowAll(60);
  await until("bg agent", async () => page.$(`${pane(id)} .ag-bg`), 30_000).catch(() => null);
  await shot("bg-agent");
  val("G-026 bg before", await page.$eval(`${pane(id)} .ag-bg`, (e) => e.textContent).catch(() => null));
  await page.click(input);
  await page.keyboard.press("Control+x");
  await page.keyboard.press("Control+k");
  await sleep(4000);
  await shot("bg-agent-stopped");
  val("G-026 bg after", await page.$eval(`${pane(id)} .ag-bg`, (e) => e.textContent).catch(() => "none"));
  val("G-026 toast", await page.$eval(`${pane(id)} .ag-toast`, (e) => e.textContent).catch(() => null));
}

const final = await history(id);
log("final state", { status: final.state.status, mode: final.state.permission_mode, messages: final.messages.length });
await app.close();
try {
  log("daemon pid", readFileSync(join(configDir, "daemon.pid"), "utf8").trim());
} catch {
  log("daemon pid", "unknown");
}
for (const name of wrong) console.log(`FAIL: ${name}`);
process.exit(wrong.length > 0 ? 1 : 0);
