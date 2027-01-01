import assert from "node:assert/strict";
import { test } from "node:test";
import { extractReport, reportFileName } from "./report.js";

test("text before the title is dropped", () => {
  assert.equal(extractReport("정리하겠습니다.\n# 보고서\n내용"), "# 보고서\n내용\n");
  assert.equal(extractReport("  "), null);
});

test("the file name keeps the pane name without path characters", () => {
  assert.equal(reportFileName("a/b:c", new Date(2026, 11, 23, 9, 5, 7)), "a-b-c-20261223-090507.md");
});
