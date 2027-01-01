import assert from "node:assert/strict";
import { test } from "node:test";
import { converters, formatOf, toPng } from "./convert.js";

const PRETENDERS = {
  svg: '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><image href="file:///etc/hosts"/></svg>',
  "svg without a heading": '<svg><image href="http://127.0.0.1/x"/></svg>',
  mvg: "push graphic-context\nviewbox 0 0 640 480\nimage over 0,0 0,0 'https://127.0.0.1/x'\npop graphic-context",
  msl: '<?xml version="1.0"?><image><read filename="/etc/hosts"/></image>',
  playlist: "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nfile:///etc/hosts\n#EXT-X-ENDLIST",
  "list of files": "ffconcat version 1.0\nfile '/etc/hosts'",
  postscript: "%!PS-Adobe-3.0\n(/etc/hosts) (r) file",
  pdf: "%PDF-1.7\n",
  "label from a file": "label:@/etc/hosts",
  tiff: "II*\0",
  bmp: "BM\0\0\0\0",
  "sound in the same box as webp": "RIFF\0\0\0\0WAVEfmt ",
  nothing: "",
};

for (const [name, text] of Object.entries(PRETENDERS)) {
  test(`a file that is not a picture of a known kind is not handed to another program: ${name}`, async () => {
    const bytes = Buffer.from(text, "latin1");
    assert.equal(formatOf(bytes), null);
    assert.equal(await toPng(bytes.toString("base64")), null);
  });
}

test("the head of a picture tells its kind", () => {
  const kind = (text: string) => formatOf(Buffer.from(text, "latin1"));
  assert.deepEqual([kind("\x89PNG\r\n\x1a\n...."), kind("\xff\xd8\xff\xe0"), kind("GIF89a"), kind("GIF87a"), kind("RIFF\x01\x02\x03\x04WEBPVP8 ")], ["png", "jpeg", "gif", "gif", "webp"]);
});

test("a picture whose size can't be read, or is far too large, is not converted", async () => {
  assert.equal(await toPng(Buffer.from("\xff\xd8\xff\xe0", "latin1").toString("base64")), null);
  const huge = Buffer.alloc(64);
  huge.write("GIF89a", "latin1");
  huge.writeUInt16LE(65_535, 6);
  huge.writeUInt16LE(65_535, 8);
  assert.equal(await toPng(huge.toString("base64")), null);
});

test("every program is told the kind of the picture and can't reach beyond the file", () => {
  for (const format of ["png", "jpeg", "gif", "webp"] as const) {
    const all = converters("linux", format, "/t/from", "/t/to.png");
    for (const [program, args] of all.filter(([name]) => name !== "ffmpeg")) assert.equal(args[0], `${format}:/t/from[0]`, program);
    const [, args] = all.find(([name]) => name === "ffmpeg")!;
    const before = args.slice(0, args.indexOf("-i"));
    assert.equal(before[before.indexOf("-protocol_whitelist") + 1], "file");
    assert.match(before[before.indexOf("-f") + 1]!, /^(?:png_pipe|jpeg_pipe|gif|webp_pipe)$/);
  }
});
