import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { test } from "node:test";
import { Pictures } from "./pictures.js";

const DATA = Buffer.from("그림").toString("base64");

test("an address that holds the whole picture is made", async () => {
  const blob = resolveObjectURL(new Pictures().url("a:0", "image/png", DATA))!;
  assert.equal(blob.type, "image/png");
  assert.equal(await blob.text(), "그림");
});

test("reloading keeps a picture's address, and only pictures that are gone are dropped", () => {
  const pictures = new Pictures();
  const kept = pictures.url("a:0", "image/png", DATA);
  const gone = pictures.url("b:0", "image/png", DATA);
  pictures.begin();
  assert.equal(pictures.url("a:0", "image/png", DATA), kept);
  pictures.settle();
  assert.ok(resolveObjectURL(kept));
  assert.equal(resolveObjectURL(gone), undefined);
  assert.notEqual(pictures.url("b:0", "image/png", DATA), gone);
});

test("pictures without a name are dropped after use too", () => {
  const pictures = new Pictures();
  const url = pictures.url(null, "image/png", DATA);
  pictures.clear();
  assert.equal(resolveObjectURL(url), undefined);
});
