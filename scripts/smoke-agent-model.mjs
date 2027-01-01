import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { guardedShared } from "./test-env.mjs";
import { environments, ownHome } from "./own-home.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const guardRoot = join(root, ".tmp") + "/";
const base = join(root, ".tmp", "smoke", "model");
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
mkdirSync(join(home, ".claude"), { recursive: true });
writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ model: "claude-opus-5-6" }));
const projectDir = join(home, ".claude", "projects", work.replace(/[^A-Za-z0-9]/g, "-"));
mkdirSync(projectDir, { recursive: true });
const sid = randomUUID();
const uuid = randomUUID();
writeFileSync(join(projectDir, `${sid}.jsonl`), JSON.stringify({ type: "user", uuid, parentUuid: null, sessionId: sid, cwd: work, timestamp: new Date().toISOString(), message: { role: "user", content: "hi" } }) + "\n");

async function trustAndWait(paneId) {
  for (let i = 0; i < 80; i++) {
    const st = (await requestOnce("agent.ui.history", { pane_id: paneId })).state;
    if (st.trust_required) await requestOnce("agent.ui.trust", { pane_id: paneId, accept: true }).catch(() => null);
    else if (["idle", "working", "exited"].includes(st.status)) return st;
    await sleep(250);
  }
  return null;
}
function claudeModels() {
  const rows = environments().map(([, line]) => line.trim()).filter(Boolean);
  return rows.filter((r) => r.includes(` HOME=${home} `) && r.includes(" HANDLER_PANE_ID=") && /claude/.test(r.split(/\s+/)[1])).map((r) => {
    const m = r.match(/--model (\S+)/);
    return m ? m[1] : "(no --model)";
  });
}

await ensureDaemon();
let daemonPid = Number(readFileSync(daemonPidPath(), "utf8").trim());
await requestOnce("workspace.create", { cwd: work, focus: true });
const fresh = (await requestOnce("agent.ui.open", { placement: "tab", cwd: work, focus: false })).pane.pane_id;
const resumed = (await requestOnce("agent.ui.open", { placement: "tab", cwd: work, focus: false, resume: sid })).pane.pane_id;
const sFresh = await trustAndWait(fresh);
const sResumed = await trustAndWait(resumed);
const flags = claudeModels();
check("claude of new and resumed panes gets no --model", flags.length === 2 && flags.every((f) => f === "(no --model)"), { model: sFresh?.model, flags });
log("resumed pane", { model: sResumed?.model });
await requestOnce("server.stop").catch(() => null);
for (let i = 0; i < 50 && existsSync(apiSocketPath()); i++) await sleep(100);
await sleep(500);

const session = JSON.parse(readFileSync(sessionPath(), "utf8"));
let pinned = 0;
const walk = (o) => {
  if (Array.isArray(o)) return o.forEach(walk);
  if (!o || typeof o !== "object") return;
  if (o.handler_kind === "agent" && o.agent_resume?.argv) {
    log("saved argv after fix", o.agent_resume.argv);
    o.agent_resume.argv = [...o.agent_resume.argv.filter((a, i, all) => a !== "--model" && all[i - 1] !== "--model"), "--model", "claude-opus-5-5"];
    pinned++;
  }
  Object.values(o).forEach(walk);
};
walk(session);
writeFileSync(sessionPath(), JSON.stringify(session));
log("legacy --model claude-opus-5-5 written into panes", pinned);

await ensureDaemon();
daemonPid = Number(readFileSync(daemonPidPath(), "utf8").trim());
const snap = (await requestOnce("session.snapshot")).snapshot;
const agents = snap.panes.filter((p) => p.kind === "agent").map((p) => p.pane_id);
for (const id of agents) {
  await trustAndWait(id);
  await requestOnce("agent.ui.send", { pane_id: id, text: "hi" });
  let initModel = null;
  for (let i = 0; i < 80 && !initModel; i++) {
    const h = await requestOnce("agent.ui.history", { pane_id: id });
    initModel = h.messages.map((m) => m.message).filter((m) => m?.type === "system" && m?.subtype === "init").map((m) => m.model).at(-1) ?? null;
    if (!initModel) await sleep(250);
  }
  check("a reopened pane uses the new model in the settings", initModel === "claude-opus-5-6", { pane: id, initModel });
}
await sleep(1000);
const restoredFlags = claudeModels();
check("claude of a reopened pane doesn't get the old --model", restoredFlags.length === agents.length && restoredFlags.every((f) => f === "(no --model)"), restoredFlags);
await requestOnce("server.stop").catch(() => null);
log("stopped daemon", daemonPid);
process.exit(wrong > 0 ? 1 : 0);
