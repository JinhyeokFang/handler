import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conversationText, hitSnippet, matchPattern, searchableWord } from "../search/conversation-text.js";
import { conversationSearch } from "./conversations.js";
import type { ExtHost } from "./host.js";

const line = (type: string, content: unknown, at: string) => JSON.stringify({ type, timestamp: at, cwd: "/work/repo", ...(typeof content === "string" && type === "user" ? { origin: { kind: "human" } } : {}), message: { content } });

test("only spoken text and tool results are searched", () => {
  assert.deepEqual(conversationText(line("user", "안녕", "2026-12-23T00:00:00Z")), { at: "2026-12-23T00:00:00Z", who: "user", text: "안녕" });
  const result = { ...(JSON.parse(line("user", [{ type: "tool_result", tool_use_id: "t1", content: "결과" }], "2026-12-23T00:00:00Z")) as object), uuid: "u1" };
  assert.deepEqual(conversationText(JSON.stringify(result)), { at: "2026-12-23T00:00:00Z", who: "tool", text: "결과", uuid: "u1", tool: "t1" });
  assert.equal(conversationText(line("user", [{ type: "tool_result", content: [{ type: "text", text: "결과" }] }], "2026-12-23T00:00:00Z"))!.who, "tool");
  assert.equal(conversationText(line("assistant", [{ type: "tool_use", input: { a: "x" } }], "2026-12-23T00:00:00Z")), null);
  assert.equal(conversationText("{broken"), null);
  assert.equal(searchableWord('a "긴 낱말" b'), "긴 낱말");
  assert.equal(hitSnippet("앞 A.B 뒤", matchPattern("a.b")), "앞 A.B 뒤");
  assert.equal(hitSnippet("앞 AzB 뒤", matchPattern("a.b")), null);
});

test("a search finds sessions newest first and skips subagents", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "handler-conversations-"));
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = root;
  t.after(() => {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
    rmSync(root, { recursive: true, force: true });
  });
  const word = `찾을낱말${process.pid}`;
  const project = join(root, "projects", "-work-repo");
  mkdirSync(join(project, "old", "subagents"), { recursive: true });
  writeFileSync(join(project, "old.jsonl"), `${line("user", `${word} 하나`, "2026-12-01T00:00:00Z")}\n${line("assistant", `"${word}" 둘`, "2026-12-02T00:00:00Z")}\n`);
  writeFileSync(join(project, "new.jsonl"), `${line("user", `${word} 셋`, "2026-12-03T00:00:00Z")}\n`);
  writeFileSync(join(project, "old", "subagents", "sub.jsonl"), `${line("user", word, "2026-12-04T00:00:00Z")}\n`);
  const host = { sessionPanes: () => new Map([["new", "w1:p1"]]) } as unknown as ExtHost;
  const found = await conversationSearch(host, { query: word });
  assert.deepEqual(found.results.map((entry) => [entry.session_id, entry.pane_id, entry.count, entry.cwd]), [["new", "w1:p1", 1, "/work/repo"], ["old", null, 2, "/work/repo"]]);
  assert.equal(found.results[1]!.hits[0]!.who, "claude");
  const quoted = await conversationSearch(host, { query: `"${word}" 둘` });
  assert.deepEqual(quoted.results.map((entry) => entry.session_id), ["old"]);
  await assert.rejects(conversationSearch(host, { query: "a" }), /두 글자/);
});
