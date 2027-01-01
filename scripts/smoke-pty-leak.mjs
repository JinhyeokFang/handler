import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { testEnv } from "./test-env.mjs";

const env = await testEnv("smoke-pty-leak", { zdotdir: true });
const { requestOnce } = env;
const held = () => {
  const pids = env.leftovers();
  const text = execFileSync("sh", ["-c", `lsof -n -p ${pids.join(",")} 2>/dev/null | grep -c /dev/ptmx || true`], { encoding: "utf8" });
  return Number(text.trim());
};
let failed = 0;
const check = (name, ok, detail) => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name}: ${detail}`);
};
const app = await env.launch();
try {
  const page = await app.firstWindow();
  await page.waitForSelector(".pane .xterm-screen", { timeout: 20_000 });
  await sleep(1500);
  const before = held();
  check("an open pane holds one terminal", before === 1, before);
  for (let i = 0; i < 12; i += 1) {
    const { tab } = await requestOnce("tab.create", { focus: false });
    await sleep(200);
    await requestOnce("tab.close", { tab_id: tab.tab_id });
  }
  await sleep(2500);
  const after = held();
  check("opening and closing 12 tabs goes back to the start", after === before, `${before} -> ${after}`);
} finally {
  await env.stop();
}
console.log(failed === 0 ? "all the same" : `FAIL ${failed}`);
process.exit(failed === 0 ? 0 : 1);
