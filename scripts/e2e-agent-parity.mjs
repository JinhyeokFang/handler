import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { root, shotRoot, testEnv } from "./test-env.mjs";

process.env.HANDLER_OPEN_APPROVALS = "1";
const env = await testEnv("e2e-agent-parity");
const cwd = realpathSync(env.work("work"));
const bin = env.work("agents");
const fixtures = join(root, "scripts/fixtures/agents");
const note = join(cwd, "note.txt");
const AGENTS = [["codex", "Codex"], ["gemini", "Gemini"], ["opencode", "OpenCode"]];
const fake = (command, agent, file, more = "") => writeFileSync(join(bin, command), `#!/bin/sh\nexec env FAKE_AGENT='${agent}' FAKE_AGENT_HOME='${env.home}' ${more} '${process.execPath}' '${join(fixtures, file)}' "$@"\n`, { mode: 0o755 });
fake("codex", "codex", "codex.mjs");
fake("gemini", "gemini", "acp.mjs");
fake("opencode", "opencode", "acp.mjs");
fake("cursor-agent", "cursor", "acp.mjs", "FAKE_PROFILE=minimal");
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [cwd]: { hasTrustDialogAccepted: true } } }));
writeFileSync(join(env.configDir, "config.toml"), "onboarding = false\n");
const { startMockAnthropic } = await import("./mock-anthropic.mjs");
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin` });
const { findClaudeExecutable } = await import(join(root, "packages/daemon/dist/agent/runtime/executable.js"));
const claude = findClaudeExecutable({ PATH: `${env.realHome}/.local/bin` });
if (claude) process.env.HANDLER_CLAUDE_EXECUTABLE = claude;
mkdirSync(shotRoot, { recursive: true });

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name}${detail && !ok ? `: ${String(detail).slice(0, 600)}` : ""}`);
};
const until = async (label, test, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    const value = await test();
    if (value) return value;
  }
  throw new Error(`timed out: ${label}`);
};

let app;
let page;
async function launch() {
  app = await env.launch();
  page = await app.firstWindow();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => check("window errors", false, error.message));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860));
  await page.waitForSelector("#panes", { timeout: 20000 });
}

const focused = () => page.locator(".pane.focused .pane-agent").filter({ visible: true }).first();
const text = () => focused().innerText();
const shot = (name) => page.screenshot({ path: join(shotRoot, `agent-parity-${name}.png`) });
const info = async () => (await env.requestOnce("pane.list", {})).panes.find((item) => item.focused);
const state = async (pane_id) => (await env.requestOnce("agent.ui.history", { pane_id })).state;
const send = async (words) => {
  await focused().locator("textarea").first().fill(words);
  await page.keyboard.press("Enter");
};
const card = async () => {
  await focused().locator(".ag-dialog").first().waitFor();
  await sleep(900);
};
const idle = () => until("the answer ends", async () => (await state((await info()).pane_id)).status === "idle" && !(await focused().locator(".ag-dialog").count()));
const told = async (pane_id) =>
  (await env.requestOnce("agent.ui.history", { pane_id })).messages
    .filter(({ message }) => message.type === "user" && !message.parent_tool_use_id)
    .map(({ message: { message } }) => (typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content))
    .filter((parts) => !parts.some(({ type, text }) => type === "tool_result" || /^\[Request interrupted/.test(text ?? "")))
    .map((parts) => parts.map(({ type, text }) => (type === "image" ? "[picture]" : text)).sort().join(" "));
const pastePicture = () =>
  page.evaluate(async () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 40, height: 30 });
    canvas.getContext("2d").fillRect(0, 0, 40, 30);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve));
    const data = new DataTransfer();
    data.items.add(new File([blob], "picture.png", { type: "image/png" }));
    document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
const boxOf = async (selector) => {
  const box = await focused().locator(selector).first().boundingBox();
  return box && [box.x, box.y, box.width].map(Math.round).join(",");
};
const cardPlace = async () => {
  const box = await focused().locator(".ag-sealed-permission").first().boundingBox();
  return box && [box.x, box.width, box.y + box.height].map(Math.round).join(",");
};

async function open(agent) {
  await env.requestOnce("agent.ui.open", { agent, placement: "tab", cwd, focus: true });
  await focused().waitFor();
  await until(`${agent} is ready`, async () => (await info()).agent === agent && (await state((await info()).pane_id)).status === "idle");
  await sleep(300);
  return (await info()).pane_id;
}

async function walk(agent, name, places) {
  const pane = await open(agent);
  await send(`hello from ${agent}`);
  await idle();
  check(`${name}: a message is answered`, new RegExp(`Echo .*hello from ${agent}`).test(await text()), await text());

  writeFileSync(note, "first\nsecond\n");
  await send("edit it");
  await card();
  check(`${name}: the approval card is where Claude's is`, (await cardPlace()) === places.card, `${await cardPlace()} / ${places.card}`);
  check(`${name}: the conversation shows what waits`, /답 기다림/.test(await text()), await text());
  await shot(`${agent}-approval`);
  await page.keyboard.press("Enter");
  await idle();
  check(`${name}: Enter allows the edit`, readFileSync(note, "utf8") === "first\nchanged\n");

  writeFileSync(note, "first\nsecond\n");
  await send("edit again");
  await card();
  const choices = await focused().locator(".ag-dialog .ag-choice").count();
  const refusal = await focused().locator(".ag-dialog .ag-choice").evaluateAll((rows) => rows.findIndex((row) => row.textContent.includes("(Esc)")));
  for (let at = 0; at < refusal; at += 1) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab");
  await focused().locator(".ag-note").waitFor();
  await page.keyboard.type("use the other file");
  await shot(`${agent}-deny`);
  await page.keyboard.press("Enter");
  await until(`${agent} reads the words`, async () => /(Echo|also) [^]*use the other file/.test(await text()));
  await idle();
  check(`${name}: Tab on deny, words, and Enter leave the file alone and pass the words on`, choices >= 2 && readFileSync(note, "utf8") === "first\nsecond\n");

  const { plan_mode: plan, permission_mode: working } = await state(pane);
  for (let tries = 0; tries < 6 && (await state(pane)).permission_mode !== plan; tries += 1) {
    await page.keyboard.press("Shift+Tab");
    await sleep(250);
  }
  check(`${name}: ⇧Tab reaches plan mode without passing a mode that skips approval`, (await state(pane)).permission_mode === plan && (await focused().locator(".ag-mode-plan").count()) === 1);
  await send("propose it");
  if (agent !== "opencode") {
    await card();
    check(`${name}: the plan is shown with its choices`, /The plan/.test(await focused().locator(".ag-dialog").first().innerText()));
    await shot(`${agent}-plan`);
    await page.keyboard.press("Enter");
  }
  await idle();
  check(`${name}: work goes on after the plan`, agent === "opencode" || (await state(pane)).permission_mode === working, (await state(pane)).permission_mode);
  if (agent === "opencode") await page.keyboard.press("Shift+Tab");

  await focused().locator("textarea").first().focus();
  await pastePicture();
  await until("the picture is attached", async () => (await focused().locator(".ag-composer img, .ag-attachments img, .ag-attachment").count()) > 0);
  await shot(`${agent}-picture`);
  await focused().locator("textarea").first().pressSequentially("see this");
  await page.keyboard.press("Enter");
  await until("the picture arrives", async () => /image\]/.test(await text()));
  await idle();
  check(`${name}: a pasted picture reaches the agent`, true);

  const before = (await state(pane)).model;
  await page.keyboard.press("Alt+KeyP");
  await card();
  await shot(`${agent}-models`);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await until("the model changes", async () => (await state(pane)).model !== before);
  check(`${name}: ⌥P chooses a model`, true);

  await send("slow work");
  await until("working", async () => (await state(pane)).status === "working");
  await sleep(200);
  await page.keyboard.press("Escape");
  await idle();
  check(`${name}: Esc stops the answer`, /멈췄습니다/.test(await text()), await text());
  if (agent === "codex") {
    await send("/add-dir ../extra");
    await card();
    const adding = await focused().locator(".ag-dialog").innerText();
    check(`${name}: adding a folder names the agent and offers only what it keeps`, /Codex가/.test(adding) && !/Claude/.test(adding) && (await focused().locator(".ag-dialog .ag-choice").count()) === 2, adding);
    await shot("codex-add-folder");
    await page.keyboard.press("Escape");
    await sleep(200);
    const own = (await state(pane)).session_id;
    await send("/branch");
    await until("the branch", async () => ((await state(pane)).session_id ?? own) !== own && (await state(pane)).status === "idle");
    check(`${name}: /branch goes on in a new conversation with what was said`, /hello from codex/.test(await text()));
    await send("/rewind");
    await card();
    await page.keyboard.press("Enter");
    await sleep(900);
    const ways = await focused().locator(".ag-dialog .ag-choice").allInnerTexts();
    check(`${name}: rewind offers only what works`, ways.length === 2 && /대화/.test(ways[0]) && !/요약|코드/.test(ways.join()), ways.join(" / "));
    await shot("codex-rewind");
    await page.keyboard.press("Escape");
    await sleep(200);
    await page.keyboard.press("Escape");
    await idle();
  }
  for (const [key, selector] of [["composer", ".ag-composer"], ["footer", ".ag-footer-row"], ["mode", ".ag-mode"]]) check(`${name}: the ${key} is where Claude's is`, (await boxOf(selector)).split(",").slice(0, 2).join() === places[key].split(",").slice(0, 2).join(), `${await boxOf(selector)} / ${places[key]}`);
  return pane;
}

try {
  await launch();
  await env.requestOnce("workspace.create", { cwd, label: "agents", focus: true });
  await page.waitForSelector(".pane.focused .xterm-screen");
  await sleep(600);

  const places = {};
  const claudePane = await open("claude");
  for (const [key, selector] of [["composer", ".ag-composer"], ["footer", ".ag-footer-row"], ["mode", ".ag-mode"]]) places[key] = await boxOf(selector);
  await shot("claude");
  writeFileSync(join(cwd, "hello.txt"), "hello\n");
  await send("Edit 도구로 hello.txt 의 hello 를 bye 로 바꿔");
  await card();
  places.card = await cardPlace();
  check("Claude: the conversation shows what waits", /답 기다림/.test(await text()), await text());
  await shot("claude-approval");
  await page.keyboard.press("Enter");
  await idle();

  const panes = {};
  for (const [agent, name] of AGENTS) panes[agent] = await walk(agent, name, places);

  const before = {};
  for (const [agent, name] of AGENTS) {
    await env.requestOnce("pane.focus", { pane_id: panes[agent] });
    before[agent] = await told(panes[agent]);
    await env.requestOnce("tab.close", { tab_id: (await info()).tab_id });
    await env.requestOnce("tab.reopen", {});
    await until(`${agent} is back`, async () => (await info())?.agent === agent && new RegExp(`hello from ${agent}`).test(await text().catch(() => "")));
    await idle();
    panes[agent] = (await info()).pane_id;
    const again = await told(panes[agent]);
    check(`${name}: every message and picture is there after reopening`, again.join("\n") === before[agent].join("\n") && before[agent].some((line) => line.includes("[picture]")) && before[agent].includes("slow work"), `${before[agent].join(" / ")} — ${again.join(" / ")}`);
    await send("after reopening");
    await idle();
    check(`${name}: closing and reopening goes on with the conversation`, /hello from/.test(await text()) && /Echo .*after reopening/.test(await text()));
    await shot(`${agent}-reopened`);
  }

  await app.close();
  await env.requestOnce("server.stop", {}).catch(() => undefined);
  await sleep(1500);
  await launch();
  for (const [agent, name] of AGENTS) {
    await env.requestOnce("pane.focus", { pane_id: panes[agent] });
    await until(`${agent} after the app opens again`, async () => (await info())?.agent === agent && /after reopening/.test(await text().catch(() => "")), 30000);
    await idle();
    const again = await told(panes[agent]);
    check(`${name}: every message and picture is there after the restart`, again.join("\n") === [...before[agent], "after reopening"].join("\n"), again.join(" / "));
    await send("after the restart");
    await idle();
    check(`${name}: the conversation goes on after the app and its background program start again`, /hello from/.test(await text()) && /Echo .*after the restart/.test(await text()));
    await shot(`${agent}-restarted`);
  }

  writeFileSync(note, "first\nsecond\n");
  await env.requestOnce("pane.focus", { pane_id: claudePane });
  await app.evaluate(({ app: electronApp, BrowserWindow, ipcMain }) => {
    globalThis.told = [];
    ipcMain.on("handler:notification-record", (_event, title, body) => globalThis.told.push(`${title} | ${body}`));
    electronApp.setActivationPolicy("accessory");
    for (const window of BrowserWindow.getAllWindows()) window.blur();
  });
  for (const [agent] of AGENTS) await env.requestOnce("agent.ui.send", { pane_id: panes[agent], text: "edit it" });
  const waiting = await until("all three wait", async () => {
    const list = (await env.requestOnce("pane.list", {})).panes.filter((item) => Object.values(panes).includes(item.pane_id));
    return list.every((item) => item.agent_status === "blocked" && item.agent_requests?.length === 1) ? list : null;
  });
  check("waiting for approval is reported with the request", waiting.every((item) => /note\.txt/.test(JSON.stringify(item.agent_requests))), JSON.stringify(waiting.map((item) => item.agent_requests)));
  const sent = await until("a notification for each", async () => {
    const list = await app.evaluate(() => globalThis.told);
    return list.length >= 3 ? list : null;
  }, 20000).catch(() => app.evaluate(() => globalThis.told));
  check("each one that waits sends a notification", AGENTS.every(([agent]) => sent.some((line) => line.includes(`hello from ${agent}`))), sent.join(" / "));
  await shot("waiting-sidebar");
  const sidebar = await page.locator("#sidebar").innerText();
  check("the sidebar shows the agents", AGENTS.every(([, name]) => new RegExp(name, "i").test(sidebar)), sidebar);
  await page.click(".sidebar-dashboard");
  const dashboard = page.locator("#dash-view:not(.hidden)");
  await dashboard.waitFor();
  await sleep(900);
  const needs = await dashboard.innerText();
  check("the dashboard lists all three under what waits for an answer", (needs.match(/note\.txt/g) ?? []).length >= 3, needs);
  await shot("waiting-dashboard");
  for (const pane_id of Object.values(panes)) await env.requestOnce("agent.ui.interrupt", { pane_id });

  await page.click("#dash-view .dash-header > .icon-button");
  await page.waitForFunction(() => !document.querySelector("#dash-view:not(.hidden)"));
  const plain = await open("cursor");
  await sleep(500);
  await shot("cursor-minimal");
  const shown = await focused().locator(".ag-footer-row > *").evaluateAll((nodes) => nodes.filter((node) => node.getClientRects().length > 0 && !node.matches(".ag-footer-gap")).map((node) => ({ key: node.dataset.key, x: node.getBoundingClientRect().x, right: node.getBoundingClientRect().right, text: node.textContent.trim() })));
  check("an agent without a feature has no button for it", shown.some(({ key }) => key === "cwd") && !shown.some(({ key }) => ["mode", "model", "remote", "profile"].includes(key)), JSON.stringify(shown));
  check("no empty place is left", shown.every(({ text: words, x, right }) => words && right > x), JSON.stringify(shown));
  await focused().locator("textarea").first().fill("/");
  await sleep(300);
  const offered = await text();
  check("commands it can't do aren't offered", /\/clear\b/.test(offered) && !/\/(rewind|fork|plan|btw|report|model|effort|remote-control|add-dir|cd|resume)\b/.test(offered), offered);
  await shot("cursor-commands");
  await focused().locator("textarea").first().fill("");
  await page.keyboard.press("Alt+KeyP");
  await sleep(500);
  check("the shortcut for a model it can't choose does nothing", (await focused().locator(".ag-dialog").count()) === 0);
  await focused().locator("textarea").first().focus();
  await pastePicture();
  await until("it says pictures can't be sent", async () => /그림을 받지 않습니다/.test(await page.locator("body").innerText()));
  check("a picture it can't take isn't attached", (await focused().locator(".ag-attachment").count()) === 0);
  await send("/help");
  await card();
  const help = await focused().locator(".ag-dialog").innerText();
  check("help leaves out the shortcuts it can't use", !/⌥P|⇧Tab|모델|제안한|백그라운드|그림 붙여/.test(help) && /답이 끝난 뒤/.test(help) && /⌃R/.test(help), help);
  await shot("cursor-help");
  await page.keyboard.press("Escape");
  check("its pane is the one looked at", (await info()).pane_id === plain);
} catch (error) {
  check("ran to the end", false, error.message);
  await shot("failed").catch(() => undefined);
} finally {
  await env.stop();
  mock.close?.();
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
