import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deflateSync, inflateSync } from "node:zlib";
import headless from "@xterm/headless";
import { continued, fixedMark, GraphicsReader, placedCells, placeholderCell } from "@handler/shared/kitty";
import { AFTER_IMAGE, moveAfterImage } from "@handler/shared/kitty-animation";
import { TerminalGraphics } from "./kitty.js";

const RGB = (width: number, height: number) => Buffer.alloc(width * height * 3, 9).toString("base64");

function terminal() {
  const screen = new headless.Terminal({ cols: 40, rows: 10, allowProposedApi: true });
  screen.parser.registerCsiHandler(AFTER_IMAGE, (params) => moveAfterImage(screen, params));
  const buffer = () => screen.buffer.active;
  const replies: string[] = [];
  const cell = () => ({ width: 10, height: 20 });
  const graphics = new TerminalGraphics(
    { mark: () => screen.registerMarker(0) ?? fixedMark(buffer().baseY + buffer().cursorY), column: () => buffer().cursorX, top: () => buffer().baseY, rows: () => screen.rows, alternate: () => buffer().type === "alternate", cell },
    cell,
    (text) => replies.push(text),
  );
  const write = async (data: string) => {
    const steps = graphics.read(data);
    for (const step of steps) screen.write(step.drawn ? "" : step.text, step.drawn);
    await new Promise<void>((resolve) => screen.write("", resolve));
    return steps.map((step) => step.text).join("");
  };
  const places = () => graphics.board.shown().map(({ image, mark, column, columns, rows }) => [image.id, mark.line, column, columns, rows]);
  return { screen, graphics, replies, write, places };
}

test("a command that arrives in pieces is joined, and other characters stay", () => {
  const reader = new GraphicsReader();
  assert.deepEqual(reader.read("ab\x1b_Ga=t,m=1;AA"), ["ab"]);
  assert.deepEqual(reader.read("BB\x1b"), []);
  assert.deepEqual(reader.read("\\cd\x1b"), [{ control: { a: "t", m: "1" }, payload: "AABB" }, "cd"]);
  assert.deepEqual(reader.read("[H"), ["\x1b[H"]);
  assert.deepEqual(reader.read("\x1b_other\x1b\\"), ["\x1b_other\x1b\\"]);
});

test("an unfinished picture command is dropped and the output after it is shown", () => {
  const cut = "before\x1b_Ga=T,f=100,m=1;AAAA";
  const text = (parts: ReturnType<GraphicsReader["read"]>) => parts.map((part) => (typeof part === "string" ? part : part.cut ? "" : "[명령]")).join("");
  for (const [after, seen] of [
    ["\x1b[0m$ ls\r\n", "\x1b[0m$ ls\r\n"],
    ["\x18$ ls\r\n", "$ ls\r\n"],
    ["\x1a$ ls\r\n", "$ ls\r\n"],
    ["가나다", "가나다"],
    ["\x9c$ ls", "$ ls"],
    ["\x1b_Ga=d\x1b\\end", "[명령]end"],
    ["\x1b\x1b[0mend", "\x1b\x1b[0mend"],
  ] as const) {
    assert.equal(text(new GraphicsReader().read(cut + after)), `before${seen}`);
    const reader = new GraphicsReader();
    assert.equal([...(cut + after)].map((letter) => text(reader.read(letter))).join(""), `before${seen}`);
  }
});

test("a picture command that is too long is dropped until it ends", () => {
  const reader = new GraphicsReader();
  const block = "A".repeat(16 * 1024 * 1024);
  assert.deepEqual(reader.read("\x1b_Ga=t;"), []);
  for (let at = 0; at < 5; at += 1) assert.deepEqual(reader.read(block), []);
  assert.deepEqual(reader.read("AA\x1b\\after"), [{ control: {}, payload: "", cut: true }, "after"]);
  assert.deepEqual(reader.read("\x1b_Ga=t;AA\x1b\\"), [{ control: { a: "t" }, payload: "AA" }]);
});

test("when a picture sent in pieces is cut off, the next one starts fresh", async () => {
  const { write, replies, graphics } = terminal();
  await write("\x1b_Ga=t,f=24,s=9,v=9,i=1,m=1;AAAA\x1b\\\x1b_Gm=1;AAAA\x1b[0m");
  await write(`\x1b_Ga=t,f=24,s=2,v=2,i=2;${RGB(2, 2)}\x1b\\`);
  assert.deepEqual(replies, ["\x1b_Gi=2;OK\x1b\\"]);
  assert.deepEqual([...graphics.board.images.keys()], [2]);
});

test("pictures are kept up to 64 MB unpacked, and old ones that aren't placed go first", async () => {
  const { write, graphics, replies } = terminal();
  const flat = deflateSync(Buffer.alloc(2000 * 2000 * 4)).toString("base64");
  const send = (id: number, action = "t") => write(`\x1b_Ga=${action},f=32,o=z,s=2000,v=2000,c=1,r=1,C=1,q=1,i=${id};${flat}\x1b\\`);
  await send(1, "T");
  for (const id of [2, 3, 4]) await send(id);
  assert.deepEqual([...graphics.board.images.keys()], [1, 2, 3, 4]);
  assert.match(await send(5), /a=d,d=I,i=2,q=2/);
  assert.deepEqual([...graphics.board.images.keys()], [1, 3, 4, 5]);
  await write("\x1b_Ga=t,f=32,s=5000,v=5000,i=9;AAAA\x1b\\");
  assert.deepEqual(replies, ["\x1b_Gi=9;ENOMEM: out of memory\x1b\\"]);
});

test("only 4096 placed pictures are kept", async () => {
  const { write, graphics } = terminal();
  await write(`\x1b_Ga=t,f=24,s=2,v=2,i=1,q=2;${RGB(2, 2)}\x1b\\${"\x1b_Ga=p,i=1,q=2,C=1\x1b\\".repeat(5000)}`);
  assert.equal(graphics.board.placements.length, 4096);
  await write(Array.from({ length: 5000 }, (_, at) => `\x1b_Ga=p,U=1,i=1,p=${at + 1},q=2\x1b\\`).join(""));
  assert.equal(graphics.board.virtual.length, 4096);
});

test("sending or deleting many small pictures doesn't take long", async () => {
  const { write, graphics } = terminal();
  const ids = Array.from({ length: 20_000 }, (_, at) => at + 1);
  const started = performance.now();
  await write(ids.map((id) => `\x1b_Ga=t,i=${id},f=24,s=1,v=1,q=2;AAAA\x1b\\`).join(""));
  await write(ids.map((id) => `\x1b_Ga=d,d=I,i=${id},q=2\x1b\\`).join(""));
  const took = performance.now() - started;
  assert.equal(graphics.board.images.size, 0);
  assert.ok(took < 2000, `${Math.round(took)}ms`);
});

test("frames drawn over each other don't grow past the limit", async () => {
  const { write, graphics } = terminal();
  const png = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.from([0, 0, 0, 13]), Buffer.from("IHDR"), Buffer.from([0, 0, 4, 0, 0, 0, 4, 0]), Buffer.alloc(8)]).toString("base64");
  await write(`\x1b_Ga=t,f=100,i=1,q=2;${png}\x1b\\`);
  const part = RGB(1024, 1024);
  for (let at = 0; at < 40; at += 1) await write(`\x1b_Ga=f,i=1,r=1,f=24,s=1024,v=1024,q=2;${part}\x1b\\`);
  const kept = graphics.board.images.get(1)!.patches.reduce((sum, patch) => sum + patch.payload.length, 0);
  assert.ok(kept > 0 && kept <= 64 * 1024 * 1024, String(kept));
});

test("questions are answered, and q limits how much is said", async () => {
  const { write, replies } = terminal();
  await write("\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\");
  await write(`\x1b_Ga=t,f=24,s=2,v=2,i=1,q=1;${RGB(2, 2)}\x1b\\`);
  await write("\x1b_Ga=p,i=99\x1b\\\x1b_Ga=p,i=99,q=2\x1b\\\x1b_Ga=t,f=24,s=9,v=9,i=3;AAAA\x1b\\");
  assert.deepEqual(replies, ["\x1b_Gi=31;OK\x1b\\", "\x1b_Gi=99;ENOENT: image not found\x1b\\", "\x1b_Gi=3;EINVAL: invalid data\x1b\\"]);
});

test("placing a picture moves the cursor to its bottom right, or leaves it with C=1", async () => {
  const { write, places, screen } = terminal();
  await write(`\x1b[3;5H\x1b_Ga=T,f=24,s=25,v=41,i=1;${RGB(25, 41)}\x1b\\`);
  assert.deepEqual(places(), [[1, 2, 4, 3, 3]]);
  assert.deepEqual([screen.buffer.active.cursorY, screen.buffer.active.cursorX], [4, 7]);
  await write(`\x1b[1;1H\x1b_Ga=T,f=24,s=2,v=2,c=4,r=2,C=1,i=2;${RGB(2, 2)}\x1b\\`);
  assert.deepEqual([screen.buffer.active.cursorY, screen.buffer.active.cursorX], [0, 0]);
  await write("\x1b_Ga=d,d=p,x=2,y=2\x1b\\");
  assert.deepEqual(places(), [[1, 2, 4, 3, 3]]);
  await write("\x1b_Ga=p,i=2,C=1\x1b\\\x1b_Ga=d,d=I,i=2\x1b\\");
  assert.equal(places().length, 1);
});

test("pictures on the alternate screen go away with it, and those on the main screen come back", async () => {
  const { write, places } = terminal();
  await write(`\x1b_Ga=T,f=24,s=2,v=2,i=1,C=1;${RGB(2, 2)}\x1b\\`);
  await write(`\x1b[?1049h\x1b_Ga=T,f=24,s=2,v=2,i=2,C=1;${RGB(2, 2)}\x1b\\`);
  assert.deepEqual(places().map(([id]) => id), [2]);
  await write("\x1b_Ga=d,d=I,i=2\x1b\\");
  assert.deepEqual(places(), []);
  await write("\x1b[?1049l");
  assert.deepEqual(places().map(([id]) => id), [1]);
});

test("a picture sent as a temporary file is unpacked and only that file is deleted", async () => {
  const { write } = terminal();
  const folder = mkdtempSync(join(tmpdir(), "kitty-"));
  const temporary = join(folder, "tty-graphics-protocol-1");
  const kept = join(folder, "kept");
  for (const path of [temporary, kept]) writeFileSync(path, Buffer.alloc(12, 5));
  const sent = await write(`\x1b_Ga=t,t=t,f=24,s=2,v=2,i=1;${Buffer.from(temporary).toString("base64")}\x1b\\\x1b_Ga=t,t=t,f=24,s=2,v=2,i=2;${Buffer.from(kept).toString("base64")}\x1b\\`);
  assert.ok(!existsSync(temporary));
  assert.ok(existsSync(kept));
  assert.ok(!sent.includes("t=t"));
  assert.equal(sent.split("a=t,").length, 3);
});

test("placeholder characters give the place of a picture and its pieces", async () => {
  const first = placeholderCell("\u{10EEEE}\u0305\u030D", 42, 0)!;
  assert.deepEqual(first, { image: 42, high: null, placement: 0, row: 0, column: 1 });
  const start = continued(first, null);
  assert.deepEqual(continued(placeholderCell("\u{10EEEE}", 42, 0)!, start), { image: 42, high: 0, placement: 0, row: 0, column: 2 });
  assert.equal(placeholderCell("a", 42, 0), null);
  const { write, places, screen, graphics } = terminal();
  await write(`\x1b_Ga=T,U=1,f=24,s=2,v=2,c=4,r=2,i=42;${RGB(2, 2)}\x1b\\`);
  assert.deepEqual(places(), []);
  assert.equal(screen.buffer.active.cursorX, 0);
  assert.equal(graphics.board.virtualFor(start)?.image.id, 42);
  await write("\x1b_Ga=d,d=I,i=42\x1b\\");
  assert.equal(graphics.board.virtualFor(start), undefined);
  assert.equal(graphics.board.images.size, 0);
});

test("part of a picture is changed, and a window that reconnects gets the changed picture", async () => {
  const { write, graphics, replies } = terminal();
  await write(`\x1b_Ga=t,f=24,s=2,v=2,i=1,q=1;${Buffer.alloc(12, 9).toString("base64")}\x1b\\`);
  const sent = await write(`\x1b_Ga=f,i=1,r=1,X=1,x=1,y=0,s=1,v=1,f=32,q=1;${Buffer.from([1, 2, 3, 255]).toString("base64")}\x1b\\`);
  assert.ok(sent.includes("a=f,i=1,r=1,x=1,y=0,s=1,v=1"));
  const image = graphics.board.images.get(1)!;
  assert.equal(image.patches.length, 1);
  for (let at = 0; at < 64; at += 1) await write(`\x1b_Ga=f,i=1,r=1,x=0,y=1,s=1,v=1,f=24,q=1;${Buffer.from([at, at, at]).toString("base64")}\x1b\\`);
  assert.equal(image.patches.length, 0);
  assert.deepEqual([...inflateSync(Buffer.from(image.payload, "base64"))], [9, 9, 9, 1, 2, 3, 63, 63, 63, 9, 9, 9]);
  await write("\x1b_Ga=f,i=1,r=2,s=1,v=1,f=24;AAAA\x1b\\\x1b_Ga=f,i=1,r=1,x=2,s=1,v=1,f=24;AAAA\x1b\\");
  assert.deepEqual(replies, ["\x1b_Gi=1,r=2;OK\x1b\\", "\x1b_Gi=1,r=1;OK\x1b\\"]);
});

test("a window that reconnects shows the pictures in the same places", async () => {
  const first = terminal();
  await first.write(`\x1b[4;6H\x1b_Ga=T,f=24,s=20,v=20,i=5;${RGB(20, 20)}\x1b\\`);
  const second = terminal();
  await second.write(first.graphics.restore({ row: 1, column: 2 }, 0, 10));
  assert.deepEqual(second.places(), first.places());
  assert.deepEqual([second.screen.buffer.active.cursorY, second.screen.buffer.active.cursorX], [1, 2]);
});

test("control characters in a picture command don't return as input to the pane", async () => {
  const { write, replies } = terminal();
  for (const body of ["a=q,i=1\recho hi\r,s=1,v=1,f=99;AAAA", "a=q,i=1,p=2\r,s=1,v=1,f=99;AAAA", "a=q,i=1,I=3\necho,f=9\r,s=1,v=1;AAAA", "a=q,i=-1,s=1,v=1,f=99;AAAA", "a=q,i=7,s=1,v=1,t=f;L3RtcC9hDWI="]) await write(`\x1b_G${body}\x1b\\`);
  for (const reply of replies) assert.match(reply, /^\x1b_G[iIp=0-9,]+;[\x20-\x7e]+\x1b\\$/);
  assert.ok(replies.length > 0);
  assert.deepEqual(new GraphicsReader().read("\x1b_Ga=t,i=1\rx,toolong=3,m=1;AA\x1b\\"), [{ control: { a: "t", m: "1" }, payload: "AA" }]);
});

test("negative and very large positions are cut to the limit", () => {
  const image = { id: 1, number: 0, width: 100, height: 40 };
  const cell = { width: 10, height: 20 };
  const huge = "4294967295";
  for (const control of [
    { c: huge, r: huge, X: huge, Y: huge, w: huge, h: huge },
    { c: "-5", r: "-5", x: "-9", y: "-9", w: "-1", h: "-1", X: "-7", Y: "-7" },
    { x: huge, y: huge },
    { r: huge, w: "1" },
    { c: huge, h: "1" },
  ] as Record<string, string>[]) {
    const { source, offset, columns, rows } = placedCells(image, control, cell);
    assert.ok([columns, rows].every((count) => count >= 1 && count <= 10_000), JSON.stringify([control, columns, rows]));
    assert.ok(source.x >= 0 && source.y >= 0 && source.width >= 0 && source.height >= 0 && source.x + source.width <= 100 && source.y + source.height <= 40);
    assert.ok(offset.x >= 0 && offset.y >= 0);
  }
});

test("the cursor moves down two screens at most, however many rows are asked for", async () => {
  const { write, screen } = terminal();
  await write(`\x1b_Ga=T,f=24,s=2,v=2,c=1,r=4294967295,i=1;${RGB(2, 2)}\x1b\\`);
  assert.equal(screen.buffer.active.baseY, 10);
  assert.deepEqual([screen.buffer.active.cursorX, screen.buffer.active.cursorY], [1, 9]);
});

test("tightly packed large pictures and pictures of the wrong size are refused", async () => {
  const { write, replies, graphics } = terminal();
  const bomb = deflateSync(Buffer.alloc(64 * 1024 * 1024)).toString("base64");
  const small = deflateSync(Buffer.alloc(3)).toString("base64");
  const png = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.from([0, 0, 0, 13]), Buffer.from("IHDR"), Buffer.from([0, 0, 0x27, 0x11, 0, 0, 0, 1]), Buffer.alloc(8)]);
  const send = (control: string, data: string) => write(`\x1b_Ga=t,i=1,${control};${data}\x1b\\`);
  assert.equal(await send("f=24,o=z,s=2,v=2", bomb), "");
  await send("f=24,o=z,s=2,v=2", small);
  await send("f=24,o=z,s=2,v=2", RGB(2, 2));
  await send("f=24,s=10001,v=1", "AAAA");
  await send("f=24,s=-4,v=-4", RGB(4, 4));
  await send("f=24,s=2,v=2", RGB(2, 3));
  await send("f=100", png.toString("base64"));
  await send("f=100,o=z,s=1,v=1", bomb);
  await send("f=24,t=s,s=1,v=1", "AAAA");
  assert.deepEqual(
    replies.map((reply) => /;(.*)\x1b/.exec(reply)![1]),
    ["EINVAL: invalid data", "EINVAL: invalid data", "EINVAL: decompression failed", "EINVAL: dimensions too large", "EINVAL: dimensions required", "EINVAL: invalid data", "EINVAL: dimensions too large", "EINVAL: invalid data", "EINVAL: unsupported medium"],
  );
  assert.equal(graphics.board.images.size, 0);
});

test("frames joined together look the same as drawing them one by one", async () => {
  const side = 6;
  for (const step of [3, 4]) {
    const { write, graphics } = terminal();
    const wanted = Buffer.alloc(side * side * step, 9);
    await write(`\x1b_Ga=t,f=${step * 8},s=${side},v=${side},i=1,q=2;${wanted.toString("base64")}\x1b\\`);
    for (let at = 0; at < 65; at += 1) {
      const own = at % 3 === 0 ? 4 : 3;
      const replace = at % 2 === 0;
      const size = at === 40 ? side : 1 + (at % 5);
      const left = at === 40 ? 0 : at % (side - size + 1);
      const pixels = Buffer.from(Array.from({ length: size * size * own }, (_, index) => (at * 31 + index * 7) % 256));
      for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
        const from = (y * size + x) * own;
        const to = (y * side + left + x) * step;
        const alpha = own === 4 ? pixels[from + 3]! : 255;
        const share = replace ? 1 : alpha / 255;
        for (let channel = 0; channel < 3; channel += 1) wanted[to + channel] = Math.round(pixels[from + channel]! * share + wanted[to + channel]! * (1 - share));
        if (step === 4) wanted[to + 3] = replace ? alpha : Math.round(alpha + wanted[to + 3]! * (1 - share));
      }
      await write(`\x1b_Ga=f,i=1,r=1,${replace ? "X=1," : ""}x=${left},y=0,s=${size},v=${size},f=${own * 8},q=2;${pixels.toString("base64")}\x1b\\`);
    }
    const image = graphics.board.images.get(1)!;
    assert.equal(image.patches.length, 0);
    assert.deepEqual([...inflateSync(Buffer.from(image.payload, "base64"))], [...wanted]);
  }
});

test("when a picture reaches the right edge, the cursor goes to the start of the next line", async () => {
  for (const [column, columns, rows, at] of [[1, 5, 2, [5, 1]], [36, 4, 2, [39, 1]], [37, 4, 2, [0, 2]], [38, 9, 1, [0, 1]]] as const) {
    const { screen, write } = terminal();
    await write(`\x1b[1;${column}H\x1b_Ga=T,f=24,s=2,v=2,c=${columns},r=${rows},i=1,q=2;${RGB(2, 2)}\x1b\\`);
    assert.deepEqual([screen.buffer.active.cursorX, screen.buffer.active.cursorY], at, `${column} ${columns}`);
  }
});

test("each frame of an animation is answered by number, and a window that reconnects gets every frame and the playing state", async () => {
  const { graphics, replies, write } = terminal();
  await write(`\x1b_Ga=T,f=24,s=2,v=2,i=7;${RGB(2, 2)}\x1b\\`);
  await write(`\x1b_Ga=f,i=7,s=2,v=2,f=24,z=50;${RGB(2, 2)}\x1b\\`);
  await write(`\x1b_Ga=f,i=7,s=1,v=1,f=24,c=2;${RGB(1, 1)}\x1b\\`);
  const started = await write("\x1b_Ga=a,i=7,s=3,v=1\x1b\\");
  assert.match(started, /a=a,i=7,s=3,v=1,q=2|a=a.*s=3/);
  await write("\x1b_Ga=c,i=7,r=3,c=1,w=1,h=1\x1b\\");
  await write("\x1b_Ga=a,i=9,s=3\x1b\\");
  assert.deepEqual(replies, ["\x1b_Gi=7;OK\x1b\\", "\x1b_Gi=7,r=2;OK\x1b\\", "\x1b_Gi=7,r=3;OK\x1b\\", "\x1b_Gi=7;OK\x1b\\", "\x1b_Gi=9;ENOENT: image not found\x1b\\"]);
  const restored = new GraphicsReader().read(graphics.restore({ row: 0, column: 0 }, 0, 10)).flatMap((part) => (typeof part === "string" ? [] : [part.control]));
  assert.deepEqual(restored.map(({ a }) => a).join(""), "tffcaaaap");
  assert.deepEqual(restored.find(({ s, a }) => a === "a" && s)?.s, "3");
});
