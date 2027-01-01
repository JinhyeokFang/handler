import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { cliWrapper, inside, tmpRoot } from "./test-env.mjs";
import { environments, ownHome } from "./own-home.mjs";

const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const quote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

const PAIR = `import os, select, socket, subprocess, sys
pids, log, command = sys.argv[1], sys.argv[2], sys.argv[3:]
def pair():
    for _ in range(50):
        near, far = socket.socket(), socket.socket()
        near.bind(("127.0.0.1", 0))
        far.bind(("127.0.0.1", 0))
        near.setblocking(False)
        far.setblocking(False)
        for one, other in ((near, far), (far, near)):
            one.connect_ex(other.getsockname())
        select.select([], [near], [], 1)
        select.select([], [far], [], 1)
        if near.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR) == 0 and far.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR) == 0:
            try:
                near.getpeername()
                far.getpeername()
                near.setblocking(True)
                far.setblocking(True)
                return near, far
            except OSError:
                pass
        near.close()
        far.close()
    sys.exit("no socket pair")
near, far = pair()
child = subprocess.Popen(command, stdin=far, stdout=far, stderr=open(log, "a"))
far.close()
open(pids, "a").write(f"{child.pid}\\n")
sources = {0: near.sendall, near.fileno(): lambda data: os.write(1, data)}
while True:
    for ready in select.select(list(sources), [], [])[0]:
        data = os.read(ready, 65536)
        if not data:
            child.terminate()
            sys.exit(0)
        while data:
            sent = sources[ready](data)
            data = data[sent:] if sent else b""
`;

function script(path, lines) {
  writeFileSync(path, `#!/bin/sh\n${lines.join("\n")}\n`, { mode: 0o755 });
  return path;
}

export const SSHD = process.env.TEST_SSHD === "1";
export const NEEDS_SSHD = "starts sshd of macOS for the test; runs only with TEST_SSHD=1";

export function farMachine(name, { program = "handler", herdr = null, session = "default", env: more = {}, tools = {} } = {}) {
  if (!SSHD) throw new Error(NEEDS_SSHD);
  mkdirSync(tmpRoot, { recursive: true });
  const dir = mkdtempSync(join(tmpRoot, `f-`));
  if (!inside(dir)) throw new Error(`${dir} is outside ${tmpRoot}`);
  chmodSync(dir, 0o700);
  const home = join(dir, "h");
  const config = join(dir, "c");
  const bin = join(dir, "b");
  for (const path of [home, config, bin, join(home, "work")]) mkdirSync(path, { recursive: true });
  const user = userInfo().username;
  const env = ownHome(home, { USER: user, LOGNAME: user, SHELL: "/bin/sh", LANG: "en_US.UTF-8", TMPDIR: `${join(dir, "t")}/`, XDG_CONFIG_HOME: join(dir, "x"), PATH: SYSTEM_PATH, HANDLER_CONFIG_DIR: config, HANDLER_UI_LANGUAGE: "ko", ...more });
  mkdirSync(env.TMPDIR, { recursive: true });
  writeFileSync(join(home, ".profile"), `export PATH=${quote(bin)}:${quote(join(process.execPath, ".."))}:${SYSTEM_PATH}\n`);
  ownHome(home, env);
  writeFileSync(join(config, "config.toml"), "onboarding = false\n");
  for (const [each, path] of Object.entries(tools)) symlinkSync(path, join(bin, each));
  if (program === "handler") script(join(bin, "handler"), [`exec ${quote(cliWrapper(dir))} "$@"`]);
  else {
    copyFileSync(herdr, join(bin, "herdr"));
    chmodSync(join(bin, "herdr"), 0o755);
  }

  const key = join(dir, "key");
  const hostKey = join(dir, "host");
  for (const path of [key, hostKey]) execFileSync("/usr/bin/ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "handler-test", "-f", path]);
  copyFileSync(`${key}.pub`, join(dir, "allowed"));
  writeFileSync(join(dir, "known"), `${name} ${readFileSync(`${hostKey}.pub`, "utf8")}`);
  const pids = join(dir, "pids");
  const down = join(dir, "down");
  const entry = script(join(dir, "enter"), [`exec /usr/bin/env -i ${Object.entries(env).map(([each, value]) => `${each}=${quote(value)}`).join(" ")} /bin/sh -c "$SSH_ORIGINAL_COMMAND"`]);
  const serverConfig = join(dir, "sshd_config");
  writeFileSync(
    serverConfig,
    [
      `HostKey ${hostKey}`,
      `AuthorizedKeysFile ${join(dir, "allowed")}`,
      `ModuliFile ${join(dir, "none")}`,
      `PidFile none`,
      `AllowUsers ${user}`,
      "AuthenticationMethods publickey",
      "PubkeyAuthentication yes",
      "PasswordAuthentication no",
      "KbdInteractiveAuthentication no",
      "PermitRootLogin no",
      "PermitUserRC no",
      "PermitUserEnvironment no",
      "StrictModes no",
      "UsePAM no",
      "AllowAgentForwarding no",
      "AllowTcpForwarding local",
      "AllowStreamLocalForwarding local",
      "X11Forwarding no",
      "PrintMotd no",
      "KexAlgorithms mlkem768x25519-sha256,sntrup761x25519-sha512@openssh.com,curve25519-sha256",
      `ForceCommand ${entry}`,
      "",
    ].join("\n"),
  );
  writeFileSync(join(dir, "pair.py"), PAIR);
  const proxy = script(join(dir, "proxy"), [`echo $$ >> ${quote(pids)}`, `exec python3 -I ${quote(join(dir, "pair.py"))} ${quote(pids)} ${quote(join(dir, "sshd.log"))} /usr/sbin/sshd -i -e -f ${quote(serverConfig)}`]);
  const clientConfig = join(dir, "ssh_config");
  writeFileSync(clientConfig, [`Host ${name}`, `  HostName ${name}`, `  HostKeyAlias ${name}`, `  User ${user}`, `  IdentityFile ${key}`, "  IdentitiesOnly yes", "  IdentityAgent none", `  UserKnownHostsFile ${join(dir, "known")}`, "  GlobalKnownHostsFile /dev/null", "  StrictHostKeyChecking yes", `  ProxyCommand ${proxy}`, ""].join("\n"));
  const client = script(join(dir, "ssh"), [
    `if [ -e ${quote(down)} ]; then echo "ssh: connect to host ${name} port 22: Network is unreachable" >&2; exit 255; fi`,
    `i=$#`,
    `while [ "$i" -gt 0 ]; do a="$1"; shift; i=$((i - 1)); if [ "$a" = "-F" ]; then shift; i=$((i - 1)); else set -- "$@" "$a"; fi; done`,
    `exec /usr/bin/ssh -F ${quote(clientConfig)} "$@"`,
  ]);

  const started = [];
  const daemon = program === "handler" ? { command: join(bin, "handler"), args: ["--session", session, "server"] } : { command: join(bin, "herdr"), args: ["--session", session, "server"] };
  const connections = () => (existsSync(pids) ? readFileSync(pids, "utf8").split("\n").filter(Boolean).map(Number) : []);
  const signal = (which) => {
    for (const pid of connections()) {
      try {
        process.kill(pid, which);
      } catch {}
    }
  };
  const inFar = (args, options = {}) => execFileSync(join(bin, program), ["--session", session, ...args], { env: { ...env, PATH: `${bin}:${join(process.execPath, "..")}:${SYSTEM_PATH}` }, cwd: join(home, "work"), encoding: "utf8", ...options });

  return {
    name,
    dir,
    home,
    config,
    work: join(home, "work"),
    client,
    env,
    run: inFar,
    json: (args) => JSON.parse(inFar(args)),
    async serve() {
      const child = spawn(daemon.command, daemon.args, { env: { ...env, PATH: `${bin}:${join(process.execPath, "..")}:${SYSTEM_PATH}` }, cwd: join(home, "work"), stdio: "ignore", detached: true });
      started.push(child);
      for (const until = Date.now() + 15_000; Date.now() < until; await sleep(200)) {
        try {
          if (JSON.parse(inFar(["status", "server", "--json"])).running) return;
        } catch {}
      }
      throw new Error(`${name}: the server did not start`);
    },
    cut() {
      appendFileSync(down, "");
      signal("SIGKILL");
      rmSync(pids, { force: true });
    },
    mend: () => rmSync(down, { force: true }),
    refuseLogins: () => writeFileSync(join(dir, "allowed"), ""),
    allowLogins: () => copyFileSync(`${key}.pub`, join(dir, "allowed")),
    freeze: () => signal("SIGSTOP"),
    async stop() {
      try {
        inFar(["server", "stop"], { stdio: "ignore", timeout: 10_000 });
      } catch {}
      signal("SIGCONT");
      signal("SIGKILL");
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
