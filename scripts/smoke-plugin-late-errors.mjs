import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startMockAnthropic } from "./mock-anthropic.mjs";
import { root, testEnv } from "./test-env.mjs";

const env = await testEnv("smoke-plugin-late-errors");
const { ensureDaemon, requestOnce: call } = env.shared;
process.env.HANDLER_BUNDLED_PLUGINS_DIR = "";
const cwd = realpathSync(env.work("cwd"));
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [cwd]: { hasTrustDialogAccepted: true } } }));
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });

const ID = "example.late";
const folder = join(env.configDir, "late-plugin");
const LATE = {
  timer: "setTimeout(() => { throw new Error(file); }, 300);",
  promise: "setTimeout(() => void Promise.reject(new Error(file)), 300);",
  worker: "setTimeout(() => api.worker(file), 300);",
  spawn: "setTimeout(() => api.spawn(file), 300);",
  child: "api.spawn(file).once('exit', () => api.worker(file));",
};
function install(file) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "handler-plugin.toml"), `id = "${ID}"\nname = "Late"\nversion = "0.1.0"\nplatforms = ["macos", "linux"]\n\n[daemon]\nscript = "daemon.mjs"\n`);
  writeFileSync(join(folder, file), "setInterval(() => undefined, 1000);\n");
  const plans = Object.entries(LATE).map(([name, code]) => `${name}: (file) => { ${code} }`);
  writeFileSync(join(folder, "daemon.mjs"), `import { connect } from "node:net";\nexport function activate(api) {\n  const plans = { ${plans.join(", ")}, ownerless: () => void connect(1, "127.0.0.1") };\n  api.registerMethod("late.arm", ({ plan, file }) => { plans[plan](file); return { type: "ok" }; });\n}\n`);
  return call("plugin.link", { path: folder });
}

let wrong = 0;
const check = (label, ok, detail) => {
  if (!ok) wrong += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${label}${ok ? "" : ` ${JSON.stringify(detail)?.slice(0, 600)}`}`);
};
const until = async (read, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) {
    const value = await Promise.resolve().then(read).catch(() => null);
    if (value) return value;
  }
  return null;
};
const errors = () => (existsSync(join(env.configDir, "errors.jsonl")) ? readFileSync(join(env.configDir, "errors.jsonl"), "utf8").trim().split("\n").filter(Boolean) : []);

const daemon = spawn(process.execPath, [join(root, "packages", "daemon", "dist", "main.js")], { stdio: ["ignore", "ignore", "inherit"] });
let gone = null;
daemon.once("exit", (code, signal) => (gone = signal ?? code));
try {
  await until(() => call("ping"));
  await call("workspace.create", { cwd, focus: true });
  const { pane } = await call("agent.ui.open", { placement: "tab", cwd, focus: false, model: "haiku", permission_mode: "bypassPermissions" });
  const talk = () => call("agent.ui.history", { pane_id: pane.pane_id });
  await until(async () => (await talk()).state.status === "idle", 60_000);
  await call("agent.ui.send", { pane_id: pane.pane_id, text: "Bash 도구로 sleep 30; echo long-done 를 실행해" });
  await until(async () => (await talk()).state.status === "working");
  const claude = async () => (await call("pane.process_info", { pane_id: pane.pane_id })).process_info.foreground_process_group_id;
  const pid = await claude();

  for (const [round, plan] of [...Object.keys(LATE), ...Object.keys(LATE)].entries()) {
    const file = `late-${round}.js`;
    await install(file);
    await until(async () => (await call("late.arm", { plan, file })).type === "ok");
    const before = errors().length;
    if (round % 2 === 0) await call("plugin.disable", { plugin_id: ID });
    await call("plugin.unlink", { plugin_id: ID });
    rmSync(folder, { recursive: true, force: true });
    const recorded = await until(() => errors().slice(before).some((line) => line.includes(`plugin:${ID}`) && line.includes(file)), 3000);
    check(`${round + 1}. a late error (${plan}) is recorded for that plugin, and the daemon and Claude live`, gone === null && Boolean(recorded) && (await claude()) === pid, { gone, errors: errors().slice(before) });
  }

  await install("late.js");
  await until(async () => (await call("late.arm", { plan: "ownerless" })).type === "ok");
  await until(() => gone !== null);
  check("an error without an owner ends only the daemon", gone === "SIGKILL", gone);
  await ensureDaemon();
  await until(() => call("ping"));
  check("the same Claude connects to the new daemon", (await until(async () => (await claude()) === pid)) !== null && (await talk()).state.status === "working", { pid, now: await claude() });
  await until(async () => (await talk()).state.status === "idle", 45_000);
  const said = JSON.stringify((await talk()).messages);
  check("the current answer runs to its end", said.includes("long-done") && said.includes("끝났습니다.") && !said.includes("handler_interrupted"), said.slice(-500));
} catch (error) {
  check("the test runs to the end", false, String(error?.stack ?? error));
} finally {
  await env.stop();
  mock.close();
}
console.log(wrong === 0 ? "all the same" : `FAIL ${wrong}`);
process.exit(wrong === 0 ? 0 : 1);
