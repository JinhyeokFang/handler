import assert from "node:assert/strict";
import { test } from "node:test";
import { pictureSize } from "./picture-size.js";

const padded = (...bytes: (number | string)[]) => Buffer.concat([...bytes.map((part) => (typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from([part]))), Buffer.alloc(32)]).toString("base64");

test("the size is read from the head of each kind of picture", () => {
  assert.deepEqual(pictureSize(padded(0x89, "PNG\r\n\x1a\n", "\0\0\0\rIHDR", "\0\0\x02\x80", "\0\0\x01\xe0")), { width: 640, height: 480 });
  assert.deepEqual(pictureSize(padded("GIF89a", 0x80, 0x02, 0xe0, 0x01)), { width: 640, height: 480 });
  assert.deepEqual(pictureSize(padded(0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0x01, 0xe0, 0x02, 0x80)), { width: 640, height: 480 });
  assert.deepEqual(pictureSize(padded("RIFF\0\0\0\0WEBPVP8X\0\0\0\0\0\0\0\0", 0x7f, 0x02, 0, 0xdf, 0x01, 0)), { width: 640, height: 480 });
});

test("unknown or cut data has no size", () => {
  assert.equal(pictureSize("AA"), null);
  assert.equal(pictureSize(Buffer.alloc(64).toString("base64")), null);
});
