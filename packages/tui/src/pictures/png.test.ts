import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { smaller } from "./png.js";

function png(width: number, height: number, kind: number, lines: number[][], extra: [string, number[]][] = []): string {
  const chunk = (name: string, body: Buffer) => {
    const named = Buffer.concat([Buffer.from(name, "latin1"), body]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(body.length);
    sum.writeUInt32BE(crc32(named));
    return Buffer.concat([size, named, sum]);
  };
  const head = Buffer.from([0, 0, 0, width, 0, 0, 0, height, 8, kind, 0, 0, 0]);
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), ...extra.map(([name, body]) => chunk(name, Buffer.from(body))), chunk("IDAT", deflateSync(Buffer.from(lines.flat()))), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}

const pixels = async (data: string, most: { width: number; height: number }) => {
  const made = await smaller(data, most);
  return made && { size: [made.width, made.height], data: [...inflateSync(Buffer.from(made.data, "base64"))] };
};

test("neighbouring pixels are mixed when a picture is made smaller", async () => {
  const rgb = png(2, 2, 2, [[0, 0, 0, 0, 200, 0, 0], [0, 100, 0, 0, 100, 0, 0]]);
  assert.deepEqual(await pixels(rgb, { width: 1, height: 1 }), { size: [1, 1], data: [100, 0, 0, 255] });
});

test("every way a line can be written is read", async () => {
  const rows = [[1, 10, 5, 5], [2, 1, 1, 1], [3, 5, 5, 5], [4, 1, 1, 1]];
  const gray = await pixels(png(3, 4, 0, rows), { width: 3, height: 4 });
  assert.deepEqual(gray?.data.filter((_, at) => at % 4 === 0), [10, 15, 20, 11, 16, 21, 10, 18, 24, 11, 19, 25]);
});

test("colors from a table keep what is clear in them", async () => {
  const table = png(2, 1, 3, [[0, 0, 1]], [["PLTE", [255, 0, 0, 0, 0, 255]], ["tRNS", [0]]]);
  assert.deepEqual(await pixels(table, { width: 2, height: 1 }), { size: [2, 1], data: [0, 0, 0, 0, 0, 0, 255, 255] });
});

test("a broken picture is left alone", async () => {
  assert.equal(await smaller(png(4, 4, 2, [[0, 1, 2, 3]]), { width: 1, height: 1 }), null);
  assert.equal(await smaller("AAAA", { width: 1, height: 1 }), null);
});
