import assert from "node:assert/strict";
import { test } from "node:test";
import { CLOSE, DATA, frame, FrameReader, RESIZE, sizePayload } from "./frames.js";
import { terminalsIn } from "./records.js";
import { BEHIND_BYTES, FIRST_CREDIT, Stream } from "./stream.js";

function opened() {
  const reader = new FrameReader();
  const got: { kind: number; payload: Buffer }[] = [];
  const stream = new Stream(3, (bytes) => got.push(...reader.push(bytes)));
  const bytes = () => got.filter(({ kind }) => kind === DATA).reduce((sum, { payload }) => sum + payload.length, 0);
  const grant = (count: number) => {
    const payload = Buffer.alloc(4);
    payload.writeUInt32LE(count);
    stream.grant(payload);
  };
  return { stream, got, bytes, grant };
}

test("frames are read whole from any cut", () => {
  const sent = Buffer.concat([frame(0, DATA, Buffer.from("가나")), frame(7, CLOSE), frame(1, RESIZE, sizePayload(45, 30))]);
  for (const step of [1, 5, sent.length]) {
    const reader = new FrameReader();
    const got = [];
    for (let at = 0; at < sent.length; at += step) got.push(...reader.push(sent.subarray(at, at + step)));
    assert.deepEqual(got.map(({ channel, kind, payload }) => [channel, kind, payload.toString("hex")]), [[0, DATA, Buffer.from("가나").toString("hex")], [7, CLOSE, ""], [1, RESIZE, "2d001e00"]]);
  }
  const huge = frame(1, DATA);
  huge.writeUInt32LE(0xffffffff, 5);
  assert.throws(() => new FrameReader().push(huge));
});

test("a stream sends no more than its credit and goes on when more comes", () => {
  const { stream, bytes, grant } = opened();
  stream.push(Buffer.alloc(FIRST_CREDIT + 100));
  assert.equal(bytes(), FIRST_CREDIT);
  assert.equal(stream.busy, true);
  grant(60);
  assert.equal(bytes(), FIRST_CREDIT + 60);
  grant(FIRST_CREDIT);
  assert.equal(bytes(), FIRST_CREDIT + 100);
  assert.equal(stream.busy, false);
});

test("a stream that fell behind drops what it has not started", () => {
  const { stream, got, grant } = opened();
  stream.push(Buffer.alloc(FIRST_CREDIT + 10, "a"));
  stream.push(Buffer.alloc(BEHIND_BYTES, "b"));
  assert.equal(stream.behind, true);
  stream.drop();
  assert.equal(stream.behind, false);
  stream.push(Buffer.from("new"));
  grant(FIRST_CREDIT);
  const text = Buffer.concat(got.map(({ payload }) => payload)).toString();
  assert.equal(text.length, FIRST_CREDIT + 13);
  assert.ok(text.endsWith("aaanew") && !text.includes("b"));
});

test("a stream says when what it sent was taken", () => {
  const { stream, grant } = opened();
  const landed: string[] = [];
  stream.push(Buffer.from("12345"));
  stream.whenLanded(() => landed.push("first"));
  grant(4);
  assert.deepEqual(landed, []);
  grant(1);
  assert.deepEqual(landed, ["first"]);
});

test("terminals are found anywhere in a layout", () => {
  assert.deepEqual(terminalsIn({ type: "row", children: [{ content: { terminal: "t1" } }, { type: "column", children: [{ content: { mod: "x" } }, { content: { terminal: "t2" } }] }] }), ["t1", "t2"]);
  assert.deepEqual(terminalsIn(null), []);
});
