import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { sshArgs } from "../index.js";
import { copyFar, findApart, readFar, type FarShell } from "./files.js";
import { MachineLink, MachineLinks, clientSocketOf, isPlainSocketPath, lookCommand, quoted, readLook, sshEnvironment } from "./link.js";

test("a socket path from another computer may hold only plain letters, so ssh has nothing to expand", () => {
  assert.deepEqual(["/home/me/.config/handler/handler.sock", "/Users/가나 다/a-b_c.sock"].map(isPlainSocketPath), [true, true]);
  assert.deepEqual(["/tmp/${AWS_SECRET_ACCESS_KEY}", "/tmp/$HOME", "/tmp/%h", "/tmp/a:/etc/b", "tmp/a", "/tmp/a\nb", "/tmp/`id`", "/tmp/a\\b", "/tmp/\"a", ""].map(isPlainSocketPath), Array(10).fill(false));
});

test("ssh is given only the variables it needs", () => {
  assert.deepEqual(sshEnvironment({ HOME: "/h", PATH: "/bin", SSH_AUTH_SOCK: "/s", LC_ALL: "C", AWS_SECRET_ACCESS_KEY: "x", ANTHROPIC_API_KEY: "y", HANDLER_SOCKET_PATH: "/z" }), { HOME: "/h", PATH: "/bin", SSH_AUTH_SOCK: "/s", ...(process.platform === "win32" ? {} : { LC_ALL: "C" }) });
});

test("the answer of the first look is read even when a login greeting comes before it", () => {
  const status = { status: "running", running: true, protocol: 22, socket: "/h/handler.sock" };
  assert.deepEqual(readLook(`환영합니다\n{"not": "this"}\n@found handler /opt/my tools/handler\n${JSON.stringify(status)}\n`), { program: "handler", command: "/opt/my tools/handler", running: true, protocol: 22, socket: "/h/handler.sock", home: null });
  assert.equal(readLook(`@found handler /bin/handler\n@home /home/me\n${JSON.stringify(status)}\n`)?.home, "/home/me");
  assert.equal(readLook("@missing\n"), null);
  assert.equal(readLook("@found herdr /bin/herdr\n"), null);
});

test("names given to the other computer's shell stay one word", () => {
  assert.equal(quoted("it's $HOME"), "'it'\\''s $HOME'");
  assert.match(lookCommand("a b"), /--session 'a b' status server --json/);
  assert.equal(clientSocketOf("/a/handler.sock"), "/a/handler-client.sock");
});

const words = { missing: () => "", outdated: () => "", stopped: () => "", notStarted: () => "", noAnswer: () => "" };

test("commands run on another computer without lending it this Mac's keys or screen, and large files say so", async () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-link-"));
  try {
    writeFileSync(join(dir, "box.sh"), `#!/bin/sh\necho "$@" > '${dir}/args'\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec sh -c "$*"\n`, { mode: 0o755 });
    const machine = { id: "0123abcd".repeat(4), label: "box", target: "me@box", session: "default", enabled: true };
    const link = new MachineLink(machine, "box", { program: join(dir, "box.sh"), args: (target, options) => sshArgs(target, options, false), env: async () => ({ PATH: "/usr/bin:/bin", HOME: dir }) }, words);
    assert.equal((await link.run("echo hello")).out, "hello\n");
    const args = readFileSync(join(dir, "args"), "utf8");
    for (const wanted of [/ -a /, / -x /, / -k /, /-o PermitLocalCommand=no /, /-o ClearAllForwardings=yes /, /-T me@box -- sh -lc/]) assert.match(args, wanted);
    const bytes = Buffer.alloc(13 * 1024 * 1024, 7);
    writeFileSync(join(dir, "big.png"), bytes);
    const read = await readFar(link, `/box:${dir}/big.png`);
    assert.equal(Buffer.isBuffer(read) && read.equals(bytes), true);
    assert.equal(await readFar(link, `/box:${dir}/big.png`, 1024), "large");
    assert.equal(await readFar(link, `/box:${dir}/none.png`), null);
    assert.deepEqual(await copyFar(link, `/box:${dir}/run.command`, dir), { refused: "kind" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("files named on several computers are each looked for on their own", async () => {
  const asked: string[] = [];
  const far = (name: string): FarShell => ({ info: { id: name, name }, run: async (command) => (asked.push(`${name} ${[...command.matchAll(/^(?:cwd=|find_one )(?!\(\))(.*)$/gm)].map(([, path]) => path).join(" ")}`), { code: 0, out: "f/a\n", said: "" }) });
  const [box, attic] = [far("box"), far("attic")];
  const here = async (paths: string[], cwd: string | null) => (asked.push(`here ${paths.join(" ")} ${cwd}`), paths.map((path) => ({ path, folder: false })));
  const found = await findApart(["/box:/a", "/b", "/attic:/a"], [box, null, attic], "/box:/work", box, here);
  assert.deepEqual(found.map((each) => each?.path), ["/box:/a", "/b", "/attic:/a"]);
  assert.deepEqual(asked.sort(), ["attic '' /a", "box /work /a", "here /b null"]);
});

const BOX = `
import { createServer } from "node:net";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const dir = process.env.HOME;
const control = args[args.indexOf("-S") + 1];
appendFileSync(dir + "/calls", JSON.stringify(args) + "\\n");
const listen = (path) => createServer((socket) => socket.end()).listen(path);
if (args.includes("--")) {
  console.log("@home /home/me\\n@found herdr /bin/herdr\\n" + JSON.stringify({ running: true, protocol: 1, socket: "/h/herdr.sock" }));
} else if (args.includes("-G")) {
  console.log("user me" + (existsSync(dir + "/alone") ? "" : "\\ncontrolpath " + dir + "/shared.sock"));
} else if (args.includes("-O")) {
  if (existsSync(dir + "/deny")) {
    console.error("mux_client_forward: forwarding request failed");
    process.exit(255);
  }
  if (args[args.indexOf("-O") + 1] === "forward") writeFileSync(control + ".wanted", args[args.indexOf("-L") + 1].split(":")[0]);
} else if (args.includes("-N") && existsSync(dir + "/refuse")) {
  console.error("me@box: Permission denied (publickey).");
  process.exit(255);
} else {
  const held = args.includes("-N") ? control : dir + "/shared.sock";
  listen(held);
  setInterval(() => {
    const wanted = held + ".wanted";
    if (!existsSync(wanted) || process.env.done) return;
    process.env.done = "1";
    import("node:fs").then(({ readFileSync }) => listen(readFileSync(wanted, "utf8")));
  }, 20);
}
`;

async function tunnelled(...marks: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "handler-tunnel-"));
  for (const mark of marks) writeFileSync(join(dir, mark), "");
  writeFileSync(join(dir, "box.mjs"), BOX);
  writeFileSync(join(dir, "box.sh"), `#!/bin/sh\nexec '${process.execPath}' '${dir}/box.mjs' "$@"\n`, { mode: 0o755 });
  const machine = { id: "0123abcd".repeat(4), label: "box", target: "me@box", session: "default", enabled: true };
  const link = new MachineLink(machine, "box", { program: join(dir, "box.sh"), args: (target, options) => sshArgs(target, options, false), env: async () => ({ PATH: "/usr/bin:/bin", HOME: dir }) }, words);
  const settled = new Promise<void>((resolve) => link.on("changed", () => link.info.status !== "connecting" && resolve()));
  const calls = () => readFileSync(join(dir, "calls"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]);
  const end = async () => {
    link.stop();
    await sleep(200);
    rmSync(dir, { recursive: true, force: true });
  };
  link.start();
  const late = await Promise.race([settled.then(() => false), sleep(5_000, true, { ref: false })]);
  if (late) await end();
  assert.equal(late, false, "not connected in 5 seconds");
  return { link, calls, end, dir };
}

const SEALED = ["-a", "-x", "-k", "PermitLocalCommand=no", "ClearAllForwardings=yes"];

for (const [name, marks] of [["a connection of its own", []], ["a connection already open, when its own is refused", ["refuse"]]] as const) {
  test(`only Handler's own sockets are forwarded, over ${name}`, async () => {
    const { link, calls, end, dir } = await tunnelled(...marks);
    try {
      assert.deepEqual([link.info.status, link.info.error, link.info.home], ["online", null, "/home/me"]);
      const added = calls().filter((args) => args.includes("-L"));
      assert.equal(added.length, 1);
      const [args] = added;
      assert.deepEqual([args!.slice(0, 2), args![5], args!.filter((each) => each === "-L").length], [["-F", "/dev/null"], "forward", 1]);
      if (marks.length > 0) assert.equal(args![3], join(dir, "shared.sock"));
      for (const other of calls().filter((each) => !each.includes("-L"))) for (const wanted of SEALED) assert.ok(other.includes(wanted), `${wanted} in ${other.join(" ")}`);
    } finally {
      await end();
    }
  });
}

test("a connection whose sockets cannot be forwarded says why", async () => {
  const { link, end } = await tunnelled("deny");
  try {
    assert.deepEqual([link.info.status, link.info.error], ["reconnecting", "mux_client_forward: forwarding request failed"]);
  } finally {
    await end();
  }
});

test("a refused login says so when there is no other connection to share", async () => {
  const { link, end } = await tunnelled("refuse", "alone");
  try {
    assert.deepEqual([link.info.status, link.info.error], ["attention", "me@box: Permission denied (publickey)."]);
  } finally {
    await end();
  }
});

test("a renamed computer has its new name everywhere", () => {
  const links = new MachineLinks({ program: "/usr/bin/false", args: () => [], env: async () => ({}) }, words);
  const machine = { id: "0123abcd".repeat(4), label: "옛 이름", target: "me@box", session: "default", enabled: true };
  try {
    links.set([machine]);
    const [link] = links.list();
    links.set([{ ...machine, label: "새 이름" }]);
    assert.equal(links.list()[0], link);
    assert.deepEqual([link!.machine.label, link!.info.label, link!.info.name, links.labelOf("0123abcd")], ["새 이름", "새 이름", "새-이름", "새 이름"]);
  } finally {
    links.stop();
  }
});
