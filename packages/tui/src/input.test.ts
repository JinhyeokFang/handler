import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { bytesOf, combosOf, held, InputReader, press, type Input, type KeyPress } from "./input.js";

function read(...chunks: (string | Buffer)[]): Input[] {
  const seen: Input[] = [];
  const reader = new InputReader((input) => seen.push(input), 10);
  for (const chunk of chunks) reader.push(chunk);
  return seen;
}

const key = (input: Input | undefined) => (input as KeyPress).key;

test("letters, hangul split across chunks and controls", () => {
  const hangul = Buffer.from("\ud55c");
  const seen = read("aB", hangul.subarray(0, 1), hangul.subarray(1), "\x02\r\x7f");
  assert.deepEqual(seen.map((input) => [(input as KeyPress).key, (input as KeyPress).text]), [["a", "a"], ["b", "B"], ["\ud55c", "\ud55c"], ["b", ""], ["enter", ""], ["backspace", ""]]);
  assert.equal((seen[3] as KeyPress).mods.ctrl, true);
});

test("arrows, modified arrows, tab back and the newer key codes", () => {
  const seen = read("\x1b[A\x1bOB\x1b[1;5C\x1b[Z\x1b[13;2u\x1b[27u\x1b[99;5u\x1b[27;2;13~\x1b[5~") as KeyPress[];
  assert.deepEqual(seen.map((each) => each.key), ["up", "down", "right", "tab", "enter", "esc", "c", "enter", "pageup"]);
  assert.equal(seen[2]!.mods.ctrl, true);
  assert.equal(seen[3]!.mods.shift, true);
  assert.equal(seen[4]!.mods.shift, true);
  assert.equal(seen[6]!.mods.ctrl, true);
});

test("a sequence cut in the middle waits, and a lone escape is released", async () => {
  const seen: Input[] = [];
  const reader = new InputReader((input) => seen.push(input), 20);
  reader.push("\x1b[");
  reader.push("A");
  assert.equal(key(seen[0]), "up");
  reader.push("\x1b");
  assert.equal(seen.length, 1);
  await sleep(40);
  assert.equal(key(seen[1]), "esc");
});

test("paste is one piece even across chunks, and taps are mouse presses", () => {
  const seen = read("\x1b[200~one\r\ntw", "o\x1b[201", "~\x1b[<0;5;3M\x1b[<0;5;3m\x1b[<64;1;1M");
  assert.deepEqual(seen[0], { type: "paste", text: "one\ntwo" });
  assert.deepEqual(seen.slice(1).map((input) => input.type === "mouse" && [input.action, input.x, input.y, input.direction]), [["down", 4, 2, null], ["up", 4, 2, null], ["wheel", 0, 0, "up"]]);
});

test("answers from the terminal are not typed", () => {
  const seen = read("\x1b[0n\x1b[?1u\x1b]11;rgb:0/0/0\x07x");
  assert.deepEqual(seen.map((input) => (input.type === "answer" ? input.kind : key(input))), ["ready", "kitty", "x"]);
});

test("a hangul letter typed after the prefix means the latin key", () => {
  assert.deepEqual(combosOf(read("\u3142")[0] as KeyPress)[0]!.key, "q");
  assert.deepEqual(combosOf(read("?")[0] as KeyPress)[0], { key: "?", mods: { ctrl: false, alt: false, shift: false, cmd: false } });
});

test("keys go to programs in the form they asked for", () => {
  assert.equal(bytesOf(press("up"), false), "\x1b[A");
  assert.equal(bytesOf(press("up"), true), "\x1bOA");
  assert.equal(bytesOf(press("left", { ctrl: true }), true), "\x1b[1;5D");
  assert.equal(bytesOf(press("c", { ctrl: true }), false), "\x03");
  assert.equal(bytesOf(press("x", { alt: true }), false), "\x1bx");
});

test("ctrl with a hangul letter is the latin key in the same place", () => {
  assert.equal(bytesOf(held("\u314a", { ctrl: true }), false), "\x03");
  assert.equal(bytesOf(read("\x1b[12618;5u")[0] as KeyPress, false), "\x03");
  assert.equal(bytesOf(read("\u314a")[0] as KeyPress, false), "\u314a");
});
