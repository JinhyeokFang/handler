import { execFileSync, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { testEnv } from "./test-env.mjs";

const env = await testEnv("smoke-update", { zdotdir: true });
const { requestOnce, bin } = env;
let failed = 0;
const check = (name, ok, detail) => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name} ${JSON.stringify(detail ?? null)}`);
};
const until = async (fn, ms = 12_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
    const value = await Promise.resolve().then(fn).catch(() => null);
    if (value) return value;
  }
  return null;
};
const cli = (...args) => {
  const result = spawnSync(bin, args, { encoding: "utf8", env: process.env });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
};
const daemonPid = async () => (await requestOnce("ping")).pid ?? Number(execFileSync("lsof", ["-t", env.shared.apiSocketPath()], { encoding: "utf8" }).trim().split("\n")[0]);
const app = await env.launch();
try {
  const page = await app.firstWindow();
  await page.waitForSelector(".pane .xterm-screen", { timeout: 20_000 });
  const pane = (await requestOnce("session.snapshot")).snapshot.focused_pane_id;
  const read = async () => (await requestOnce("pane.read", { pane_id: pane, source: "visible" })).read.text;
  const ticks = async () => [...(await read()).matchAll(/tick (\d+) (\d+)/g)].map((m) => ({ n: Number(m[1]), pid: Number(m[2]) }));
  const shown = () => page.$eval(".pane .xterm-screen", () => null).then(() => page.locator(".pane.focused").isVisible());
  await requestOnce("pane.write", { pane_id: pane, data: "i=0; while :; do i=$((i+1)); echo tick $i $$; sleep 0.3; done\r" });
  await until(async () => (await ticks()).length > 3);

  const follows = async (name, before) => {
    const later = await until(async () => {
      const now = await ticks();
      return now.length > 0 && now.at(-1).n > (before?.n ?? 0) + 5 ? now.at(-1) : null;
    });
    check(`${name}: the pane's program continues`, later !== null && later.pid === before?.pid, { before, later });
    await requestOnce("pane.send_keys", { pane_id: pane, keys: ["C-c"] }).catch(() => null);
    await sleep(400);
    await page.locator(".pane.focused .pane-body").click();
    await page.keyboard.type("echo typed-$((40+2))");
    await page.keyboard.press("Enter");
    check(`${name}: text typed in the window reaches the pane`, await until(async () => (await read()).includes("typed-42")), await shown());
    await requestOnce("pane.write", { pane_id: pane, data: `i=${later?.n ?? 0}; while :; do i=$((i+1)); echo tick $i $$; sleep 0.3; done\r` });
    if (!(await until(async () => (await ticks()).at(-1)?.n > (later?.n ?? 0) + 3))) check(`${name}: a program run again shows`, false, (await read()).slice(-400));
  };

  let before = (await ticks()).at(-1);
  let old = await daemonPid();
  const failedCall = await requestOnce("server.live_handoff", { entry: "/nonexistent/daemon.js" }).then(() => null, (error) => error);
  check("handing over to a missing daemon is an error", /not found|live_handoff_failed/.test(String(failedCall?.code ?? "") + String(failedCall?.message ?? "")), failedCall?.message);
  check("the old daemon stays after a failed handover", (await daemonPid()) === old, old);
  await follows("failed handover", before);

  before = (await ticks()).at(-1);
  old = await daemonPid();
  const done = cli("server", "live-handoff");
  check("handler server live-handoff", done.code === 0, done.out.trim().slice(0, 160));
  check("the daemon changed to a new process", await until(async () => (await daemonPid()) !== old), { old, now: await daemonPid() });
  await follows("넘기기", before);

  before = (await ticks()).at(-1);
  old = await daemonPid();
  process.kill(old, "SIGKILL");
  const reborn = await until(async () => {
    const pid = await daemonPid();
    return pid !== old ? pid : null;
  }, 15_000);
  check("the window starts the daemon again after a sudden death", reborn, { old, reborn });
  await follows("sudden death", before);

  const same = cli("update", "--handoff");
  check("the same version says there is nothing to hand over", same.out.includes("already runs"), same);
  process.env.HANDLER_ENV = "1";
  const nested = cli();
  delete process.env.HANDLER_ENV;
  check("handler doesn't start inside a pane", nested.code !== 0 && nested.out.includes("nested Handler is disabled"), nested);
  const settled = await page.locator(".pane").count();
  check("the number of panes stays the same", settled === 1, settled);
} finally {
  const left = await env.stop();
  if (left.length > 0) console.log(`ended ${left.length} leftover processes`);
}
console.log(failed === 0 ? "all the same" : `FAIL ${failed}`);
process.exit(failed === 0 ? 0 : 1);
