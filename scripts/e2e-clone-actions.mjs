import { _electron as electron } from "playwright";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { startMockAnthropic } from "./mock-anthropic.mjs";
import { guardedShared } from "./test-env.mjs";
import { ownHome } from "./own-home.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const configDir = join(root, ".tmp", "dpc");
const work = join(configDir, "work");
rmSync(configDir, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
writeFileSync(join(configDir, "config.toml"), '[ui.toast]\ndelivery = "handler"\n');
const env = { ...process.env, HANDLER_CONFIG_DIR: configDir, HANDLER_BIN_PATH: join(root, "packages", "daemon", "shell", "bin", "handler") };
for (const key of Object.keys(process.env).filter((name) => name.startsWith("CLAUDE"))) {
  delete env[key];
  delete process.env[key];
}
process.env.HANDLER_CONFIG_DIR = configDir;
ownHome(join(configDir, "home"), env);
ownHome(join(configDir, "home"));
for (const key of Object.keys(env)) if (key.startsWith("HERDR_") || (/^HANDLER?_/.test(key) && key !== "HANDLER_CONFIG_DIR" && key !== "HANDLER_BIN_PATH")) delete env[key];
mkdirSync(process.env.HOME, { recursive: true });
writeFileSync(join(process.env.HOME, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [work]: { hasTrustDialogAccepted: true } } }));
const mock = await startMockAnthropic();
Object.assign(env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
const { requestOnce } = await guardedShared();

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "ok" : "FAIL"}: ${name}${detail ? ` (${String(detail).replace(/\n/g, " ⏎ ").slice(0, 240)})` : ""}`);
};
const snap = async () => (await requestOnce("session.snapshot")).snapshot;
const paneOf = async (id) => (await snap()).panes.find((p) => p.pane_id === id);
const until = async (fn, ms = 60_000, step = 500) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(step);
  }
  return false;
};
const historyText = async (paneId) => JSON.stringify(await requestOnce("agent.ui.history", { pane_id: paneId }).catch((err) => ({ error: String(err) })));

const app = await electron.launch({ args: ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", join(root, "packages", "app")], env });
writeFileSync(join(configDir, "electron.pid"), `${app.process().pid}\n`);
const opened = [];
try {
  const page = await app.firstWindow();
  await page.waitForSelector(".pane .xterm-screen", { timeout: 20_000 });
  await sleep(800);
  await page.evaluate(() => { window.__dpNotes = []; window.handler.onEvent((e) => { if (e.event === "notification") window.__dpNotes.push(e.data); }); });
  const ws = await requestOnce("workspace.create", { cwd: work, label: "dps-team", focus: true });
  const base = ws.root_pane.pane_id;
  const open = async (label, prompt) => {
    const tab = await requestOnce("tab.create", { workspace_id: ws.workspace.workspace_id, label, focus: false, cwd: work });
    const res = await requestOnce("agent.ui.convert", { pane_id: tab.root_pane.pane_id, argv: ["--model", "haiku", "--permission-mode", "default", ...(prompt ? [prompt] : [])] }).catch(async () =>
      requestOnce("agent.ui.open", { placement: "split", target_pane_id: tab.root_pane.pane_id, focus: false, cwd: work, label, model: "haiku", permission_mode: "default", ...(prompt ? { prompt } : {}) }),
    );
    const paneId = res.pane?.pane_id ?? tab.root_pane.pane_id;
    opened.push(paneId);
    return paneId;
  };
  const a = await open("받기", "이 대화는 시험입니다. '준비' 한 단어로만 답하세요.");
  await until(async () => ["idle", "done"].includes((await paneOf(a))?.agent_status), 90_000);
  const sid = (await paneOf(a))?.agent_session?.value;
  await requestOnce("pane.focus", { pane_id: a });
  const before = new Set((await snap()).panes.map((p) => p.pane_id));
  await requestOnce("plugin.action.invoke", { action_id: "handler.clone.right", context: { focused_pane_id: a } });
  let clone = null;
  await until(async () => {
    const s = await snap();
    clone = s.panes.find((p) => !before.has(p.pane_id) && p.label === "클론") ?? null;
    return Boolean(clone && clone.kind === "agent" && clone.agent_session?.value && clone.agent_session.value !== sid);
  }, 60_000);
  if (clone) opened.push(clone.pane_id);
  const s1 = await snap();
  const layout = s1.layouts.find((l) => l.tab_id === clone?.tab_id);
  const rectA = layout?.panes.find((p) => p.pane_id === a)?.rect;
  const rectC = layout?.panes.find((p) => p.pane_id === clone?.pane_id)?.rect;
  check("P-041 a GUI pane named as the copy on the right, a new session, and the focus stays", Boolean(clone) && clone.kind === "agent" && rectC && rectA && rectC.x > rectA.x && s1.focused_pane_id === a, JSON.stringify([clone?.pane_id, clone?.kind, clone?.agent_session?.value, sid, s1.focused_pane_id]));
  const carried = clone ? await until(async () => (await historyText(clone.pane_id)).includes("준비"), 40_000) : false;
  check("P-041 the copy continues the original conversation", carried, clone ? (await historyText(clone.pane_id)).slice(0, 200) : "");
  await until(async () => (await requestOnce("plugin.log.list", { plugin_id: "handler.clone" })).logs.every((l) => l.status !== "running"), 40_000);
  const notes = await page.evaluate(() => window.__dpNotes ?? []);
  const logs = (await requestOnce("plugin.log.list", { plugin_id: "handler.clone" })).logs;
  check("P-041 text of the duplicated notification", logs.some((l) => l.status === "succeeded") && notes.some((n) => n.title === "세션 클론" && (n.body || "").startsWith("클론 완료: 칸 ")), JSON.stringify([logs.map((l) => l.status), notes.map((n) => n.body)]));

  const tabsBefore = new Set((await snap()).tabs.map((t) => t.tab_id));
  await requestOnce("pane.focus", { pane_id: a });
  await requestOnce("plugin.action.invoke", { action_id: "handler.clone.tab", context: { focused_pane_id: a } });
  let cloneTab = null;
  await until(async () => {
    const s = await snap();
    cloneTab = s.tabs.find((t) => !tabsBefore.has(t.tab_id) && t.label === "클론") ?? null;
    const pane = cloneTab && s.panes.find((p) => p.tab_id === cloneTab.tab_id);
    return Boolean(pane && pane.kind === "agent" && pane.agent_session?.value && pane.agent_session.value !== sid);
  }, 60_000);
  const s2 = await snap();
  const tabPane = cloneTab && s2.panes.find((p) => p.tab_id === cloneTab.tab_id);
  if (tabPane) opened.push(tabPane.pane_id);
  check("P-043 a GUI pane in a new tab named as the copy, and the focus stays", Boolean(tabPane) && tabPane.kind === "agent" && s2.focused_pane_id === a, JSON.stringify([cloneTab?.label, tabPane?.kind, s2.focused_pane_id]));
} finally {
  for (const paneId of opened) await requestOnce("pane.close", { pane_id: paneId }).catch(() => undefined);
  await app.close().catch(() => undefined);
  await requestOnce("server.stop").catch(() => undefined);
  mock.close();
}
console.log(`result: ${results.filter(Boolean).length}/${results.length} ok`);
process.exit(results.every(Boolean) ? 0 : 1);
