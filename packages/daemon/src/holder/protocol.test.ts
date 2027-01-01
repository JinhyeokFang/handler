import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeFrame, FrameReader, INPUT, TAIL, TAIL_END } from "./protocol.js";

type Frame = [number, number, string];

function readIn(all: Buffer, size: number): Frame[] {
  const frames: Frame[] = [];
  const reader = new FrameReader((kind, id, payload) => frames.push([kind, id, payload.toString("latin1")]));
  for (let at = 0; at < all.length; at += size) reader.push(all.subarray(at, at + size));
  return frames;
}

test("frames come out whole and in order however they are cut", () => {
  const sent: Frame[] = [[TAIL, 1, "a".repeat(30_000)], [TAIL_END, 1, ""], [INPUT, 2, "ls\n"], [TAIL, 70_000, "b".repeat(9)]];
  const all = Buffer.concat(sent.map(([kind, id, text]) => encodeFrame(kind, id, text)));
  for (const size of [1, 8, 9, 10, 8192, all.length]) assert.deepEqual(readIn(all, size), sent);
});

test("a frame that says it is too large is refused as soon as its head arrives", () => {
  const head = encodeFrame(TAIL, 1);
  head.writeUInt32LE(0xffffffff, 5);
  assert.throws(() => readIn(head, head.length), /too large/);
});
