import { test } from "node:test";
import assert from "node:assert/strict";
import { readText } from "./live-blocks.js";

test("the text of a part that is not drawn yet reads like the drawn one", () => {
  assert.equal(readText("## 날씨 `rainIcon` **크기**", "heading"), "날씨 rainIcon 크기");
  assert.equal(readText("- [도시](../a.md) 규칙\n  1. `*.ts` 파일", "list"), "도시 규칙\n*.ts 파일");
  assert.equal(readText("```ts\nconst a = `b`;\n```", "code"), "\nconst a = `b`;\n");
  assert.deepEqual(readText("| 이름 | 값 |\n|---|---|\n| a\\|b | 1 |", "table").split("\n").map((cell) => cell.trim()).filter(Boolean), ["이름", "값", "a|b", "1"]);
});
