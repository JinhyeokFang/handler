import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { testEnv } from "./test-env.mjs";

const env = await testEnv("smoke-daemon-restart");
const { configDir, home, requestOnce: call } = env;
const slow = join(configDir, "slow");
mkdirSync(slow, { recursive: true });
writeFileSync(join(slow, "lsof"), `#!/bin/sh\necho lsof >> '${join(slow, "calls")}'\nsleep 1\nexec /usr/sbin/lsof "$@"\n`, { mode: 0o755 });
writeFileSync(join(home, ".zshrc"), `export PATH='${slow}':"$PATH"\n`);
const socket = join(configDir, "handler.sock");
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};
const until = async (act, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (await act()) return true;
  return false;
};
const start = () => {
  const log = openSync(join(configDir, "daemon.log"), "a");
  const child = spawn(env.bin, ["server"], { env: process.env, stdio: ["ignore", log, log], detached: true });
  closeSync(log);
  child.unref();
  return child;
};
const pid = () => Number(existsSync(join(configDir, "daemon.pid")) ? readFileSync(join(configDir, "daemon.pid"), "utf8") : 0);
const answers = () => call("ping").then(() => true, () => false);
const alive = (id) => {
  try {
    process.kill(id, 0);
    return true;
  } catch {
    return false;
  }
};

try {
  start();
  check("the first daemon starts", await until(answers));
  await until(() => pid() > 0);
  const old = pid();
  const pane = (await call("workspace.create", { cwd: configDir })).root_pane.pane_id;
  await sleep(1000);
  await call("pane.send_input", { pane_id: pane, text: `/bin/sh -c 'trap "" HUP TERM INT; echo held; while :; do sleep 1; done'`, keys: ["enter"] });
  await call("pane.wait_for_output", { pane_id: pane, source: "recent", match: { type: "regex", value: "^held" }, timeout_ms: 8000 });
  const asked = Date.now();
  await new Promise((done, fail) => {
    const subscriber = connect(socket, () => subscriber.write(`${JSON.stringify({ id: "s", method: "events.subscribe", params: { subscriptions: [{ type: "pane.agent_status_changed", pane_id: pane }] } })}\n`));
    subscriber.once("data", () => done(subscriber.destroy()));
    subscriber.once("error", fail);
  });
  check("subscriptions work right away while the working folder is read", Date.now() - asked < 500, `${Date.now() - asked}ms`);
  await call("tab.create", { cwd: configDir });
  await call("server.stop").catch(() => undefined);
  await until(() => !existsSync(socket));
  const overlapped = old > 0 && alive(old);
  start();
  const answered = await until(answers);
  const next = pid();
  check("a new daemon starts while the old one is ending", overlapped && answered, `옛 ${old}, 새 ${next}`);
  const { snapshot } = await call("session.snapshot");
  check("a tab opened just before stopping is in the new daemon", (process.platform === "linux" || existsSync(join(slow, "calls"))) && snapshot.tabs.length === 2, `탭 ${snapshot.tabs.length}개`);
  check("the old daemon ends", await until(() => !alive(old), 30_000));
  await sleep(300);
  const { tabs, panes } = (await call("session.snapshot")).snapshot;
  check("tabs and panes stay after the old daemon ends", tabs.length === 2 && panes.length === 2, `탭 ${tabs.length}개, 칸 ${panes.length}개`);
  check("the new daemon's socket is there and answers after the old one ends", existsSync(socket) && existsSync(join(configDir, "handler-client.sock")) && (await answers()));
  check("the pid file belongs to the new daemon", pid() !== old && alive(pid()), String(pid()));
} finally {
  await env.stop();
}
process.exit(failed > 0 ? 1 : 0);
