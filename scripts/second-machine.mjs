import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { cliWrapper, inside, tmpRoot } from "./test-env.mjs";
import { environments, ownHome } from "./own-home.mjs";

const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const quote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

const REACH = `import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";

const dir = import.meta.dirname;
const args = process.argv.slice(2);
const after = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
const fail = (text) => {
  process.stderr.write(text.endsWith("\\n") ? text : text + "\\n");
  process.exit(255);
};
appendFileSync(join(dir, "calls"), JSON.stringify(args) + "\\n");
if (existsSync(join(dir, "down"))) fail("connect to host: Network is unreachable");
if (existsSync(join(dir, "deny"))) fail(readFileSync(join(dir, "deny"), "utf8"));
const control = after("-S");
const asked = after("-O");

if (args.includes("-G")) console.log("user me");
else if (asked) {
  const pairs = args.flatMap((arg, at) => (arg === "-L" ? [args[at + 1]] : [])).map((pair) => pair.split(":"));
  const socket = connect(control);
  socket.on("error", (error) => fail("control: " + error.message));
  socket.on("connect", () => socket.end(JSON.stringify({ asked, pairs })));
  socket.resume();
  socket.on("end", () => process.exit(0));
} else if (args.includes("--")) {
  const env = JSON.parse(readFileSync(join(dir, "env.json"), "utf8"));
  const child = spawn("/bin/sh", ["-c", args.slice(args.indexOf("--") + 1).join(" ")], { env, cwd: env.HOME, stdio: "inherit" });
  appendFileSync(join(dir, "pids"), process.pid + "\\n" + child.pid + "\\n");
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => child.kill(signal));
  child.on("exit", (code) => process.exit(code ?? 255));
} else {
  appendFileSync(join(dir, "pids"), process.pid + "\\n");
  const open = new Map();
  rmSync(control, { force: true });
  createServer({ allowHalfOpen: true }, (socket) => {
    let text = "";
    socket.setEncoding("utf8").on("data", (data) => (text += data));
    socket.on("end", async () => {
      const { asked: what, pairs } = JSON.parse(text);
      for (const [here, there] of pairs) {
        open.get(here)?.close();
        open.delete(here);
        if (what !== "forward") continue;
        const server = createServer((near) => {
          const far = connect(there);
          near.pipe(far).pipe(near);
          near.on("error", () => far.destroy());
          far.on("error", () => near.destroy());
          near.on("close", () => far.destroy());
          far.on("close", () => near.destroy());
        });
        open.set(here, server);
        await new Promise((resolve) => server.listen(here, resolve));
      }
      socket.end();
    });
  }).listen(control);
  process.on("SIGTERM", () => process.exit(0));
}
`;

export function secondMachine(name, { session = "default", env: more = {}, tools = {} } = {}) {
  mkdirSync(tmpRoot, { recursive: true });
  const dir = mkdtempSync(join(tmpRoot, "m-"));
  if (!inside(dir)) throw new Error(`${dir} is outside ${tmpRoot}`);
  chmodSync(dir, 0o700);
  const home = join(dir, "h");
  const config = join(dir, "c");
  const bin = join(dir, "b");
  const work = join(home, "work");
  for (const each of [home, config, bin, work]) mkdirSync(each, { recursive: true });
  const user = userInfo().username;
  const env = ownHome(home, { USER: user, LOGNAME: user, SHELL: "/bin/sh", LANG: "en_US.UTF-8", TMPDIR: `${join(dir, "t")}/`, XDG_CONFIG_HOME: join(dir, "x"), PATH: SYSTEM_PATH, HANDLER_CONFIG_DIR: config, HANDLER_UI_LANGUAGE: "ko", PS1: "$ ", ...more });
  mkdirSync(env.TMPDIR, { recursive: true });
  const path = `${join(home, ".no-keychain")}:${bin}:${join(process.execPath, "..")}:${SYSTEM_PATH}`;
  writeFileSync(join(home, ".profile"), `export PATH=${quote(path)}\n`);
  ownHome(home, env);
  writeFileSync(join(config, "config.toml"), "onboarding = false\n");
  writeFileSync(join(bin, "handler"), `#!/bin/sh\nexec ${quote(cliWrapper(dir))} "$@"\n`, { mode: 0o755 });
  for (const [each, at] of Object.entries(tools)) symlinkSync(at, join(bin, each));
  writeFileSync(join(dir, "env.json"), JSON.stringify(env));
  writeFileSync(join(dir, "reach.mjs"), REACH);
  const program = join(dir, "reach");
  writeFileSync(program, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(join(dir, "reach.mjs"))} "$@"\n`, { mode: 0o755 });

  const own = { ...env, PATH: path };
  const file = (each) => join(dir, each);
  const lines = (each) => (existsSync(file(each)) ? readFileSync(file(each), "utf8").split("\n").filter(Boolean) : []);
  const inFar = (args, options = {}) => execFileSync(join(bin, "handler"), ["--session", session, ...args], { env: own, cwd: work, encoding: "utf8", ...options });
  const drop = () => {
    for (const pid of lines("pids").map(Number)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    rmSync(file("pids"), { force: true });
  };

  let socket = null;
  return {
    name,
    dir,
    home,
    config,
    work,
    program,
    env,
    run: inFar,
    json: (args) => JSON.parse(inFar(args)),
    async call(method, params = {}) {
      socket ??= JSON.parse(inFar(["status", "server", "--json"])).socket;
      return (await import("@handler/shared")).requestOnce(method, params, socket);
    },
    calls: () => lines("calls").map((line) => JSON.parse(line)),
    forgetCalls: () => rmSync(file("calls"), { force: true }),
    async serve() {
      spawn(join(bin, "handler"), ["--session", session, "server"], { env: own, cwd: work, stdio: "ignore", detached: true }).unref();
      for (const until = Date.now() + 15_000; Date.now() < until; await sleep(200)) {
        try {
          if (JSON.parse(inFar(["status", "server", "--json"])).running) return;
        } catch {}
      }
      throw new Error(`${name}: the server did not start`);
    },
    cut() {
      appendFileSync(file("down"), "");
      drop();
    },
    mend: () => rmSync(file("down"), { force: true }),
    deny: (text) => writeFileSync(file("deny"), text),
    allow: () => rmSync(file("deny"), { force: true }),
    async stop() {
      try {
        inFar(["server", "stop"], { stdio: "ignore", timeout: 10_000 });
      } catch {}
      drop();
      const mine = () =>
        environments()
          .filter(([, line]) => line.includes(dir))
          .map(([pid]) => pid)
          .filter((pid) => pid && pid !== process.pid);
      for (const until = Date.now() + 5_000; mine().length > 0 && Date.now() < until; await sleep(200));
      for (const pid of mine()) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
      await sleep(200);
      const left = mine();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      return { left, folder: existsSync(dir) };
    },
  };
}

export function reachAny(machines) {
  const program = join(machines[0].dir, "reach-any");
  writeFileSync(program, `#!/bin/sh\nfor each in "$@"; do\n  case "$each" in\n${machines.map(({ name, program: own }) => `    ${quote(name)}) exec ${quote(own)} "$@" ;;`).join("\n")}\n  esac\ndone\nexit 255\n`, { mode: 0o755 });
  return program;
}
