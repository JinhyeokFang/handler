import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { guardedShared } from "./test-env.mjs";
import { ownHome } from "./own-home.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const guardRoot = join(root, ".tmp") + "/";
const base = join(root, ".tmp", "smoke", "perm2");
rmSync(base, { recursive: true, force: true });
const home = join(base, "home");
const cfg = join(base, "cfg");
const work = join(base, "work");
for (const d of [home, cfg, work]) mkdirSync(d, { recursive: true });
for (const key of Object.keys(process.env)) if (key.startsWith("HERDR_") || key.startsWith("CLAUDE") || key === "CLAUDECODE" || /^HANDLER?_/.test(key)) delete process.env[key];
ownHome(home);
process.env.HANDLER_CONFIG_DIR = cfg;
const { requestOnce, ensureDaemon, apiSocketPath, daemonPidPath, sessionPath } = await guardedShared();
if (!apiSocketPath().startsWith(guardRoot) || !sessionPath().startsWith(guardRoot)) {
  console.error("stop: socket or session outside .tmp");
  process.exit(2);
}
const log = (label, value) => console.log(`${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
let wrong = 0;
const check = (label, ok, detail) => {
  if (!ok) wrong += 1;
  log(`${ok ? "ok" : "FAIL"} ${label}`, detail);
};
const realSource = process.argv[2];
const projectDir = join(home, ".claude", "projects", work.replace(/[^A-Za-z0-9]/g, "-"));
mkdirSync(projectDir, { recursive: true });
const copiedId = "11111111-2222-4333-8444-555555555555";
const sample = [
  { type: "permission-mode", permissionMode: "auto", sessionId: copiedId },
  { type: "user", uuid: "aaaaaaaa-0000-4000-8000-000000000001", parentUuid: null, sessionId: copiedId, cwd: work, timestamp: new Date().toISOString(), permissionMode: "auto", message: { role: "user", content: "hi" } },
  { type: "assistant", uuid: "aaaaaaaa-0000-4000-8000-000000000002", parentUuid: "aaaaaaaa-0000-4000-8000-000000000001", sessionId: copiedId, cwd: work, timestamp: new Date().toISOString(), message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content: [{ type: "text", text: "hello" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } },
];
const lines = realSource ? readFileSync(realSource, "utf8").split("\n").filter(Boolean) : sample.map((entry) => JSON.stringify(entry));
const cut = lines.findIndex((l) => l.includes('"permissionMode":"default"'));
const beforeRestart = cut < 0 ? lines : lines.slice(0, cut);
const rewritten = beforeRestart.map((l) => {
  try {
    const o = JSON.parse(l);
    if (o.sessionId) o.sessionId = copiedId;
    if (o.cwd) o.cwd = work;
    return JSON.stringify(o);
  } catch {
    return null;
  }
}).filter(Boolean);
writeFileSync(join(projectDir, `${copiedId}.jsonl`), rewritten.join("\n") + "\n");
const modeLines = rewritten.filter((l) => l.includes('"permissionMode":"')).map((l) => JSON.parse(l)).filter((o) => o.type === "user" || o.type === "permission-mode");
log("copied transcript", { lines: rewritten.length, permissionModeTypeLines: rewritten.filter((l) => l.includes('"type":"permission-mode"')).length, lastUserMode: modeLines.at(-1)?.permissionMode });

async function trustAndWait(paneId) {
  for (let i = 0; i < 80; i++) {
    const st = (await requestOnce("agent.ui.history", { pane_id: paneId })).state;
    if (st.trust_required) await requestOnce("agent.ui.trust", { pane_id: paneId, accept: true }).catch(() => null);
    else if (["idle", "working", "exited"].includes(st.status)) return st;
    await sleep(250);
  }
  return null;
}
async function stop() {
  await requestOnce("server.stop").catch(() => null);
  for (let i = 0; i < 50 && existsSync(apiSocketPath()); i++) await sleep(100);
  await sleep(500);
}

await ensureDaemon();
await requestOnce("workspace.create", { cwd: work, focus: true });
const hired = (await requestOnce("agent.ui.open", { placement: "tab", cwd: work, focus: false, permission_mode: "auto" })).pane.pane_id;
const st1 = await trustAndWait(hired);
await requestOnce("agent.ui.send", { pane_id: hired, text: "hi" });
await sleep(4000);
const after = (await requestOnce("agent.ui.history", { pane_id: hired })).state.permission_mode;
check("a pane opened in auto is in auto", st1?.permission_mode === "auto" && after === "auto", { mode: st1?.permission_mode, after });
await stop();

const session = JSON.parse(readFileSync(sessionPath(), "utf8"));
const argvs = [];
const walk = (o) => {
  if (Array.isArray(o)) return o.forEach(walk);
  if (!o || typeof o !== "object") return;
  if (o.handler_kind === "agent" && o.agent_resume?.argv) argvs.push(o.agent_resume.argv);
  Object.values(o).forEach(walk);
};
walk(session);
log("saved argv of new auto pane", argvs);

await ensureDaemon();
const snap = (await requestOnce("session.snapshot")).snapshot;
for (const p of snap.panes.filter((x) => x.kind === "agent")) {
  const mode = (await trustAndWait(p.pane_id))?.permission_mode;
  check("it is in auto after the daemon restarts", mode === "auto", mode);
}
const copied = (await requestOnce("agent.ui.open", { placement: "tab", cwd: work, focus: false, resume: copiedId })).pane.pane_id;
const copiedMode = (await trustAndWait(copied))?.permission_mode;
check("a session resumed without a permission mode follows auto in its transcript", copiedMode === "auto", copiedMode);
const pid = Number(readFileSync(daemonPidPath(), "utf8").trim());
await stop();
log("stopped daemon", pid);
process.exit(wrong > 0 ? 1 : 0);
