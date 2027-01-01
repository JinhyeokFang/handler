import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { inside } from "./test-env.mjs";
import { ownHome } from "./own-home.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const testDir = join(repo, ".tmp/dev-ui-cli");
const home = join(testDir, "home");
const cli = join(repo, "packages/cli/dist/main.js");
const env = {};
for (const [key, value] of Object.entries(process.env)) {
  if (/^HANDLER?_/.test(key) || key.startsWith("HERDR_") || key.startsWith("CLAUDE")) continue;
  env[key] = value;
}
env.HANDLER_CONFIG_DIR = testDir;
ownHome(home, env);
const socket = join(testDir, "handler.sock");
if (!inside(testDir) || !inside(home)) {
  console.error(`refusing to run: ${testDir} or ${home} is outside .tmp`);
  process.exit(2);
}

const check = spawnSync(process.execPath, ["--input-type=module", "-e", 'const m = await import("@handler/shared"); console.log(m.apiSocketPath())'], { cwd: repo, env, encoding: "utf8" });
const resolved = check.stdout.trim();
if (resolved !== socket) {
  console.error(`refusing to run: socket resolves to ${resolved}, expected ${socket}`);
  process.exit(1);
}

rmSync(testDir, { recursive: true, force: true });
mkdirSync(home, { recursive: true });
const run = (...args) => {
  const r = spawnSync(process.execPath, [cli, ...args], { cwd: repo, env, encoding: "utf8" });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
const server = spawn(process.execPath, [cli, "server"], { cwd: repo, env, stdio: "ignore" });
for (let i = 0; i < 50 && !existsSync(socket); i++) await sleep(200);
if (!existsSync(socket)) {
  console.error("test daemon did not start");
  server.kill();
  process.exit(1);
}
const results = [];
const record = (id, ok, detail) => {
  results.push({ id, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${id} — ${detail}`);
};
try {
  const created = run("workspace", "create", "--label=n06-ws", "--cwd=/tmp", "--no-focus");
  const ws = JSON.parse(created.out).result.workspace;
  const tab = run("tab", "create", `--workspace=${ws.workspace_id}`, "--label=n06=tab");
  const tabInfo = JSON.parse(tab.out).result;
  const tabLabel = tabInfo.tab?.label ?? tabInfo.tab_info?.label;
  const flagValue = run("workspace", "create", "--focus=yes");
  record("N-06 --opt=value", created.code === 0 && ws.label === "n06-ws" && tab.code === 0 && tabLabel === "n06=tab", `workspace create --label=n06-ws --cwd=/tmp → ${ws.label}, tab create --workspace=${ws.workspace_id} --label=n06=tab → ${tabLabel}`);
  record("N-06 =value on an option that takes none", flagValue.code !== 0, `workspace create --focus=yes → code ${flagValue.code} ${flagValue.err.slice(0, 80)}`);
  const closeGroup = run("workspace", "close", "--group", ws.workspace_id);
  const list = run("workspace", "list");
  record("N-06 close --group <ID>", closeGroup.code === 0 && !list.out.includes("n06-ws"), `workspace close --group ${ws.workspace_id} → code ${closeGroup.code}, 목록에 남음 ${list.out.includes("n06-ws")}`);
  const bad = run("workspace", "close", "--group");
  record("N-06 close with only --group", bad.code === 2, `workspace close --group → code ${bad.code} ${bad.err.slice(0, 60)}`);
} finally {
  run("server", "stop");
  await sleep(500);
  if (server.exitCode === null) server.kill();
}
console.log(`cli: ${results.filter((r) => r.ok).length}/${results.length} ok`);
