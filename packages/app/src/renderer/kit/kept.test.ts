import assert from "node:assert/strict";
import { test } from "node:test";

let stored: Record<string, string> = {};
Object.assign(globalThis, { window: { setTimeout, clearTimeout, handler: { onPref: () => undefined, readPref: (key: string) => stored[key] ?? null, writePref: (key: string, value: string) => (stored[key] = value) } }, localStorage: { getItem: () => null } });
const { mergeRows, shareWriting } = await import("./kept.js");
const { prefs } = await import("../prefs.js");

const row = (id: string) => ({ id });
const ids = (rows: { id: string }[]) => rows.map(({ id }) => id).join("");

function view(name: string) {
  const state = { rows: [] as { id: string }[], draft: null as string | null };
  const kept = shareWriting<{ id: string }, string>(name, { rows: () => state.rows, draft: () => state.draft, adopt: (rows) => (state.rows = rows), older: () => ({ rows: [row("o")], open: { older: "옛 글" } }) });
  return { state, kept };
}

test("what each side added stays, and what was deleted doesn't come back", () => {
  assert.equal(ids(mergeRows([row("a"), row("b")], [row("a"), row("c")], new Set(["a"]))), "abc");
  assert.equal(ids(mergeRows([row("a"), row("b")], [row("b")], new Set(["a", "b"]))), "b");
  assert.equal(ids(mergeRows([row("b")], [row("a"), row("b")], new Set(["a", "b"]))), "b");
});

test("comments and drafts from both screens stay", () => {
  const one = view("둘");
  const two = view("둘");
  one.state.rows = [row("a")];
  one.state.draft = "하나에서 쓰던 글";
  one.kept.flush();
  assert.equal(ids(two.state.rows), "a");
  two.state.rows = [...two.state.rows, row("b")];
  two.state.draft = "둘에서 쓰던 글";
  two.kept.dispose();
  assert.equal(ids(one.state.rows), "ab");
  one.kept.dispose();
  const next = view("둘");
  assert.equal(ids(next.state.rows), "ab");
  const drafts = [next.kept.takeDraft()];
  const other = view("둘");
  drafts.push(other.kept.takeDraft());
  assert.deepEqual(drafts.sort(), ["둘에서 쓰던 글", "하나에서 쓰던 글"]);
});

test("with several drafts, the one equal to the text handed over is chosen", () => {
  const name = "넘겨받음";
  stored[`handler.kept ${name}`] = JSON.stringify({ rows: [], open: { one: "하나", two: "둘" } });
  assert.equal(view(name).kept.takeDraft("둘"), "둘");
  assert.equal(view(name).kept.takeDraft("없는 글"), "하나");
});

test("comments and edits another app made in the meantime are read again", () => {
  const name = "다시 읽기";
  const key = `handler.kept ${name}`;
  stored[key] = JSON.stringify({ rows: [row("a")], open: { old: "처음" } });
  const one = view(name);
  assert.equal(one.kept.takeDraft("처음"), "처음");
  one.state.draft = "처음";
  stored[key] = JSON.stringify({ rows: [row("a"), row("b")], open: { old: "이어 씀" } });
  prefs.reread();
  assert.equal(ids(one.state.rows), "ab");
  one.kept.dispose();
  const two = view(name);
  assert.equal(two.kept.takeDraft("이어 씀"), "이어 씀");
  assert.equal(ids(two.state.rows), "ab");
});

test("comments sent from one screen leave the other screen too", () => {
  const one = view("보냄");
  const two = view("보냄");
  one.state.rows = [row("a"), row("b")];
  one.kept.flush();
  one.state.rows = [];
  one.kept.flush();
  assert.equal(ids(two.state.rows), "");
  assert.equal(stored["handler.kept 보냄"], "");
});

test("text kept in the old format is read", () => {
  stored = { "handler.kept 옛것": JSON.stringify({ comments: [{}], unfinished: "옛 글" }) };
  const one = view("옛것");
  assert.equal(ids(one.state.rows), "o");
  assert.equal(one.kept.takeDraft(), "옛 글");
});
