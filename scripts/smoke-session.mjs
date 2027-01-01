import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { configDir, daemonPidPath, ensureDaemon, requestOnce, sessionPath } from "@handler/shared";
import { testEnv } from "./test-env.mjs";
const testenv = await testEnv("smoke-session", { fresh: false, freshHome: false });

const results = [];
const check = (id, label, ok, detail = "") => {
  results.push({ id, label, ok, detail });
  console.log(`${ok ? "ok" : "FAIL"} ${id} ${label}${detail ? ` — ${detail}` : ""}`);
};
const dir = configDir();
const temp = realpathSync(tmpdir());
const workA = join(temp, "handler-sess-a");
const workGone = join(temp, "handler-sess-gone");

async function waitText(paneId, needle, source = "recent") {
  for (let i = 0; i < 50; i++) {
    const { read } = await requestOnce("pane.read", { pane_id: paneId, source, lines: 200 });
    if (read.text.includes(needle)) return true;
    await sleep(150);
  }
  return false;
}

async function stopDaemon() {
  const pid = Number(readFileSync(daemonPidPath(), "utf8"));
  await requestOnce("server.stop").catch(() => undefined);
  for (let i = 0; i < 50; i++) {
    try {
      process.kill(pid, 0);
      await sleep(100);
    } catch {
      return;
    }
  }
  throw new Error("daemon did not stop");
}

function snapshotFiles() {
  const d = join(dir, "session-snapshots");
  return existsSync(d) ? readdirSync(d).filter((n) => n.endsWith(".json")).sort() : [];
}

rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "config.toml"), "[experimental]\npane_history = true\n");
rmSync(workA, { recursive: true, force: true });
rmSync(workGone, { recursive: true, force: true });
mkdirSync(workA, { recursive: true });
mkdirSync(workGone, { recursive: true });

await ensureDaemon();
const created = await requestOnce("workspace.create", { cwd: workA, label: "작업A", focus: true });
const wsId = created.workspace.workspace_id;
const firstPane = created.root_pane.pane_id;
const split = await requestOnce("pane.split", { target_pane_id: firstPane, direction: "right", focus: false, cwd: workGone });
const gonePane = split.pane.pane_id;
const tab2 = await requestOnce("tab.create", { workspace_id: wsId, label: "둘째", cwd: workA, focus: false });
await requestOnce("pane.send_input", { pane_id: firstPane, text: "echo HISTORY-$((6*7))", keys: ["Enter"] });
await waitText(firstPane, "HISTORY-42");
await requestOnce("pane.focus", { pane_id: firstPane });
await sleep(1500);
const before = (await requestOnce("session.snapshot")).snapshot;

const pid = Number(readFileSync(daemonPidPath(), "utf8"));
process.kill(pid, "SIGHUP");
await sleep(500);
let aliveAfterHup = true;
try {
  process.kill(pid, 0);
  await requestOnce("ping");
} catch {
  aliveAfterHup = false;
}
check("C-488", "SIGHUP 을 받아도 데몬이 계속 돈다", aliveAfterHup, `pid ${pid}`);

await stopDaemon();
const saved = JSON.parse(readFileSync(sessionPath(), "utf8"));
check("C-483a", "session.json 이 herdr version 3 형식이다", saved.version === 3 && Array.isArray(saved.workspaces) && "public_pane_numbers" in saved.workspaces.find((w) => w.id === wsId), `version ${saved.version}`);
rmSync(workGone, { recursive: true, force: true });

await ensureDaemon();
const after = (await requestOnce("session.snapshot")).snapshot;
const pick = (s) => ({
  ws: s.workspaces.map((w) => [w.workspace_id, w.label, w.tab_count]),
  tabs: s.tabs.map((t) => [t.tab_id, t.label]),
  panes: s.panes.map((p) => [p.pane_id, p.cwd]),
  layouts: s.layouts.map((l) => [l.tab_id, l.panes.map((p) => p.pane_id), l.splits.map((x) => [x.direction, x.ratio])]),
  focus: [s.focused_workspace_id, s.focused_tab_id, s.focused_pane_id],
});
const b = pick(before);
const a = pick(after);
check("C-483", "재시작 뒤 워크스페이스·탭·칸·폴더·배치·포커스·이름이 같다", JSON.stringify(a) === JSON.stringify(b), JSON.stringify(a) === JSON.stringify(b) ? "" : `전 ${JSON.stringify(b)} / 뒤 ${JSON.stringify(a)}`);
const gone = after.panes.find((p) => p.pane_id === gonePane);
check("C-483b", "폴더가 없는 칸은 지우지 않고 오류로 남긴다", Boolean(gone && gone.restore_error), gone?.restore_error ?? "칸 없음");
check("C-487", "pane_history 가 켜지면 재시작 뒤 칸에 이전 화면이 보인다", await waitText(firstPane, "HISTORY-42"));
check("C-483c", "재시작 뒤 탭 이름 「둘째」가 남는다", after.tabs.some((t) => t.tab_id === tab2.tab.tab_id && t.label === "둘째"));

const snapsBefore = snapshotFiles();
const latest = snapsBefore[snapsBefore.length - 1];
if (latest) {
  const old = new Date(Date.now() - 16 * 60 * 1000);
  utimesSync(join(dir, "session-snapshots", latest), old, old);
}
await requestOnce("workspace.create", { cwd: workA, label: "스냅샷시험1" });
await sleep(1500);
const snapsMid = snapshotFiles();
await requestOnce("workspace.create", { cwd: workA, label: "스냅샷시험2" });
await sleep(1500);
const snapsAfter = snapshotFiles();
check(
  "C-486",
  "15분이 지난 뒤 배치를 바꾸면 스냅샷이 하나 늘고, 15분 안에 다시 바꾸면 늘지 않는다",
  snapsMid.length === snapsBefore.length + 1 && snapsAfter.length === snapsMid.length,
  `처음 ${snapsBefore.length}개 → 15분 뒤 변경 ${snapsMid.length}개 → 바로 다시 변경 ${snapsAfter.length}개`,
);

await stopDaemon();
writeFileSync(sessionPath(), "{ broken json");
await ensureDaemon();
const empty = (await requestOnce("session.snapshot")).snapshot;
await requestOnce("workspace.create", { cwd: workA, label: "백업시험" });
await sleep(1500);
const backupDir = join(dir, "session-backups");
const backups = existsSync(backupDir) ? readdirSync(backupDir) : [];
const backupHasOriginal = backups.some((n) => readFileSync(join(backupDir, n), "utf8") === "{ broken json");
check("C-485", "읽지 못한 session.json 원본을 session-backups 에 보관한다", empty.workspaces.length === 0 && backupHasOriginal, `백업 ${backups.length}개: ${backups.join(", ")}`);

await stopDaemon();
rmSync(workA, { recursive: true, force: true });
console.log(JSON.stringify(results));
execFileSync("ls", ["-la", dir], { stdio: "inherit" });
