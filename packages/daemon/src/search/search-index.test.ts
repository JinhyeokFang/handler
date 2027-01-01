import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IndexerMessage } from "./file-indexer.js";
import { Indexer } from "./indexer.js";
import { Searcher } from "./searcher.js";
import { entryPath } from "./service.js";
import { chatsKept } from "./store.js";

const HOME = process.platform === "win32" ? "USERPROFILE" : "HOME";

const line = (type: string, content: unknown, at: string) => `${JSON.stringify({ type, timestamp: at, cwd: "/work/repo", ...(typeof content === "string" && type === "user" ? { origin: { kind: "human" } } : {}), message: { content } })}\n`;

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > deadline) assert.fail("기다리던 색인이 나오지 않았다");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function place(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "handler-search-index-"));
  const before = { [HOME]: process.env[HOME], CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
  process.env[HOME] = home;
  delete process.env.CLAUDE_CONFIG_DIR;
  const project = join(home, ".claude", "projects", "-work-repo");
  mkdirSync(join(project, "old", "subagents"), { recursive: true });
  const path = join(home, "index", "v1.db");
  const indexers: Indexer[] = [];
  const searchers: Searcher[] = [];
  t.after(async () => {
    for (const each of [...indexers, ...searchers]) each.close();
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });
  const start = async () => {
    const states: IndexerMessage[] = [];
    const indexer = new Indexer(path, (message) => states.push(message));
    indexers.push(indexer);
    indexer.start();
    await until(() => states.at(-1)?.state === "ready");
    return indexer;
  };
  const searcher = new Searcher(path);
  searchers.push(searcher);
  t.after(() => searcher.close());
  const chats = (query: string, file: string | null = null) => searcher.chats({ query, limit: 40, perSession: 3, path: file });
  const counts = (query: string) => Object.fromEntries((chats(query)?.sessions ?? []).map((session) => [session.path.slice(project.length + 1), session.count]));
  return { project, path, start, searcher, chats, counts };
}

test("two letters, case, the end of a message and text after a zero byte are found", async (t) => {
  const { project, start, counts, chats } = place(t);
  writeFileSync(join(project, "a.jsonl"), line("user", "새 우산", "2026-12-01T00:00:00Z") + line("assistant", "앞\0뒤 Hello", "2026-12-02T00:00:00Z") + line("assistant", [{ type: "tool_use", input: { a: "숨은말" } }], "2026-12-03T00:00:00Z"));
  writeFileSync(join(project, "old", "subagents", "b.jsonl"), line("user", "새 우산", "2026-12-04T00:00:00Z"));
  await start();
  assert.deepEqual(counts("우산"), { "a.jsonl": 1 });
  assert.deepEqual(counts("hELLO"), { "a.jsonl": 1 });
  assert.deepEqual(counts("LO"), { "a.jsonl": 1 });
  assert.deepEqual(counts("숨은말"), {});
  assert.deepEqual(counts('"우산"'), {});
  const [session] = chats("새 우")!.sessions;
  assert.equal(session!.cwd, "/work/repo");
  assert.deepEqual(session!.hits, [{ at: "2026-12-01T00:00:00Z", who: "user", text: "새 우산" }]);
});

test("what people said is shown before newer tool output, except inside one talk", async (t) => {
  const { project, start, chats } = place(t);
  const file = join(project, "a.jsonl");
  const result = (index: number) => line("user", [{ type: "tool_result", tool_use_id: `t${index}`, content: `우산 결과 ${index}` }], `2026-12-02T00:00:${10 + index}Z`);
  writeFileSync(file, line("user", "우산 물음", "2026-12-01T00:00:00Z") + Array.from({ length: 20 }, (_, index) => result(index)).join(""));
  await start();
  const whole = chats("우산")!.sessions[0]!;
  assert.deepEqual([whole.count, whole.last_at, whole.hits.map(({ who }) => who)], [21, "2026-12-02T00:00:29Z", ["user", "tool", "tool"]]);
  assert.deepEqual(whole.hits[1]!.tool, "t19");
  assert.deepEqual(chats("우산", file)!.sessions[0]!.hits.map(({ who }) => who), ["tool", "tool", "tool"]);
});

test("added lines, a rewritten file and a removed file are followed", async (t) => {
  const { project, start, counts, chats } = place(t);
  const file = join(project, "a.jsonl");
  const half = line("user", "나뉜 줄", "2026-12-02T00:00:00Z");
  writeFileSync(file, line("user", "처음말", "2026-12-01T00:00:00Z") + half.slice(0, 30));
  await start();
  assert.deepEqual(counts("처음말"), { "a.jsonl": 1 });
  appendFileSync(file, half.slice(30) + line("user", "처음말 다시", "2026-12-03T00:00:00Z"));
  await until(() => counts("처음말")["a.jsonl"] === 2);
  assert.deepEqual(counts("나뉜 줄"), { "a.jsonl": 1 });
  assert.equal(chats("처음말", file)!.sessions[0]!.hits.length, 2);
  writeFileSync(file, line("user", "바뀐말", "2026-12-04T00:00:00Z"));
  await until(() => counts("바뀐말")["a.jsonl"] === 1);
  assert.deepEqual(counts("처음말"), {});
  rmSync(file);
  await until(() => Object.keys(counts("바뀐말")).length === 0);
});

test("the index is kept over a restart and two writers do not add a line twice", async (t) => {
  const { project, path, start, counts } = place(t);
  const file = join(project, "a.jsonl");
  writeFileSync(file, line("user", "그대로", "2026-12-01T00:00:00Z"));
  const other = fork(entryPath("indexer"), [path], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
  t.after(() => other.kill());
  const ready = new Promise((resolve) => other.on("message", resolve));
  const first = await start();
  assert.deepEqual(await ready, { state: "ready" });
  assert.deepEqual(counts("그대로"), { "a.jsonl": 1 });
  for (let i = 0; i < 20; i++) appendFileSync(file, line("user", `그대로 ${i}`, "2026-12-02T00:00:00Z"));
  await until(() => counts("그대로")["a.jsonl"] === 21);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.deepEqual(counts("그대로"), { "a.jsonl": 21 });
  other.kill();
  first.close();
  const inode = statSync(path).ino;
  await start();
  assert.equal(statSync(path).ino, inode);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(counts("그대로"), { "a.jsonl": 21 });
});

test("a damaged index is built again", async (t) => {
  const { project, path, start, counts } = place(t);
  writeFileSync(join(project, "a.jsonl"), line("user", "살아난말", "2026-12-01T00:00:00Z"));
  (await start()).close();
  writeFileSync(path, "this is not a database".repeat(500));
  await start();
  assert.deepEqual(counts("살아난말"), { "a.jsonl": 1 });
});

test("an index says that its talks are all in only after the first full pass", async (t) => {
  const { project, path, start } = place(t);
  writeFileSync(join(project, "a.jsonl"), line("user", "처음", "2026-12-01T00:00:00Z"));
  assert.equal(chatsKept(path), false);
  const indexer = new Indexer(path, () => undefined);
  assert.equal(chatsKept(path), false);
  indexer.close();
  (await start()).close();
  assert.equal(chatsKept(path), true);
});

test("a talk being written is gathered for a second and at once while someone searches", async (t) => {
  const { project, start, counts } = place(t);
  const file = join(project, "a.jsonl");
  writeFileSync(file, line("user", "처음", "2026-12-01T00:00:00Z"));
  const indexer = await start();
  const took = async (word: string) => {
    const from = Date.now();
    appendFileSync(file, line("user", word, "2026-12-02T00:00:00Z"));
    await until(() => counts(word)["a.jsonl"] === 1);
    return Date.now() - from;
  };
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.ok((await took("천천히")) >= 900);
  indexer.hurry(5000);
  assert.ok((await took("서둘러")) < 900);
});

test("the first talk on a new computer is found when the folders appear after the start", async (t) => {
  const { project, start, counts } = place(t);
  rmSync(join(project, "..", "..", ".."), { recursive: true });
  await start();
  mkdirSync(join(project, "..", ".."), { recursive: true });
  await new Promise((resolve) => setTimeout(resolve, 100));
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "a.jsonl"), line("user", "우산", "2026-12-01T00:00:00Z"));
  await until(() => counts("우산")["a.jsonl"] === 1);
  appendFileSync(join(project, "a.jsonl"), line("user", "우산 다시", "2026-12-01T00:01:00Z"));
  await until(() => counts("우산")["a.jsonl"] === 2);
});

test("a talk kept through a link to the talks folder is found on a new computer", async (t) => {
  const { project, path, start, counts } = place(t);
  const talks = join(project, "..");
  rmSync(join(talks, ".."), { recursive: true });
  await start();
  const other = join(path, "..", "..", "other");
  mkdirSync(talks, { recursive: true });
  mkdirSync(other);
  symlinkSync(talks, join(other, "projects"));
  mkdirSync(join(other, "projects", "-work-repo"));
  writeFileSync(join(other, "projects", "-work-repo", "a.jsonl"), line("user", "우산", "2026-12-01T00:00:00Z"));
  await until(() => counts("우산")["a.jsonl"] === 1);
});
