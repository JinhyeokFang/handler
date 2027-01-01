import assert from "node:assert/strict";
import { test } from "node:test";
import { afterImageText } from "@handler/shared/kitty-animation";
import { PaneScreen } from "./terminal.js";

test("text after a picture starts below it", async () => {
  const pane = new PaneScreen("w1:p1", 20, 10, 100_000, () => undefined, () => undefined);
  pane.output(`top\r\n${afterImageText(4, 3)}\r\nbelow`);
  await new Promise<void>((resolve) => pane.term.write("", resolve));
  assert.equal(pane.term.buffer.active.getLine(4)?.translateToString(true), "below");
  pane.dispose();
});

const settled = (pane: PaneScreen) => new Promise<void>((resolve) => pane.term.write("", resolve));
const lines = (from: number, count: number) => Array.from({ length: count }, (_, index) => `line${from + index}\r\n`);
const top = (pane: PaneScreen) => pane.term.buffer.active.getLine(pane.term.buffer.active.baseY - pane.offset)?.translateToString(true);

test("what is being read stays in place while output pours in", async () => {
  const pane = new PaneScreen("w1:p1", 20, 10, 100_000, () => undefined, () => undefined);
  pane.output(lines(0, 50).join(""));
  await settled(pane);
  pane.scroll(10);
  const reading = top(pane);
  for (const line of lines(50, 5)) pane.output(line);
  await settled(pane);
  assert.equal(pane.offset, 15);
  assert.equal(top(pane), reading);
  pane.dispose();
});

test("what is being read stays in place when old lines are dropped", async () => {
  const pane = new PaneScreen("w1:p1", 20, 10, 100_000, () => undefined, () => undefined);
  pane.term.options.scrollback = 100;
  pane.output(lines(0, 300).join(""));
  await settled(pane);
  pane.scroll(20);
  const reading = top(pane);
  pane.output(lines(300, 30).join(""));
  await settled(pane);
  assert.equal(top(pane), reading);
  pane.output(lines(330, 500).join(""));
  await settled(pane);
  assert.equal(pane.offset, 100);
  pane.dispose();
});

test("what is being read stays in place after the daemon sends the screen again", async () => {
  const pane = new PaneScreen("w1:p1", 20, 10, 100_000, () => undefined, () => undefined);
  pane.screen(lines(0, 50).join(""), 20, 10);
  await settled(pane);
  pane.scroll(10);
  const reading = top(pane);
  pane.screen(lines(0, 60).join(""), 20, 10);
  await settled(pane);
  assert.equal(top(pane), reading);
  pane.dispose();
});
