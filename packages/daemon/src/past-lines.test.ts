import { test } from "node:test";
import assert from "node:assert/strict";
import headless from "@xterm/headless";
import { PastLines } from "./past-lines.js";

const KEPT = 100;
const LIMIT = 5000;

function screen(cols = 40, rows = 10, limit = LIMIT) {
  const terminal = new headless.Terminal({ cols, rows, scrollback: limit, allowProposedApi: true });
  return { terminal, past: new PastLines(terminal, KEPT, () => limit) };
}

function write(terminal: { write(data: string, done: () => void): void }, data: string): Promise<void> {
  return new Promise((resolve) => terminal.write(data, resolve));
}

function lines(count: number, from = 0): string {
  return Array.from({ length: count }, (_, i) => `\x1b[3${i % 8}m할 일 ${from + i}\x1b[0m ${"긴 줄 ".repeat(i % 12)}\r\n`).join("");
}

function rowsOf(terminal: InstanceType<typeof headless.Terminal>): string[] {
  const { active } = terminal.buffer;
  return Array.from({ length: active.length }, (_, row) => `${active.getLine(row)!.isWrapped} ${active.getLine(row)!.translateToString(false)}`);
}

test("packed lines come back exactly as they were on the screen", async () => {
  const plain = screen();
  const packed = screen();
  const text = `${lines(3000)}$ `;
  await write(plain.terminal, text);
  await write(packed.terminal, text);
  while (packed.past.pack());
  assert.ok(packed.past.rows > 0);
  assert.ok(packed.terminal.buffer.active.length < plain.terminal.buffer.active.length / 2);
  const again = screen().terminal;
  await write(again, packed.past.serialize());
  assert.deepEqual(rowsOf(again), rowsOf(plain.terminal));
  assert.deepEqual(rowsOf(packed.past.whole(1).screen), rowsOf(plain.terminal));
  assert.equal(packed.past.rows + packed.terminal.buffer.active.baseY, plain.terminal.buffer.active.baseY);
});

test("the oldest lines leave only when the rest already fills the limit", async () => {
  const { terminal, past } = screen(40, 10, 2500);
  for (let from = 0; from < 8000; from += 1000) {
    await write(terminal, lines(1000, from));
    while (past.pack());
  }
  assert.ok(past.rows + terminal.buffer.active.baseY >= 2500);
  assert.ok(past.rows + terminal.buffer.active.baseY < 5000);
});

test("clearing the scrollback also forgets the packed lines", async () => {
  for (const clear of ["\x1b[3J", "\x1bc"]) {
    const { terminal, past } = screen();
    await write(terminal, lines(3000));
    while (past.pack());
    assert.equal(past.empty, false);
    await write(terminal, clear);
    assert.equal(past.empty, true);
  }
});

test("nothing is packed while a program uses a scroll region or the alternate screen", async () => {
  for (const [enter, leave] of [["\x1b[2;5r", "\x1b[r"], ["\x1b[?1049h", "\x1b[?1049l"]] as const) {
    const { terminal, past } = screen();
    await write(terminal, lines(3000) + enter);
    assert.equal(past.pack(), false);
    await write(terminal, leave);
    assert.equal(past.pack(), true);
  }
});

test("the newest lines come without the older ones", async () => {
  const { terminal, past } = screen();
  await write(terminal, `${lines(3000)}$ `);
  while (past.pack());
  const text = past.latest(20);
  assert.ok(text.includes("할 일 2999") && !text.includes("할 일 2900"));
  const again = screen().terminal;
  await write(again, past.latest(0));
  assert.equal(again.buffer.active.baseY, 0);
});
