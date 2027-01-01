import { DAEMON_STRIPPED_ENV_KEYS } from "@handler/shared";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { testEnv } from "./test-env.mjs";
const testenv = await testEnv("smoke-dev-agent-status");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = process.argv[2] ?? testenv.configDir;
const stale = join(dir, "daemon.pid");
if (existsSync(stale)) {
  try {
    process.kill(Number(readFileSync(stale, "utf8").trim()), "SIGTERM");
  } catch {}
}
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const sock = join(dir, "handler.sock");
const fake = join(dir, "fake-claude.py");
writeFileSync(
  fake,
  `import sys, time
R = "\\u2500" * 60
def screen(lines):
    sys.stdout.write("\\x1b[2J\\x1b[H" + "\\r\\n".join(lines) + "\\r\\n"); sys.stdout.flush()
working = ["\\u23fa Running 2 shell commands\\u2026", "", "\\u273b Deliberating\\u2026 (8s)", "", R, "\\u276f", R, "", "  \\u23f5\\u23f5 auto mode on \\u00b7 esc to interrupt"]
idle = ["\\u23fa done", "", "\\u273b Saut\\u00e9ed for 7s", R, "\\u276f", R, "", "  \\u23f5\\u23f5 auto mode on (shift+tab to cycle)"]
blocked = ["\\u23fa Bash(rm -rf build)", R, " Bash command", "", "   rm -rf build", "", " Do you want to proceed?", " \\u276f 1. Yes", "   2. No, and tell Claude what to do differently (esc)", "", " Esc to cancel \\u00b7 Tab to amend \\u00b7 ctrl+e to explain"]
for lines, secs in [(working, 6), (idle, 6), (blocked, 6), (working, 4), (idle, 3600)]:
    screen(lines)
    time.sleep(secs)
`,
);

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(sock, () => c.write(`${JSON.stringify({ id: "smoke", method, params })}\n`));
    let buf = "";
    c.on("data", (d) => {
      buf += d;
      const i = buf.indexOf("\n");
      if (i >= 0) {
        c.end();
        resolve(JSON.parse(buf.slice(0, i)));
      }
    });
    c.on("error", reject);
  });
}

function subscribe(subscriptions, onLine) {
  const c = net.createConnection(sock, () => c.write(`${JSON.stringify({ id: "sub", method: "events.subscribe", params: { subscriptions } })}\n`));
  let buf = "";
  c.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      onLine(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
    }
  });
  return c;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const daemonEnv = { ...process.env, HANDLER_CONFIG_DIR: dir };
for (const key of DAEMON_STRIPPED_ENV_KEYS) delete daemonEnv[key];
const daemon = spawn(process.execPath, [join(root, "packages/daemon/dist/main.js")], { env: daemonEnv, stdio: "ignore" });
for (let i = 0; i < 100 && !existsSync(sock); i++) await sleep(100);

const events = [];
const sub = subscribe([{ type: "pane.agent_detected" }], (line) => events.push(line));
let statusSub = null;

try {
  await call("workspace.create", { cwd: dir, focus: true });
  const tab = await call("tab.create", { workspace_id: "w1", cwd: dir, focus: false });
  const pane = tab.result.root_pane.pane_id;
  const statuses = [];
  statusSub = subscribe([{ type: "pane.agent_status_changed", pane_id: pane }], (line) => {
    if (line.event === "pane.agent_status_changed") statuses.push(line.data.agent_status);
  });
  for (let i = 0; i < 100; i++) {
    if (((await call("pane.read", { pane_id: pane, source: "visible" })).result?.read?.text ?? "").trim().length > 0) break;
    await sleep(100);
  }
  await sleep(1500);
  await call("pane.send_input", { pane_id: pane, text: `HANDLER_AGENT=claude python3 ${fake}`, keys: ["Enter"] });
  for (let i = 0; i < 100; i++) {
    if ((await call("pane.get", { pane_id: pane })).result?.pane?.agent === "claude") break;
    await sleep(100);
  }

  const working = await call("agent.wait", { target: pane, until: ["working"], timeout_ms: 12000 });
  check("C-489 working after the agent kind is found (HANDLER_AGENT hint)", working.result?.agent?.agent === "claude" && working.result?.agent?.agent_status === "working", JSON.stringify(working.error ?? working.result?.agent?.agent_status));
  const blocked = await call("agent.wait", { target: pane, until: ["blocked"], timeout_ms: 20000 });
  check("C-490 a permission screen is blocked", blocked.result?.agent?.agent_status === "blocked", JSON.stringify(blocked.error ?? blocked.result?.agent?.agent_status));
  const explain = await call("agent.explain", { target: pane });
  check("C-126 agent.explain gives the matching rule", explain.result?.explain?.matched_rule?.id === "bash_permission_prompt", `${explain.result?.explain?.matched_rule?.id} ${explain.result?.explain?.manifest_source} ${explain.result?.explain?.manifest_version}`);
  const done = await call("agent.wait", { target: pane, timeout_ms: 20000, until: ["done"] });
  check("C-492 done when it ends in a back tab", done.result?.agent?.agent_status === "done", JSON.stringify(done.error ?? done.result?.agent?.agent_status));
  check("C-214·C-217 order of state events (done instead of idle after working in a back tab)", JSON.stringify(statuses) === JSON.stringify(["working", "done", "blocked", "working", "done"]), JSON.stringify(statuses));
  const tabInfo = await call("tab.get", { tab_id: tab.result.tab.tab_id });
  const wsInfo = await call("workspace.get", { workspace_id: "w1" });
  check("C-448 agent_status of tabs and workspaces follows the pane", tabInfo.result?.tab?.agent_status === "done" && wsInfo.result?.workspace?.agent_status === "done", `${tabInfo.result?.tab?.agent_status} ${wsInfo.result?.workspace?.agent_status}`);
  const renamed = await call("agent.rename", { target: pane, name: "fake1" });
  const byName = await call("agent.get", { target: "fake1" });
  check("C-128 found by name after agent.rename", renamed.result?.agent?.name === "fake1" && byName.result?.agent?.pane_id === pane, JSON.stringify(byName.error ?? byName.result?.agent?.name));
  const badName = await call("agent.rename", { target: pane, name: "Bad Name" });
  check("agent.rename refuses a wrong name", badName.error?.code === "invalid_agent_name", badName.error?.code);

  const hookEnv = { ...daemonEnv, HANDLER_ENV: "1", HANDLER_SOCKET_PATH: sock, HANDLER_PANE_ID: pane };
  const hook = spawnSync("sh", [join(root, "hooks/handler-agent-state.sh"), "session"], {
    input: JSON.stringify({ hook_event_name: "SessionStart", session_id: "11111111-2222-3333-4444-555555555555", transcript_path: "/tmp/t.jsonl", source: "startup" }),
    env: hookEnv,
  });
  const afterHook = await call("pane.get", { pane_id: pane });
  check("C-494·U-027 the hook reports the session ID", hook.status === 0 && afterHook.result?.pane?.agent_session?.value === "11111111-2222-3333-4444-555555555555" && afterHook.result?.pane?.agent_session?.source === "herdr:claude", JSON.stringify(afterHook.result?.pane?.agent_session));
  const subagent = spawnSync("sh", [join(root, "hooks/handler-agent-state.sh"), "session"], {
    input: JSON.stringify({ hook_event_name: "SessionStart", session_id: "99999999-2222-3333-4444-555555555555", agent_id: "sub", source: "startup" }),
    env: hookEnv,
  });
  const afterSub = await call("pane.get", { pane_id: pane });
  check("the hook doesn't report subagent sessions", subagent.status === 0 && afterSub.result?.pane?.agent_session?.value === "11111111-2222-3333-4444-555555555555", afterSub.result?.pane?.agent_session?.value);

  const focused = await call("agent.focus", { target: "fake1" });
  check("C-131·C-492 agent.focus changes done to idle", focused.result?.agent?.agent_status === "idle", focused.result?.agent?.agent_status);
  const read = await call("agent.read", { target: "fake1", source: "visible", lines: 3 });
  check("C-125 agent.read", read.result?.type === "pane_read" && typeof read.result?.read?.text === "string", JSON.stringify(read.result?.read?.text));

  const shellPane = (await call("pane.list", {})).result.panes.find((p) => p.pane_id !== pane).pane_id;
  const report = await call("pane.report_agent", { pane_id: shellPane, source: "custom:t", agent: "t", state: "working" });
  const reported = await call("pane.get", { pane_id: shellPane });
  check("C-493·C-166 report_agent sets a shell pane to working", report.result?.type === "ok" && reported.result?.pane?.agent_status === "working" && reported.result?.pane?.agent === "t", `${reported.result?.pane?.agent} ${reported.result?.pane?.agent_status}`);
  const list = await call("agent.list", {});
  check("C-123 two panes in agent.list", list.result?.agents?.length === 2, String(list.result?.agents?.length));
  const release = await call("pane.release_agent", { pane_id: shellPane, source: "custom:t", agent: "t" });
  const released = await call("pane.get", { pane_id: shellPane });
  check("pane.release_agent releases the report", release.result?.type === "ok" && released.result?.pane?.agent === undefined && released.result?.pane?.agent_status === "unknown", `${released.result?.pane?.agent} ${released.result?.pane?.agent_status}`);

  await call("agent.send_keys", { target: "fake1", keys: ["ctrl+c"] });
  const exited = await call("agent.wait", { target: "fake1", timeout_ms: 15000 });
  await sleep(4000);
  const afterExit = await call("pane.get", { pane_id: pane });
  const releasedEvent = events.find((e) => e.event === "pane_agent_detected" && e.data?.pane_id === pane && e.data?.released === true);
  check("C-497 when the agent ends, the name goes away and the pane is a shell", afterExit.result?.pane?.agent === undefined && (await call("agent.get", { target: "fake1" })).error?.code === "agent_not_found", `${JSON.stringify(exited.error ?? exited.result?.agent?.agent_status)} agent=${afterExit.result?.pane?.agent}`);
  check("released event of pane_agent_detected", !!releasedEvent, JSON.stringify(releasedEvent?.data));

  const renamedHook = await call("pane.report_agent_session", { pane_id: pane, source: "handler:claude", agent: "claude", seq: Date.now() * 1000000, agent_session_id: "22222222-2222-3333-4444-555555555555", session_start_source: "clear" });
  const afterRenamed = await call("pane.get", { pane_id: pane });
  check("a hook with the source handler:claude counts as the official Claude session report", renamedHook.result?.type === "ok" && afterRenamed.result?.pane?.agent_session?.value === "22222222-2222-3333-4444-555555555555" && afterRenamed.result?.pane?.agent_session?.source === "herdr:claude", JSON.stringify(afterRenamed.result?.pane?.agent_session));
  const manifests = await call("server.agent_manifests", {});
  check("C-093 22 server.agent_manifests", manifests.result?.manifests?.length === 22 && manifests.result.manifests.find((m) => m.agent === "claude")?.active_version === "2026.10.11.1", String(manifests.result?.manifests?.length));
  const update = await call("server.update_agent_manifests", {});
  check("C-011 no remote catalog by default", update.error?.code === "agent_manifest_update_unavailable", update.error?.code);
  const integrations = await call("integration.list", {});
  check("C-176 17 in integration.list", integrations.result?.integrations?.length === 17, String(integrations.result?.integrations?.length));
} finally {
  sub.destroy();
  statusSub?.destroy();
  await call("server.stop", {}).catch(() => undefined);
  await sleep(300);
  if (daemon.exitCode === null) daemon.kill("SIGTERM");
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed === 0 ? 0 : 1);
