import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

const { values: given } = parseArgs({ options: { current: { type: "string" }, name: { type: "string" }, deb: { type: "string" } } });
const LIMIT_MS = 4 * 60_000;
const windows = process.platform === "win32";
const program = join(given.current, windows ? "Handler.exe" : "handler-start");
const inside = (folder, ...rest) => join(folder, "resources", "app", ...rest);
const shots = resolve("out", "ci");
mkdirSync(shots, { recursive: true });
let wrong = 0;
const check = (label, ok, detail = "") => {
  if (!ok) wrong += 1;
  console.log(`${ok ? "ok" : "FAILED"}  ${label}${detail ? `  ${detail}` : ""}`);
};
setTimeout(() => {
  console.log(`FAILED  ${given.name} update took longer than ${LIMIT_MS / 60_000} minutes`);
  process.exit(1);
}, LIMIT_MS).unref();

const env = { ...process.env, HANDLER_UI_LANGUAGE: "en" };
const asNode = { ...env, ELECTRON_RUN_AS_NODE: "1" };
const electron = (folder) => join(folder, windows ? "Handler.exe" : "handler-app");
function cli(...args) {
  const { status, stdout, stderr } = spawnSync(electron(given.current), [inside(given.current, "dist", "cli.js"), ...args], { encoding: "utf8", env: asNode, timeout: 60_000 });
  return { status, text: `${stdout ?? ""}${stderr ?? ""}`.trim() };
}
async function until(read, seconds = 60) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(500)) {
    const found = await read();
    if (found) return found;
  }
  return null;
}

function windowPids() {
  if (windows) {
    const said = execFileSync("powershell.exe", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process -Filter \"Name='Handler.exe'\" | Where-Object { $_.CommandLine -notmatch '--type=' -and $_.CommandLine -notmatch '\\.js' } | ForEach-Object { $_.ProcessId }"], { encoding: "utf8" });
    return said.split(/\s+/).filter(Boolean).map(Number);
  }
  return execFileSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" }).split("\n").filter((line) => /\/handler-app( |$)/.test(line) && !/--type=|\.js/.test(line)).map((line) => Number(line.trim().split(" ")[0]));
}

const shot = (name) => cli("app", "shot", join(shots, `${given.name}-update-${name}.png`)).status === 0;
const daemonBuild = () => JSON.parse(cli("status", "--json").text || "{}");
mkdirSync(env.HANDLER_CONFIG_DIR, { recursive: true });
writeFileSync(join(env.HANDLER_CONFIG_DIR, "config.toml"), "onboarding = false\n");

spawn(program, [], { env, detached: true, stdio: "ignore" }).unref();
check("the app opens its window through the daemon", Boolean(await until(() => shot("before"))));
const before = windowPids();
check("one window process", before.length === 1, before.join(" "));
const pane = JSON.parse(cli("pane", "list").text).result.panes[0].pane_id;
cli("pane", "run", pane, windows ? '$n=0; while ($true) { $n++; "tick-$n"; Start-Sleep 1 }' : "n=0; while :; do n=$((n+1)); echo tick-$n; sleep 1; done");
const tick = () => Math.max(0, ...[...cli("pane", "read", pane, "--source", "recent", "--lines", "40").text.matchAll(/tick-(\d+)/g)].map(([, count]) => Number(count)));
check("a command keeps running in the pane", Boolean(await until(() => tick() > 2)), `tick-${tick()}`);

if (given.deb) {
  const installed = spawnSync("sudo", ["apt-get", "install", "-y", "-qq", "--no-install-recommends", resolve(given.deb)], { encoding: "utf8", timeout: 120_000 });
  check("apt installs the next version while the app runs", installed.status === 0, installed.status === 0 ? "" : `${installed.stdout}${installed.stderr}`.trim());
} else installNext();

function installNext() {
  const old = realpathSync(given.current);
  const next = `${old}.next`;
  cpSync(old, next, { recursive: true, verbatimSymlinks: true });
  const build = JSON.parse(readFileSync(inside(next, "build.json"), "utf8"));
  writeFileSync(inside(next, "build.json"), JSON.stringify({ ...build, build: "0123456789ab" }));
  for (const name of ["main.js", "daemon.js"]) appendFileSync(inside(next, "dist", name), "\n;\n");
  const installed = spawnSync(electron(next), [inside(next, "dist", "setup.js"), "install", "--from", next, "--start"], { env: asNode, encoding: "utf8", timeout: 120_000 });
  check("the next version installs while the app runs", installed.status === 0, `${installed.stdout}${installed.stderr}`.trim());
  check("current points at the next version", realpathSync(given.current) === join(dirname(old), `${build.version}-0123456789ab`), realpathSync(given.current));
  check("the old version stays in case it is needed", existsSync(old));
}

const after = await until(() => {
  const pids = windowPids();
  return pids.length === 1 && !before.includes(pids[0]) ? pids : null;
});
check("the window moved to the next version", after !== null, (after ?? windowPids()).join(" "));
check("the new window draws", Boolean(await until(() => shot("after"))));
const seen = tick();
check("the command went on through the update", seen > 3 && Boolean(await until(() => tick() > seen + 2, 20)), `tick-${seen} → tick-${tick()}`);
console.log(JSON.stringify(daemonBuild()).slice(0, 300));
for (const pid of windowPids()) process.kill(pid);
console.log(wrong === 0 ? `${given.name} update: all good` : `${given.name} update: ${wrong} wrong`);
process.exit(wrong === 0 ? 0 : 1);
