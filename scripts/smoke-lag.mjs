import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startMockAnthropic } from "./mock-anthropic.mjs";
import { testEnv } from "./test-env.mjs";

const count = Number(process.argv[2] ?? 10);
const limit = Number(process.env.LAG_CPU_LIMIT ?? 0);
const env = await testEnv("smoke-lag");
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
writeFileSync(join(env.home, ".claude", "settings.json"), JSON.stringify({ permissions: { allow: ["Bash"] } }));
const { requestOnce } = env;
const work = env.work("work");
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [work]: { hasTrustDialogAccepted: true } } }));
const statusOf = async (ids) => {
  const { panes } = (await requestOnce("session.snapshot")).snapshot;
  return ids.map((id) => panes.find((pane) => pane.pane_id === id)?.agent_status);
};
const until = async (test, ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await test()) return true;
    await sleep(200);
  }
  return false;
};

let code = 0;
const app = await env.launch();
try {
  const page = await app.firstWindow();
  await page.waitForSelector(".pane .xterm-screen", { timeout: 20_000 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const read = async () => {
    const { metrics } = await cdp.send("Performance.getMetrics");
    const value = (name) => metrics.find((metric) => metric.name === name)?.value ?? 0;
    return { at: value("Timestamp"), task: value("TaskDuration"), script: value("ScriptDuration"), layouts: value("LayoutCount"), styles: value("RecalcStyleCount") };
  };
  const measure = async (label, ms = 6000) => {
    const processes = () => app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().map((metric) => [metric.type, Math.round(metric.cpu.percentCPUUsage * 10) / 10]));
    await processes();
    const a = await read();
    await sleep(ms);
    const b = await read();
    const cpu = await processes();
    const seconds = b.at - a.at;
    const result = {
      주스레드: Math.round(((b.task - a.task) / seconds) * 1000) / 10,
      스크립트: Math.round(((b.script - a.script) / seconds) * 1000) / 10,
      배치계산: Math.round((b.layouts - a.layouts) / seconds),
      스타일계산: Math.round((b.styles - a.styles) / seconds),
      프로세스: Object.fromEntries(cpu),
    };
    console.log(`${label}: ${JSON.stringify(result)}`);
    return result;
  };

  const ids = await Promise.all(Array.from({ length: count }, async (_, i) => (await requestOnce("agent.ui.open", { placement: "tab", cwd: work, model: "haiku", focus: i === 0, permission_mode: "default" })).pane.pane_id));
  if (!(await until(async () => (await statusOf(ids)).every((status) => ["idle", "done"].includes(status)), 25_000))) throw new Error(`some panes aren't ready: ${await statusOf(ids)}`);
  for (const id of ids) {
    await requestOnce("pane.focus", { pane_id: id });
    await sleep(150);
  }
  await sleep(2000);
  await measure(`쉬는 칸 ${count}개`);
  await Promise.all(ids.map((id) => requestOnce("agent.ui.send", { pane_id: id, text: "Bash 도구로 sleep 60 를 실행해", images: [] })));
  if (!(await until(async () => (await statusOf(ids)).every((status) => status === "working"), 15_000))) throw new Error(`some panes aren't working: ${await statusOf(ids)}`);
  await sleep(2000);
  const busy = await measure(`일하는 칸 ${count}개`);
  const label = await page.locator(`.pane-agent[data-pane-id="${ids.at(-1)}"] .ag-spinner`).innerText().catch(() => "");
  await sleep(2200);
  const later = await page.locator(`.pane-agent[data-pane-id="${ids.at(-1)}"] .ag-spinner`).innerText().catch(() => "");
  const ticking = label !== "" && label !== later;
  console.log(`${ticking ? "ok" : "FAIL"}: the elapsed time of visible panes keeps going up — ${JSON.stringify([label, later])}`);
  if (!ticking) code = 1;
  if (limit > 0) {
    const ok = busy.주스레드 <= limit;
    console.log(`${ok ? "ok" : "FAIL"}: main thread ${busy.주스레드}% with ${count} working panes (limit ${limit}%)`);
    if (!ok) code = 1;
  }
} finally {
  mock.close();
  await env.stop();
}
process.exit(code);
