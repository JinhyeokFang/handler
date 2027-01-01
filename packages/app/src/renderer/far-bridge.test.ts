import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { ActiveContext, HandlerBridge } from "./bridge.js";
import { farBridge } from "./far-bridge.js";
import { dropTempFile, newTempFile } from "./panes/agent/own-temp.js";
import { pullRequestOf } from "./panes/agent/pull-request.js";

const ID = "0123abcd~w1:p1";

function setup() {
  const calls: unknown[][] = [];
  const say = (name: string, answer: unknown = null) => (...given: unknown[]) => (calls.push([name, ...given]), answer);
  const own = {
    home: "/Users/me",
    openExternal: say("web"),
    openPath: say("open", Promise.resolve("")),
    readFileData: say("read", Promise.resolve(null)),
    request: say("request", Promise.resolve({ type: "ok" })),
  } as unknown as HandlerBridge;
  const machine = { name: "box", home: "/home/me" as string | null };
  return { calls, machine, far: farBridge(own, { id: ID, name: () => machine.name, home: () => machine.home, cwd: () => null }) };
}

test("a link from another computer opens a web page here and a file there, and nothing else", () => {
  const { calls, far } = setup();
  for (const url of ["https://a.b/c", "mailto:a@b.c", "file:///etc/hosts", "file:///home/me/a%20b.txt", "vscode://file/Users/me/x", "x-apple.systempreferences:", "javascript:alert(1)", "file:"]) far.openExternal(url);
  assert.deepEqual(calls, [
    ["web", "https://a.b/c"],
    ["web", "mailto:a@b.c"],
    ["open", "/box:/etc/hosts", null, null],
    ["open", "/box:/home/me/a b.txt", null, null],
    ["open", "/box:/", null, null],
  ]);
});

test("an open pane uses the new name of its computer, also for paths named before", () => {
  const { calls, machine, far } = setup();
  assert.equal(far.home, "/box:/home/me");
  void far.readFileData("/home/me/a.png");
  machine.name = "attic";
  assert.equal(far.home, "/attic:/home/me");
  for (const path of ["/home/me/a.png", "/box:/home/me/a.png", "/attic:/home/me/a.png"]) void far.readFileData(path);
  void far.request("ext.fs.read", { path: "/box:/home/me/b" });
  assert.deepEqual(calls, [["read", "/box:/home/me/a.png"], ...Array(3).fill(["read", "/attic:/home/me/a.png"]), ["request", "ext.fs.read", { path: "/attic:/home/me/b", for_pane_id: ID }]]);
});

for (const order of [["far", "own"], ["own", "far"]] as const) {
  test(`temporary files and pull requests belong to one computer: ${order[0]} first`, async () => {
    const own = {
      home: "/Users/me",
      gitInfo: async () => ({ branch: "main", ahead: 0, behind: 0 }),
      runStatus: async (command: string, _seconds: number, { pane_id }: ActiveContext) => {
        const there = pane_id === ID;
        if (command.includes("mktemp")) return `${there ? "/tmp" : "/var/T"}/handler-abcdefgh/a`;
        return `${there ? 2 : 1} OPEN https://github.com/o/r/pull/${there ? 2 : 1}`;
      },
    } as unknown as HandlerBridge;
    const bridges = { own, far: farBridge(own, { id: ID, name: () => "box", home: () => null, cwd: () => null }) };
    const got: Record<string, unknown> = {};
    for (const which of order) got[which] = [await newTempFile(bridges[which], "a"), (await pullRequestOf(bridges[which], which === "far" ? ID : "w1:p1", "/r", false))?.number];
    assert.deepEqual(got, { own: ["/var/T/handler-abcdefgh/a", "1"], far: ["/tmp/handler-abcdefgh/a", "2"] });
  });
}

test("a temporary file is made in a new folder only its owner can open, and goes away with it", async () => {
  const root = mkdtempSync(join(tmpdir(), "own-temp-"));
  const shell = (env: Record<string, string>) =>
    ({
      runStatus: async (command: string, _seconds: number, _active: ActiveContext, input = "") => {
        try {
          return execFileSync("/bin/sh", ["-c", command], { env, input, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] }).trim();
        } catch {
          return null;
        }
      },
    }) as unknown as HandlerBridge;
  const linux = shell({ PATH: "/bin:/usr/bin", TMPDIR: `${root}/` });
  try {
    const without = { runStatus: (command: string, ...rest: [number, ActiveContext, string?]) => linux.runStatus(`getconf() { return 1; }; ${command}`, ...rest) } as unknown as HandlerBridge;
    const files = [await newTempFile(without, "a.md", "hello"), await newTempFile(without, "a.md", "again")] as string[];
    assert.equal(files.every((path) => path.startsWith(`${root}/handler-`)), true);
    assert.notEqual(files[0], files[1]);
    assert.deepEqual(files.map((path) => [readFileSync(path, "utf8"), statSync(path).mode & 0o777, statSync(dirname(path)).mode & 0o777]), [["hello", 0o600, 0o700], ["again", 0o600, 0o700]]);
    for (const path of files) await dropTempFile(without, path);
    assert.deepEqual(readdirSync(root), []);
    assert.equal(await newTempFile(shell({ PATH: "/nowhere" }), "a.md", "x"), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("only a folder made here is ever removed", async () => {
  const ran: string[] = [];
  const said = (answer: string) => ({ home: "/Users/me", runStatus: async (command: string) => (ran.push(command), answer) }) as unknown as HandlerBridge;
  for (const answer of ["Welcome!", "/home/me/a.md", "handler-abcdefgh/a.md", "/tmp/handler-abcdefgh/../a.md", "/tmp/handler-abcdefgh/other"]) assert.equal(await newTempFile(said(answer), "a.md"), null);
  ran.length = 0;
  for (const path of ["/home/me/a.md", "/", "/tmp/handler-abcdefgh"]) await dropTempFile(said(""), path);
  assert.deepEqual(ran, []);
});

test("a path without a slash in front is looked for on that computer, from its folder or home", async () => {
  const seen: string[] = [];
  const say = async (path: string) => void seen.push(path);
  const own = { openPath: say, readFileData: say, readSheet: say, gitInfo: say, request: async (_method: string, params: { path: string }) => void seen.push(params.path) } as unknown as HandlerBridge;
  const place = { cwd: "/box:/work/a/" as string | null, home: "/home/me" as string | null };
  const far = farBridge(own, { id: ID, name: () => "box", home: () => place.home, cwd: () => place.cwd });
  const all = async (path: string) => {
    seen.length = 0;
    await far.openPath(path, null, null);
    await far.readFileData(path);
    await far.readSheet(path, 0);
    await far.gitInfo(path);
    assert.equal(new Set(seen).size, 1);
    return seen[0];
  };
  assert.equal(await all("Users/me/a.pdf"), "/box:/work/a/Users/me/a.pdf");
  assert.equal(await all("~/a.pdf"), "/box:/home/me/a.pdf");
  assert.equal(await all("../a.pdf"), "/box:/work/a/../a.pdf");
  assert.equal(await all(""), "/box:/work/a/");
  assert.equal(await all("/other:/etc/hosts"), "/box:/other:/etc/hosts");
  assert.equal(await all("C:\\a.pdf"), "/box:/work/a/C:\\a.pdf");
  place.cwd = null;
  assert.equal(await all("Users/me/a.pdf"), "/box:/home/me/Users/me/a.pdf");
  place.home = null;
  assert.equal(await all("Users/me/a.pdf"), "/box:/Users/me/a.pdf");
  await far.request("ext.fs.read", { path: "src/a.ts" });
  assert.equal(seen.at(-1), "src/a.ts");
});
