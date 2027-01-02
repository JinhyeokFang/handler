import assert from "node:assert/strict";
import { test } from "node:test";
import { afterImageText } from "@handler/shared/kitty-animation";
import { Grid } from "../grid.js";
import { rectsOf } from "../pictures/canvas.js";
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

const ID = 7;
const TRANSMIT = `\x1b_Ga=t,i=${ID},f=32,s=40,v=40,q=2;AAAA\x1b\\`;
const drawingPane = (again = () => undefined as void) => new PaneScreen("w1:p1", 20, 6, 100_000, () => undefined, () => undefined, { draws: () => true, cell: () => ({ width: 10, height: 20 }) }, again);
const AREA = { x: 3, y: 1, width: 20, height: 6 };
const COLORS = { selection: 0, match: 0, current: 0 };
const painted = (pane: PaneScreen) => {
  const grid = new Grid(30, 8);
  pane.draw(grid, AREA, true, COLORS);
  return grid;
};
const spots = (grid: Grid) => [...rectsOf(grid).values()].flat().map(({ x, y, width, height }) => `${x},${y} ${width}x${height}`);

test("a picture of a program stands where the program put it and moves with the text", async () => {
  const pane = drawingPane();
  pane.output(`top\r\n${TRANSMIT}\x1b_Ga=p,i=${ID},C=1,q=2\x1b\\${afterImageText(4, 2)}\r\nbelow`);
  await settled(pane);
  assert.deepEqual(spots(painted(pane)), ["3,2 4x2"]);
  pane.output(lines(0, 4).join(""));
  await settled(pane);
  assert.deepEqual(spots(painted(pane)), ["3,1 4x1"]);
  pane.scroll(1);
  assert.deepEqual(spots(painted(pane)), ["3,1 4x2"]);
  pane.output("\x1b[2J");
  await settled(pane);
  pane.offset = 0;
  assert.deepEqual(spots(painted(pane)), []);
  pane.dispose();
});

test("the daemon sending the screen again leaves no old picture", async () => {
  const pane = drawingPane();
  pane.output(`${TRANSMIT}\x1b_Ga=p,i=${ID},C=1,q=2\x1b\\`);
  await settled(pane);
  const [old] = painted(pane).pictures;
  pane.screen("plain", 20, 6);
  await settled(pane);
  assert.deepEqual(spots(painted(pane)), []);
  assert.equal(old!.picture.dead, true);
  pane.dispose();
});

test("letters that stand for a picture become the picture, and blanks where none can be drawn", async () => {
  const cell = (row: number, column: number) => `\u{10EEEE}${String.fromCodePoint([0x305, 0x30d][row]!, [0x305, 0x30d, 0x30e, 0x310][column]!)}`;
  const text = `${TRANSMIT}\x1b_Ga=p,U=1,i=${ID},c=4,r=2,q=2\x1b\\${[0, 1].map((row) => `\x1b[38;5;${ID}m${[0, 1, 2, 3].map((column) => cell(row, column)).join("")}\x1b[39m`).join("\r\n")}`;
  const pane = drawingPane();
  pane.output(text);
  await settled(pane);
  const grid = painted(pane);
  assert.equal(grid.pictures.length, 1);
  assert.deepEqual([grid.pictures[0]!.x, grid.pictures[0]!.y, grid.pictures[0]!.columns, grid.pictures[0]!.rows], [3, 1, 4, 2]);
  assert.ok(grid.marks!.some((mark) => mark === 1));
  const plain = new PaneScreen("w1:p1", 20, 6, 100_000, () => undefined, () => undefined);
  plain.output(text);
  await settled(plain);
  assert.equal(painted(plain).pictures.length, 0);
  assert.equal(painted(plain).text.join("").trim(), "");
  pane.dispose();
  plain.dispose();
});
