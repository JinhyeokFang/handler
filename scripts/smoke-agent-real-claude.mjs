import { DAEMON_STRIPPED_ENV_KEYS } from "@handler/shared";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, mkdirSync, rmSync } from "node:fs";
import net from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = process.argv[2] ?? join(root, ".tmp", "dag");
const work = process.argv[3] ?? join(root, ".tmp", "dev-agent-gui");
const stale = join(dir, "daemon.pid");
if (existsSync(stale)) {
  try {
    process.kill(Number(readFileSync(stale, "utf8").trim()), "SIGTERM");
  } catch {}
}
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
mkdirSync(work, { recursive: true });
const sock = join(dir, "handler.sock");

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
const env = { ...process.env, HANDLER_CONFIG_DIR: dir };
for (const key of DAEMON_STRIPPED_ENV_KEYS) delete env[key];
const daemon = spawn(process.execPath, [join(root, "packages/daemon/dist/main.js")], { env, stdio: "ignore" });
for (let i = 0; i < 100 && !existsSync(sock); i++) await sleep(100);

const cli = (...args) => {
  const out = spawnSync(process.execPath, [join(root, "packages/cli/dist/main.js"), ...args], { env, encoding: "utf8", timeout: 180000 });
  return { status: out.status, stdout: out.stdout.trim(), stderr: out.stderr.trim() };
};

async function shellReady(pane) {
  for (let i = 0; i < 100; i++) {
    if (((await call("pane.read", { pane_id: pane, source: "visible" })).result?.read?.text ?? "").trim().length > 0) break;
    await sleep(100);
  }
  await sleep(1500);
}

try {
  const created = await call("workspace.create", { cwd: work, focus: true });
  const pane = created.result.root_pane.pane_id;
  await shellReady(pane);

  const sid = randomUUID();
  const started = await call("agent.start", { kind: "claude", name: "gui1", pane_id: pane, timeout_ms: 90000, args: ["--model", "haiku", "--session-id", sid, "--permission-mode", "default", "ok 라고만 답해"] });
  check("agent.start returns right away with launch_pending like herdr", started.result?.type === "agent_started" && started.result?.agent?.launch_pending === true, JSON.stringify(started.error ?? started.result?.argv));
  let ready = null;
  for (let i = 0; i < 900; i++) {
    const got = (await call("agent.get", { target: "gui1" })).result?.agent;
    if (got && ["idle", "done"].includes(got.agent_status) && got.interactive_ready === true) {
      ready = got;
      break;
    }
    await sleep(100);
  }
  check("interactive_ready comes 3 seconds after the first instruction ends", !!ready && ready.agent_session?.value === sid, JSON.stringify(ready && { status: ready.agent_status, session: ready.agent_session?.value === sid }));

  const prompted = await call("agent.prompt", { target: "gui1", text: "1+1 은? 숫자만 답해", wait: { until: ["idle", "done"], timeout_ms: 90000 } });
  check("C-133 prompt --wait on a ready GUI pane", prompted.result?.type === "agent_prompted" && ["idle", "done"].includes(prompted.result?.agent?.agent_status), JSON.stringify(prompted.error ?? prompted.result?.agent?.agent_status));

  const idleExplain = (await call("agent.explain", { target: "gui1" })).result?.explain;
  check("C-126 explain on a GUI pane has the source sdk", idleExplain?.manifest_source === "sdk" && idleExplain?.screen_detection_skipped === true && typeof idleExplain?.matched_rule?.id === "string", `${idleExplain?.manifest_source} ${idleExplain?.matched_rule?.id} ${idleExplain?.sdk_state}`);

  await call("agent.prompt", { target: "gui1", text: "Bash 도구로 touch smoke-dev-agent-gui.txt 를 실행해" });
  const blocked = await call("agent.wait", { target: "gui1", until: ["blocked"], timeout_ms: 90000 });
  check("blocked when a permission card appears", blocked.result?.agent?.agent_status === "blocked", JSON.stringify(blocked.error ?? blocked.result?.agent?.agent_status));
  const blockedExplain = (await call("agent.explain", { target: "gui1" })).result?.explain;
  check("C-052 the card is in explain while blocked", blockedExplain?.state === "blocked" && blockedExplain?.visible_blocker === true, `${blockedExplain?.matched_rule?.id} cards=${JSON.stringify(blockedExplain?.cards)}`);
  const refused = await call("agent.prompt", { target: "gui1", text: "이 글은 들어가면 안 됨" });
  const afterRefuse = (await call("agent.read", { target: "gui1", source: "recent", lines: 200 })).result?.read?.text ?? "";
  check("C-046 blocked gives agent_blocked and the text stays out of the conversation", refused.error?.code === "agent_blocked" && !afterRefuse.includes("이 글은 들어가면 안 됨"), `${refused.error?.code} ${afterRefuse.includes("이 글은 들어가면 안 됨")}`);
  await call("agent.send_keys", { target: "gui1", keys: ["enter"] });
  const settled = await call("agent.wait", { target: "gui1", until: ["idle", "done"], timeout_ms: 90000 });
  check("idle again after allowing", ["idle", "done"].includes(settled.result?.agent?.agent_status), JSON.stringify(settled.error ?? settled.result?.agent?.agent_status));

  const tab = await call("tab.create", { workspace_id: created.result.workspace.workspace_id, cwd: work, focus: false });
  const pane2 = tab.result.root_pane.pane_id;
  await shellReady(pane2);
  const cliStart = cli("agent", "start", "gui2", "--kind", "claude", "--pane", pane2, "--timeout", "90000", "--", "--model", "haiku", "--permission-mode", "default");
  check("U-031 CLI agent start prints interactive_ready:true", cliStart.status === 0 && cliStart.stdout.includes('"interactive_ready":true'), `${cliStart.status} ${cliStart.stdout.slice(0, 160)} ${cliStart.stderr.slice(0, 160)}`);
  const cliPrompt = cli("agent", "prompt", "gui2", "2+2 는? 숫자만 답해", "--wait", "--timeout", "90000");
  check("U-008 agent prompt --wait right after CLI agent start", cliPrompt.status === 0 && cliPrompt.stdout.includes('"type":"agent_prompted"'), `${cliPrompt.status} ${cliPrompt.stdout.slice(0, 160)} ${cliPrompt.stderr.slice(0, 160)}`);
} finally {
  await call("server.stop", {}).catch(() => undefined);
  await sleep(500);
  if (daemon.exitCode === null) daemon.kill("SIGTERM");
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed === 0 ? 0 : 1);
