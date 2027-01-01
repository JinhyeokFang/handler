import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig } from "@handler/shared";
import { lineWidth } from "../lines.js";
import { Theme } from "../theme.js";
import { markdownLines } from "./markdown.js";

const theme = new Theme(defaultConfig());
const plain = (text: string, width: number) => markdownLines(text, width, theme).map((line) => line.map((span) => span.text).join("").trimEnd());

test("lists, code and quotes", () => {
  assert.deepEqual(plain("# Title\n\n- one\n- two\n  - deep\n\n1. a\n2. b\n\n> said\n\n```ts\nconst a = 1;\n```", 40), ["Title", "", "• one", "• two", "  • deep", "", "1. a", "2. b", "", "┃ said", "", "▏const a = 1;"]);
});

test("a table keeps its columns, and becomes a list when there is no room", () => {
  const table = "| name | what it does |\n|---|---|\n| one | first thing |\n| two | second thing |";
  assert.deepEqual(plain(table, 40).slice(0, 3), ["name │ what it does", "─────┼─────────────", "one  │ first thing"]);
  assert.ok(markdownLines("| a | b | c | d | e |\n|---|---|---|---|---|\n| long words here | long words here | long words here | long words here | long words here |", 30, theme).every((line) => lineWidth(line) <= 30));
});

test("nothing is wider than the pane", () => {
  const text = "**bold** `code` [link](https://example.com/a/very/long/path/that/does/not/fit) \uac00\ub098\ub2e4\ub77c\ub9c8\ubc14\uc0ac\uc544\uc790\ucc28\uce74\ud0c0\ud30c\ud558";
  assert.ok(markdownLines(text, 18, theme).every((line) => lineWidth(line) <= 18));
});

test("a to-do list has one box and a line break in a table breaks the line", () => {
  assert.deepEqual(plain("- [x] done\n- [ ] later", 40), ["☑ done", "☐ later"]);
  assert.deepEqual(plain("- [x] done\n\n- [ ] later", 40).filter(Boolean), ["☑ done", "☐ later"]);
  assert.deepEqual(plain("| a | b |\n|---|---|\n| one<br>two | x |", 40), ["a   │ b", "────┼──", "one │ x", "two │"]);
});
