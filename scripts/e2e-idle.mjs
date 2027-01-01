import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { writeFileSync } from "node:fs";
import { startMockAnthropic } from "./mock-anthropic.mjs";
import { testEnv } from "./test-env.mjs";

const env = await testEnv("dev-idle");
const mock = await startMockAnthropic();
delete process.env.ANTHROPIC_API_KEY;
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, CLAUDE_CODE_OAUTH_TOKEN: "test-only", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
const { requestOnce } = env;
const work = env.work("work");
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [work]: { hasTrustDialogAccepted: true } } }));
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"}: ${name}${detail === "" ? "" : ` — ${JSON.stringify(detail)}`}`);
};
const until = async (test, ms = 40_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
    const value = await test();
    if (value) return value;
  }
  return null;
};

const app = await env.launch();
await app.evaluate(({ app: electronApp, BrowserWindow }) => {
  electronApp.setActivationPolicy("accessory");
  for (const window of BrowserWindow.getAllWindows()) window.blur();
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  await page.waitForSelector(".sidebar-dashboard", { timeout: 20_000 });
  const pane = async (id) => (await requestOnce("session.snapshot")).snapshot.panes.find((item) => item.pane_id === id);
  const open = async (focus) => (await requestOnce("agent.ui.open", { placement: "workspace", cwd: work, model: "haiku", focus, permission_mode: "bypassPermissions" })).pane.pane_id;
  const panes = [await open(true), await open(false)];
  check("two panes ready", !!(await until(async () => (await Promise.all(panes.map(pane))).every((item) => ["idle", "done"].includes(item?.agent_status)))));

  const cdp = await page.context().newCDPSession(page);
  const events = [];
  cdp.on("Tracing.dataCollected", ({ value }) => events.push(...value));
  const drawn = async () => {
    events.length = 0;
    await cdp.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { includedCategories: ["cc", "viz", "benchmark"], excludedCategories: ["*"] } });
    await sleep(4000);
    const done = new Promise((resolve) => cdp.once("Tracing.tracingComplete", resolve));
    await cdp.send("Tracing.end");
    await done;
    const count = (name) => events.filter((event) => event.name === name && "XBIi".includes(event.ph)).length / 4;
    return { drawn: count("Display::DrawAndSwap"), frames: count("ProxyMain::BeginMainFrame") };
  };
  const moving = () => page.evaluate(() => document.getAnimations().filter((item) => item.playState === "running" && item.effect.getTiming().iterations === Infinity).length);

  await sleep(4000);
  const idle = await drawn();
  check("with nothing to do it draws no more than 5 times a second", idle.drawn <= 5, idle);

  for (const id of panes) await requestOnce("agent.ui.send", { pane_id: id, text: "Bash 도구로 sleep 900 를 실행해", images: [] });
  check("two panes working", !!(await until(async () => (await Promise.all(panes.map(pane))).every((item) => item.agent_status === "working"))));
  await sleep(2000);
  check("a spinner shows while working", (await moving()) > 0, await moving());
  const working = await drawn();
  check("with spinners it draws no more than 20 times a second", working.drawn > 0 && working.drawn <= 20, working);
  check("spinners don't call the main frame", working.frames <= 8, working);

  const tell = (seen) => app.evaluate(({ BrowserWindow }, value) => BrowserWindow.getAllWindows()[0].webContents.send("handler:seen", value), seen);
  await tell(false);
  await sleep(500);
  check("nothing spins while the screen is off or locked", (await moving()) === 0);
  const away = await drawn();
  check("it draws no more than 3 times a second while the screen is off or locked", away.drawn <= 3, away);
  await tell(true);
  check("spinners return when it is visible again", !!(await until(async () => (await moving()) > 0, 3000)));

  const workspace = (await pane(panes[0])).workspace_id;
  const turn = async () => {
    const shell = (await requestOnce("tab.create", { workspace_id: workspace, cwd: work, focus: true })).tab.tab_id;
    await sleep(400);
    const agent = (await requestOnce("agent.ui.open", { placement: "tab", workspace_id: workspace, cwd: work, model: "haiku", focus: true, permission_mode: "bypassPermissions" })).pane;
    await until(async () => ["idle", "done"].includes((await pane(agent.pane_id))?.agent_status));
    await requestOnce("tab.close", { tab_id: shell });
    await requestOnce("tab.close", { tab_id: agent.tab_id });
    await sleep(300);
  };
  await cdp.send("Performance.enable");
  const listeners = async () => {
    for (let i = 0; i < 3; i += 1) await cdp.send("HeapProfiler.collectGarbage");
    return (await cdp.send("Performance.getMetrics")).metrics.find((item) => item.name === "JSEventListeners").value;
  };
  await turn();
  const from = await listeners();
  for (let i = 0; i < 4; i += 1) await turn();
  const to = await listeners();
  check("opening and closing eight tabs leaves no closed panes in memory", to - from < 60, { from, to });
} finally {
  await env.stop();
  mock.close();
}
console.log(failed === 0 ? "all the same" : `${failed} FAIL`);
process.exit(failed === 0 ? 0 : 1);
