import assert from "node:assert/strict";
import { test } from "node:test";
import { ShellOutput } from "./shell-output.js";

test("a letter split between two chunks stays whole", () => {
  const output = new ShellOutput();
  const bytes = Buffer.from("한글\n");
  output.add(bytes.subarray(0, 2));
  output.add(bytes.subarray(2));
  assert.equal(output.text(), "한글");
});

test("a long output keeps its head and tail", () => {
  const output = new ShellOutput();
  for (let line = 0; line < 100_000; line += 1) output.add(`${line}\n`);
  const text = output.text();
  assert.ok(text.length < 31_000);
  assert.ok(text.startsWith("0\n1\n"));
  assert.ok(text.endsWith("99999"));
  assert.match(text, /… 가운데 [\d,]+자 생략 …/);
});
