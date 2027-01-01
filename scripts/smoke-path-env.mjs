import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { guardedShared } from "./test-env.mjs";
import { environments, ownHome } from "./own-home.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const base = join(root, ".tmp", "smoke", "pathenv");
const home = join(base, "home");
const cfg = join(base, "cfg");
const finderEnv = ownHome(home, { USER: process.env.USER, LOGNAME: process.env.USER, TMPDIR: process.env.TMPDIR, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HANDLER_CONFIG_DIR: cfg, LANG: "ko_KR.UTF-8" });
if (process.env.SHELL) finderEnv.SHELL = process.env.SHELL;
const claude = [join(userInfo().homedir, ".local", "bin"), ...process.env.PATH.split(":")].map((dir) => join(dir, "claude")).find((path) => existsSync(path) && !path.startsWith(root));
mkdirSync(join(home, ".local", "bin"), { recursive: true });
rmSync(join(home, ".local", "bin", "claude"), { force: true });
if (claude) symlinkSync(claude, join(home, ".local", "bin", "claude"));
for (const key of Object.keys(process.env)) delete process.env[key];
Object.assign(process.env, finderEnv);
const { requestOnce, apiSocketPath } = await guardedShared();
if (!apiSocketPath().startsWith(join(root, ".tmp") + "/")) {
  console.error(`stop: socket ${apiSocketPath()} outside .tmp`);
  process.exit(2);
}
const log = (label, value) => console.log(`${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
let wrong = 0;
const check = (label, ok, detail) => {
  if (!ok) wrong++;
  log(`${ok ? "ok" : "FAIL"} ${label}`, detail ?? "");
};
const shell = existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/bash";
const firstOnly = (path) => [...new Set(path.split(":"))].join(":");
const daemon = spawn(process.execPath, [join(root, "packages", "daemon", "dist", "main.js")], { env: finderEnv, cwd: home, stdio: ["ignore", "ignore", "pipe"], detached: false });
let stderr = "";
daemon.stderr.on("data", (d) => (stderr += d));
for (let i = 0; i < 100 && !existsSync(apiSocketPath()); i++) await sleep(100);
await sleep(500);
const envOf = (pid) => {
  const out = environments().find(([each]) => each === pid)?.[1] ?? "";
  const pick = (k) => (out.match(new RegExp(`(?:^| )${k}=(\\S*)`)) ?? [])[1] ?? null;
  return { PATH: pick("PATH"), PATH_MARKER_RC: pick("PATH_MARKER_RC"), HOME: pick("HOME"), SHELL: pick("SHELL") };
};
log("daemon env", envOf(daemon.pid));
const ws = await requestOnce("workspace.create", { cwd: join(base, "work"), focus: true });
const term = ws.root_pane.pane_id;
await sleep(1500);
await requestOnce("pane.send_input", { pane_id: term, text: "echo $PATH > $HOME/pane-path.txt; command -v node npx claude markercmd > $HOME/pane-which.txt; echo DONE-$((1+1))", keys: ["Enter"] });
for (let i = 0; i < 50; i++) {
  const text = (await requestOnce("pane.read", { pane_id: term, source: "recent", lines: 20 })).read.text;
  if (text.includes("DONE-2")) {
    const panePath = readFileSync(join(home, "pane-path.txt"), "utf8").trim();
    const login = execFileSync(shell, ["-ilc", "echo $PATH"], { env: finderEnv, encoding: "utf8" }).trim();
    const strip = (p) => p.split(":").filter((d) => !d.includes("/packages/daemon/shell/bin") && !d.endsWith("/dist")).join(":");
    check("PATH in a terminal pane has the login shell's order", firstOnly(strip(panePath)) === firstOnly(strip(login)));
    log("terminal pane which", readFileSync(join(home, "pane-which.txt"), "utf8").trim().split("\n"));
    break;
  }
  await sleep(200);
}
const agent = await requestOnce("agent.ui.open", { placement: "tab", cwd: join(base, "work"), focus: false, permission_mode: "default" });
const ap = agent.pane.pane_id;
for (let i = 0; i < 40; i++) {
  const st = (await requestOnce("agent.ui.history", { pane_id: ap })).state;
  if (st.trust_required) {
    await requestOnce("agent.ui.trust", { pane_id: ap, accept: true });
    break;
  }
  await sleep(250);
}
let claudePid = null;
for (let i = 0; i < 60 && !claudePid; i++) {
  const rows = environments().map(([, line]) => line.trim().split(/\s+/));
  const kid = rows.find((r) => r.includes(`HANDLER_PANE_ID=${ap}`) && r.includes(`HOME=${home}`) && /claude/.test(r[1] ?? ""));
  if (kid) claudePid = Number(kid[0]);
  else await sleep(250);
}
const loginPath = execFileSync(shell, ["-ilc", "echo $PATH"], { env: finderEnv, encoding: "utf8" }).trim();
const claudeEnv = claudePid ? envOf(claudePid) : null;
check("PATH in a Claude pane matches the login shell", !!claudeEnv && firstOnly(claudeEnv.PATH ?? "") === firstOnly(loginPath), claudeEnv ?? "Claude 프로세스를 찾지 못함");
log("daemon stderr", stderr.trim().split("\n").slice(-3).join(" | "));
await requestOnce("server.stop").catch(() => null);
await sleep(500);
if (daemon.exitCode === null) daemon.kill("SIGTERM");
log("stopped daemon", daemon.pid);
process.exit(wrong > 0 ? 1 : 0);
