import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SHELL_FILES = [".zshenv", ".zprofile", ".zlogin", ".profile"];
const OWNER = "TEST_OWNER";
const LEAVE_MS = 3_000;
const real = (path) => (existsSync(path) ? realpathSync(path) : resolve(path));

function firstOnPath(dir, path = "/usr/bin:/bin:/usr/sbin:/sbin") {
  return [dir, ...path.split(delimiter).filter((each) => each && each !== dir)].join(delimiter);
}

export function noKeychain(dir) {
  const tools = join(dir, ".no-keychain");
  mkdirSync(tools, { recursive: true });
  writeFileSync(join(tools, "security"), "#!/bin/sh\nexit 44\n", { mode: 0o755 });
  return tools;
}

export function ownHome(home, env = process.env) {
  if (!home || real(home) === real(userInfo().homedir)) throw new Error(`the test's HOME is the real home: ${home}`);
  const tools = noKeychain(resolve(home));
  const line = `[ "\${PATH%%:*}" = '${tools}' ] || export PATH='${tools}':"$PATH"\n`;
  for (const name of SHELL_FILES) {
    const file = join(home, name);
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    if (!text.includes(line)) writeFileSync(file, `${text}${text && !text.endsWith("\n") ? "\n" : ""}${line}`);
  }
  env.HOME = home;
  env.PATH = firstOnPath(tools, env.PATH);
  env[OWNER] = owner();
  return env;
}

let mine = null;

function owner() {
  if (mine) return mine;
  const given = process.env[OWNER];
  if (given && alive(given)) return (mine = given);
  mine = `${process.pid}@${startedAt(process.pid)}`;
  clearOwnerless();
  process.on("exit", () => end(owned().filter((each) => each.owner === mine).map(({ pid }) => pid)));
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) process.once(signal, () => process.exit(code));
  return mine;
}

function startedAt(pid) {
  try {
    if (process.platform === "linux") return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1).split(" ")[19];
    return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } }).trim().replace(/\s+/g, "_");
  } catch (error) {
    if (error.code === "ENOENT" && process.platform === "linux") return null;
    if (error.status === 1) return null;
    throw error;
  }
}

function alive(name) {
  const [pid, started] = name.split("@");
  return started === startedAt(Number(pid));
}

export function takeOwner(env = process.env) {
  env[OWNER] = owner();
}

export function environments() {
  if (process.platform === "linux") {
    return readdirSync("/proc")
      .filter((name) => /^\d+$/.test(name))
      .flatMap((name) => {
        try {
          return [[Number(name), `${name} ${readFileSync(`/proc/${name}/cmdline`, "utf8").replaceAll("\0", " ")}${readFileSync(`/proc/${name}/environ`, "utf8").replaceAll("\0", " ")}`]];
        } catch {
          return [];
        }
      });
  }
  const listed = execFileSync("ps", ["-A", "-E", "-ww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return listed.split("\n").map((line) => [Number(/^\s*(\d+)/.exec(line)?.[1]), line]);
}

export function owned() {
  return environments().flatMap(([pid, text]) => {
    const found = new RegExp(` ${OWNER}=(\\d+@\\S+)(?: |$)`).exec(text)?.[1];
    return found && pid !== process.pid ? [{ pid, owner: found }] : [];
  });
}

function end(pids) {
  const send = (signal) =>
    pids.filter((pid) => {
      try {
        return process.kill(pid, signal);
      } catch {
        return false;
      }
    });
  const running = () => {
    try {
      if (process.platform === "linux") return pids.some((pid) => existsSync(`/proc/${pid}/stat`) && !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8")));
      return execFileSync("ps", ["-o", "stat=", "-p", pids.join(",")], { encoding: "utf8" }).split("\n").some((state) => state && !state.trim().startsWith("Z"));
    } catch {
      return false;
    }
  };
  if (send("SIGTERM").length === 0) return;
  const rest = new Int32Array(new SharedArrayBuffer(4));
  for (const until = Date.now() + LEAVE_MS; Date.now() < until && running(); ) Atomics.wait(rest, 0, 0, 100);
  send("SIGKILL");
}

export function clearOwnerless() {
  const known = new Map();
  const left = owned().filter(({ owner: name }) => {
    if (!known.has(name)) known.set(name, alive(name));
    return !known.get(name);
  });
  end(left.map(({ pid }) => pid));
  return left.length;
}

export function withoutService(env) {
  for (const name of ["systemctl", "loginctl"]) writeFileSync(join(env.HOME, ".no-keychain", name), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  return env;
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  const { HOME, PATH } = ownHome(process.argv[2], { PATH: process.env.PATH });
  process.stdout.write(`${JSON.stringify({ HOME, PATH })}\n`);
}
