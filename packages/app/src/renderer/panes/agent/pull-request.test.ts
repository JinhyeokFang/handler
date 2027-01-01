import assert from "node:assert/strict";
import { test } from "node:test";
import type { HandlerBridge } from "../../bridge.js";
import { changesPull, pullRequestOf, readPull } from "./pull-request.js";

function fakeBridge(branch: () => string | null) {
  const asked: string[] = [];
  const bridge = {
    home: "/Users/me",
    gitInfo: async () => ({ branch: branch(), ahead: 0, behind: 0 }),
    runStatus: async (_command: string, _seconds: number, { pane_cwd }: { pane_cwd: string }) => {
      asked.push(`${pane_cwd} ${branch()}`);
      return "12 OPEN https://github.com/o/r/pull/12";
    },
  } as unknown as HandlerBridge;
  return { bridge, asked };
}

test("only commands that change a pull request are recognized", () => {
  assert.equal(changesPull("cd /r && git -c a=b push origin x"), true);
  assert.equal(changesPull("gh pr create --draft"), true);
  assert.equal(changesPull("git status && npm run push"), false);
  assert.equal(changesPull(undefined), false);
});

test("one line from gh is read", () => {
  assert.deepEqual(readPull("7 MERGED https://github.com/o/r/pull/7\n"), { number: "7", state: "MERGED", url: "https://github.com/o/r/pull/7" });
  assert.equal(readPull(null), null);
});

test("the same folder and branch isn't asked again until the branch or the pull request changes", async () => {
  let branch: string | null = "a";
  const { bridge, asked } = fakeBridge(() => branch);
  await pullRequestOf(bridge, "p1", "/r1", false);
  await pullRequestOf(bridge, "p2", "/r1", false);
  assert.deepEqual(asked, ["/r1 a"]);
  branch = "b";
  await pullRequestOf(bridge, "p1", "/r1", false);
  await pullRequestOf(bridge, "p1", "/r1", true);
  assert.deepEqual(asked, ["/r1 a", "/r1 b", "/r1 b"]);
});

test("nothing is asked outside a repository", async () => {
  const { bridge, asked } = fakeBridge(() => null);
  assert.equal(await pullRequestOf(bridge, "p1", "/r2", true), null);
  assert.deepEqual(asked, []);
});
