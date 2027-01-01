import { mkdirSync, realpathSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { testEnv } from "./test-env.mjs";

const env = await testEnv("smoke-follow-cwd", { zdotdir: true });
const { requestOnce } = env;
let failed = 0;
const app = await env.launch();
try {
  const page = await app.firstWindow();
  await page.waitForSelector(".pane .xterm-screen", { timeout: 20_000 });
  await sleep(1500);
  const cases = [
    ["칸 나누기", (pane) => requestOnce("pane.split", { target_pane_id: pane, direction: "right", focus: true })],
    ["새 탭", () => requestOnce("tab.create", { focus: true })],
    ["새 팀", () => requestOnce("workspace.create", { focus: true })],
  ];
  for (const [index, [name, create]] of cases.entries()) {
    const folder = env.work(`folder-${index}`);
    mkdirSync(folder, { recursive: true });
    const source = (await requestOnce("session.snapshot")).snapshot.focused_pane_id;
    await requestOnce("pane.write", { pane_id: source, data: `cd ${folder}\r` });
    await sleep(150);
    await create(source);
    const next = (await requestOnce("session.snapshot")).snapshot.focused_pane_id;
    const { cwd } = (await requestOnce("pane.get", { pane_id: next })).pane;
    const ok = next !== source && cwd === realpathSync(folder);
    if (!ok) failed += 1;
    console.log(`${ok ? "ok" : "FAIL"} right after cd ${name}: ${cwd}`);
    await sleep(1200);
  }
  const pane = (await requestOnce("session.snapshot")).snapshot.focused_pane_id;
  let old = 0;
  for (let turn = 0; turn < 10; turn += 1) {
    const folder = realpathSync(env.work(`folder-${turn % 2}`));
    await requestOnce("pane.send_input", { pane_id: pane, text: `cd ${folder}; echo moved${turn}x`, keys: ["enter"] });
    const reading = requestOnce("pane.get", { pane_id: pane });
    await requestOnce("pane.wait_for_output", { pane_id: pane, source: "recent", match: { type: "regex", value: `^moved${turn}x` }, timeout_ms: 5000 });
    const { cwd, foreground_cwd: foreground } = (await requestOnce("pane.get", { pane_id: pane })).pane;
    if (cwd !== folder || foreground !== folder) old += 1;
    await reading;
  }
  if (old > 0) failed += 1;
  console.log(`${old === 0 ? "ok" : "FAIL"} asking while the folder is read gives the new folder: old folder ${old}/10`);
} finally {
  await env.stop();
}
console.log(failed === 0 ? "all the same" : `FAIL ${failed}`);
process.exit(failed === 0 ? 0 : 1);
