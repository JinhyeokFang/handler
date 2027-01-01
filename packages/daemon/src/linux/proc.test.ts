import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Proc } from "./proc.js";
import { elapsed, ps, terminalNumber } from "./ps.js";

const root = mkdtempSync(join(tmpdir(), "handler-proc-"));
after(() => rmSync(root, { recursive: true, force: true }));

function process(pid: number, comm: string, state: string, numbers: [number, number, number, number, number], started: number, cmdline: string[], cwd: string | null, sockets: number[] = []): void {
  const dir = join(root, String(pid));
  mkdirSync(join(dir, "fd"), { recursive: true });
  writeFileSync(join(dir, "stat"), `${pid} (${comm}) ${state} ${numbers.join(" ")} ${Array(13).fill(0).join(" ")} ${started} 0 0\n`);
  writeFileSync(join(dir, "comm"), `${comm}\n`);
  writeFileSync(join(dir, "cmdline"), cmdline.map((word) => `${word}\0`).join(""));
  writeFileSync(join(dir, "environ"), "HOME=/home/me\0NOTE=two words\0");
  if (cwd) symlinkSync(cwd, join(dir, "cwd"));
  sockets.forEach((inode, index) => symlinkSync(`socket:[${inode}]`, join(dir, "fd", String(index + 3))));
}

writeFileSync(join(root, "uptime"), "5000.25 9000.00\n");
mkdirSync(join(root, "net"));
const head = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n";
writeFileSync(join(root, "net", "tcp"), `${head}   0: 0100007F:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 777 1\n   1: 0100007F:1435 0100007F:C001 01 00000000:00000000 00:00000000 00000000  1000        0 778 1\n`);
writeFileSync(join(root, "net", "tcp6"), `${head}   0: 00000000000000000000000000000000:1435 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 779 1\n`);
process(10, "bash", "S", [1, 10, 10, 34816, 20], 100_000, ["-bash"], "/home/me");
process(20, "node (vite) x", "R", [10, 20, 10, 34816, 20], 494_025, ["node", "node_modules/.bin/vite", "--port", "5173"], "/home/me/shop (deleted)", [777, 779, 778]);
process(30, "gone", "Z", [10, 30, 10, 0, -1], 499_000, [], null);

const proc = new Proc(root);

test("process rows keep names with brackets and spaces, and leave out ended processes", () => {
  const rows = proc.rows();
  assert.deepEqual([...rows.keys()].sort(), [10, 20]);
  assert.deepEqual(rows.get(20), { pid: 20, ppid: 10, pgid: 20, tty: 34816, tpgid: 20, state: "R", comm: "node (vite) x", age: 60 });
});

test("command lines, environments and working folders are read", () => {
  assert.equal(proc.commandLine(20), "node node_modules/.bin/vite --port 5173");
  assert.deepEqual(proc.environment(20), ["HOME=/home/me", "NOTE=two words"]);
  assert.deepEqual([...proc.cwds([10, 20, 30, 99])], [[10, "/home/me"], [20, "/home/me/shop"]]);
});

test("a server that listens on IPv4 and IPv6 is one listener", () => {
  assert.deepEqual(proc.listeners(), [{ pid: 20, name: "node (vite) x", port: 5173 }]);
});

test("a process that is gone has no row", () => {
  assert.equal(proc.row(99), null);
  assert.equal(proc.commandLine(99), "");
});

test("ps answers the columns and choices the daemon asks for", () => {
  assert.equal(ps(["-A", "-ww", "-o", "pid=,ppid=,pgid=,tpgid=,stat=,comm="], proc), "10 1 10 20 S bash\n20 10 20 20 R node (vite) x\n");
  assert.equal(ps(["-ww", "-g", "20", "-o", "pid=,args="], proc), "20 node node_modules/.bin/vite --port 5173\n");
  assert.equal(ps(["-t", "pts/0", "-o", "pid=,pgid=,tpgid="], proc), "10 10 20\n20 20 20\n");
  assert.equal(ps(["-E", "-ww", "-o", "command=", "-p", "10,99"], proc), "-bash HOME=/home/me NOTE=two words\n");
  assert.equal(ps(["-A", "-o", "pid=,etime="], proc), "10 01:06:40\n20 01:00\n");
  assert.match(ps(["-o", "lstart=", "-p", "20"], proc), /^\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}\n$/);
});

test("elapsed time reads like ps", () => {
  assert.deepEqual([5, 65, 3_700, 90_061].map(elapsed), ["00:05", "01:05", "01:01:40", "1-01:01:01"]);
});

test("terminal numbers above 255 keep their upper bits where the kernel puts them", () => {
  assert.deepEqual(["pts/3", "pts/256", "pts/1000"].map(terminalNumber), [34_819, 1_083_392, 3_180_776]);
});

test("a Node program is named after its program file, not its main thread", () => {
  process(40, "MainThread", "S", [1, 40, 40, 0, -1], 499_000, ["node", "server.js"], "/home/me", []);
  assert.equal(proc.row(40)!.comm, "node");
  symlinkSync("/opt/node/bin/node22", join(root, "40", "exe"));
  assert.equal(proc.row(40)!.comm, "node22");
  rmSync(join(root, "40"), { recursive: true });
});

test("a command of several lines stays on one line of the table", () => {
  process(50, "sh", "S", [1, 50, 50, 0, -1], 499_000, ["sh", "-c", "echo one\n20 fake line"], "/home/me", []);
  assert.equal(ps(["-A", "-o", "pid=,args="], proc).split("\n").find((line) => line.startsWith("50 ")), "50 sh -c echo one\\01220 fake line");
  rmSync(join(root, "50"), { recursive: true });
});
