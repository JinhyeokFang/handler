import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { tmpRoot } from "./test-env.mjs";

const base = join(tmpRoot, "own-home");
const module = fileURLToPath(new URL("own-home.mjs", import.meta.url));
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"}: ${name}${ok ? "" : ` — ${detail}`}`);
};
const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const gone = async (pid) => {
  for (const until = Date.now() + 5_000; Date.now() < until && alive(pid); ) await sleep(50);
  return !alive(pid);
};

rmSync(base, { recursive: true, force: true });
mkdirSync(base, { recursive: true });
const script = join(base, "test.mjs");
writeFileSync(
  script,
  `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const { ownHome } = await import(${JSON.stringify(module)});
const [name, how] = process.argv.slice(2);
ownHome(${JSON.stringify(`${base}/`)} + name);
const kept = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => " + (how === "stubborn" ? "0" : "process.exit()") + "); setInterval(() => 0, 1000); console.log('up')"], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
await new Promise((done) => kept.stdout.once("data", done));
kept.stdout.destroy();
kept.unref();
writeFileSync(${JSON.stringify(`${base}/`)} + name + ".pid", String(kept.pid));
if (how === "throw") throw new Error("fails");
if (how === "wait") setInterval(() => 0, 1000);
`,
);
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "TEST_OWNER"));
const pidOf = (name) => Number(readFileSync(join(base, `${name}.pid`), "utf8"));
const waits = async (name) => {
  const child = spawn(process.execPath, [script, name, "wait"], { env, stdio: "ignore" });
  for (const until = Date.now() + 10_000; Date.now() < until; await sleep(50)) {
    try {
      if (pidOf(name)) break;
    } catch {}
  }
  return child;
};

for (const [name, how, title] of [["done", "end", "끝나면"], ["failed", "throw", "오류로 끝나도"], ["stubborn", "stubborn", "멈추라는 신호를 무시해도"]]) {
  spawnSync(process.execPath, [script, name, how], { env, stdio: "ignore" });
  check(`${title} leaves nothing running`, await gone(pidOf(name)), pidOf(name));
}
const stopped = await waits("stopped");
stopped.kill("SIGTERM");
check("stopping halfway leaves nothing running", await gone(pidOf("stopped")), pidOf("stopped"));

const other = await waits("other");
const lost = await waits("lost");
lost.kill("SIGKILL");
await gone(lost.pid);
await sleep(300);
check("ending it by force leaves things running for now", alive(pidOf("lost")));
spawnSync(process.execPath, [script, "next", "end"], { env, stdio: "ignore" });
check("the next test cleans up what has no owner", await gone(pidOf("lost")), pidOf("lost"));
check("what belongs to another running test stays", alive(pidOf("other")) && alive(other.pid));
other.kill("SIGTERM");
check("that test cleans up at its end too", await gone(pidOf("other")), pidOf("other"));

const refused = spawnSync(process.execPath, [module, homedir()], { env, encoding: "utf8" });
check("giving the real home stops it", refused.status !== 0 && refused.stderr.includes("the real home"), refused.stderr);
const shells = process.platform === "darwin" ? [["/bin/zsh", "-ilc"], ["/bin/zsh", "-c"], ["/bin/sh", "-lc"], ["/bin/bash", "-lc"]] : [["/bin/sh", "-lc"], ["/bin/bash", "-lc"]];
const own = JSON.parse(spawnSync(process.execPath, [module, join(base, "shell")], { env, encoding: "utf8" }).stdout);
for (const [shell, flag] of shells) {
  const found = spawnSync(shell, [flag, "command -v security"], { env: { ...own, TERM: "dumb" }, encoding: "utf8" }).stdout.trim();
  check(`${shell} ${flag} finds the fake security first`, found === join(base, "shell", ".no-keychain", "security"), found);
}
rmSync(base, { recursive: true, force: true });
console.log(failed === 0 ? "all passed" : `FAIL ${failed}`);
process.exit(failed === 0 ? 0 : 1);
