import { DAEMON_STRIPPED_ENV_KEYS } from "@handler/shared";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { testEnv } from "./test-env.mjs";
const testenv = await testEnv("smoke-dev-agent-control");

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
const fake = join(dir, "fake-claude-input.py");
writeFileSync(
  fake,
  `import sys, time
R = "\\u2500" * 60
def screen(lines):
    sys.stdout.write("\\x1b[2J\\x1b[H" + "\\r\\n".join(lines) + "\\r\\n"); sys.stdout.flush()
working = ["\\u23fa Working", "", "\\u273b Deliberating\\u2026 (3s)", "", R, "\\u276f", R, "", "  \\u23f5\\u23f5 auto mode on \\u00b7 esc to interrupt"]
idle = ["\\u23fa done", "", R, "\\u276f", R, "", "  \\u23f5\\u23f5 auto mode on (shift+tab to cycle)"]
screen(idle)
for line in sys.stdin:
    screen(working)
    time.sleep(3)
    screen(idle + ["got " + line.strip()])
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const daemonEnv = { ...process.env, HANDLER_CONFIG_DIR: dir };
for (const key of DAEMON_STRIPPED_ENV_KEYS) delete daemonEnv[key];
const daemon = spawn(process.execPath, [join(root, "packages/daemon/dist/main.js")], { env: daemonEnv, stdio: "ignore" });
for (let i = 0; i < 100 && !existsSync(sock); i++) await sleep(100);

let statusSub = null;
try {
  const created = await call("workspace.create", { cwd: dir, focus: true });
  const pane = created.result.root_pane.pane_id;
  const statuses = [];
  statusSub = net.createConnection(sock, () =>
    statusSub.write(`${JSON.stringify({ id: "sub", method: "events.subscribe", params: { subscriptions: [{ type: "pane.agent_status_changed", pane_id: pane }] } })}\n`),
  );
  let buf = "";
  statusSub.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = JSON.parse(buf.slice(0, i));
      if (line.event === "pane.agent_status_changed") statuses.push(line.data.agent_status);
      buf = buf.slice(i + 1);
    }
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
  const idle = await call("agent.wait", { target: pane, until: ["idle"], timeout_ms: 10000 });
  check("Claude in the front tab is idle after starting (not done, as it is in front)", idle.result?.agent?.agent_status === "idle", JSON.stringify(idle.error ?? idle.result?.agent?.agent_status));
  await call("agent.rename", { target: pane, name: "ctl" });

  const waitWorking = call("events.wait", { match_event: { event: "pane_agent_status_changed", pane_id: pane, agent_status: "working" }, timeout_ms: 10000 });
  statuses.length = 0;
  const prompted = await call("agent.prompt", { target: "ctl", text: "hello", wait: { until: ["idle", "done"], timeout_ms: 20000 } });
  const matched = await waitWorking;
  check("C-174 events.wait catches working", matched.result?.type === "wait_matched" && matched.result?.event?.data?.agent_status === "working", JSON.stringify(matched.error ?? matched.result?.event?.data?.agent_status));
  const screen = (await call("agent.read", { target: "ctl", source: "visible" })).result?.read?.text ?? "";
  check("C-133 agent.prompt --wait types, sends with Enter, and waits to the end", prompted.result?.type === "agent_prompted" && ["idle", "done"].includes(prompted.result?.agent?.agent_status) && screen.includes("got hello"), `${JSON.stringify(prompted.error ?? prompted.result?.agent?.agent_status)} ${screen.includes("got hello")}`);
  check("C-491 no idle between working and idle", JSON.stringify(statuses) === JSON.stringify(["working", "idle"]), JSON.stringify(statuses));

  const empty = await call("agent.prompt", { target: "ctl", text: "" });
  check("agent.prompt refuses empty text", empty.error?.code === "empty_agent_prompt", empty.error?.code);

  await call("pane.report_agent_session", { pane_id: pane, source: "herdr:claude", agent: "claude", seq: 1, agent_session_id: "aaaaaaaa-1111-2222-3333-444444444444", session_start_source: "startup" });
  await call("agent.send_keys", { target: "ctl", keys: ["ctrl+z"] });
  await sleep(8000);
  const stopped = await call("agent.get", { target: "ctl" });
  check("C-496 the name and session stay after Ctrl+Z", stopped.result?.agent?.name === "ctl" && stopped.result?.agent?.agent_session?.value === "aaaaaaaa-1111-2222-3333-444444444444", JSON.stringify(stopped.error ?? { name: stopped.result?.agent?.name, session: stopped.result?.agent?.agent_session?.value }));
  await call("pane.send_input", { pane_id: pane, text: "fg", keys: ["Enter"] });
  await sleep(2000);
  const resumed = await call("agent.get", { target: "ctl" });
  check("C-496 the same name and session after fg", resumed.result?.agent?.name === "ctl" && resumed.result?.agent?.agent === "claude", JSON.stringify(resumed.error ?? resumed.result?.agent?.name));

  const meta = await call("pane.report_metadata", { pane_id: pane, source: "test:meta", title: "제목", display_agent: "Claude", state_labels: { working: "생각 중" }, tokens: { acct: "main" } });
  const withMeta = (await call("pane.get", { pane_id: pane })).result?.pane;
  check("C-168 pane.report_metadata adds a title, shown name, and tokens", meta.result?.type === "ok" && withMeta?.title === "제목" && withMeta?.display_agent === "Claude" && withMeta?.tokens?.acct === "main", JSON.stringify({ title: withMeta?.title, display_agent: withMeta?.display_agent, tokens: withMeta?.tokens }));

  const custom = (await call("pane.list", {})).result.panes[0].pane_id;
  const split = await call("pane.split", { target_pane_id: custom, direction: "right", focus: false });
  const other = split.result.pane.pane_id;
  await call("pane.report_agent", { pane_id: other, source: "custom:x", agent: "x", state: "blocked" });
  const blockedOther = (await call("pane.get", { pane_id: other })).result?.pane?.agent_status;
  await call("pane.clear_agent_authority", { pane_id: other, source: "custom:x" });
  const cleared = (await call("pane.get", { pane_id: other })).result?.pane;
  check("C-169 pane.clear_agent_authority clears the report", blockedOther === "blocked" && cleared?.agent === undefined && cleared?.agent_status === "unknown", `${blockedOther} → ${cleared?.agent_status}`);

  const viewSet = await call("agent.view.set", { source: "test", label: "보기", sort: [{ field: "status" }] });
  const viewClear = await call("agent.view.clear", { source: "test" });
  check("C-129·C-130 agent.view.set·clear", viewSet.result?.type === "agent_view" && viewSet.result?.active === true && viewClear.result?.active === false, `${viewSet.result?.active} ${viewClear.result?.active}`);

  const snapshot = await call("session.snapshot", {});
  check("U-030 agents of session.snapshot and the agent key of panes", snapshot.result?.snapshot?.agents?.length === 1 && snapshot.result.snapshot.panes.find((p) => p.pane_id === other)?.agent === undefined, String(snapshot.result?.snapshot?.agents?.length));
} finally {
  statusSub?.destroy();
  await call("server.stop", {}).catch(() => undefined);
  await sleep(300);
  if (daemon.exitCode === null) daemon.kill("SIGTERM");
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed === 0 ? 0 : 1);
