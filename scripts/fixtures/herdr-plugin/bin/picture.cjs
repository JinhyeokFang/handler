#!/usr/bin/env node
const { mkdirSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { deflateSync } = require("node:zlib");

const state = process.env.HERDR_PLUGIN_STATE_DIR ?? tmpdir();
const wait = Number(process.env.FIXTURE_WAIT ?? 700);
let heard = "";

function pixels(width, height, paint) {
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) data.set(paint(x, y), (y * width + x) * 3);
  return data;
}

function send(control, data) {
  const text = data.toString("base64");
  for (let at = 0; at < text.length || at === 0; at += 4096) {
    const more = at + 4096 < text.length ? 1 : 0;
    process.stdout.write(`\x1b_G${at === 0 ? `${control},` : ""}m=${more};${text.slice(at, at + 4096)}\x1b\\`);
  }
}

function draw() {
  const red = pixels(120, 80, (x) => [255, x, 0]);
  const blue = pixels(60, 60, (_x, y) => [0, y * 4, 255]);
  const file = join(tmpdir(), `tty-graphics-protocol-fixture-${process.pid}`);
  writeFileSync(file, pixels(40, 40, () => [0, 200, 0]));
  process.stdout.write("\x1b[?1049h\x1b[2J\x1b[Hpicture fixture\r\n");
  process.stdout.write("\x1b[3;3H");
  send("a=T,f=24,s=120,v=80,i=7,c=20,r=6", red);
  process.stdout.write("after");
  process.stdout.write("\x1b[3;40H");
  send("a=T,f=24,o=z,s=60,v=60,i=8,c=10,r=5,C=1", deflateSync(blue));
  process.stdout.write("\x1b[12;3H");
  process.stdout.write(`\x1b_Ga=T,f=24,s=40,v=40,i=9,c=8,r=4,t=t;${Buffer.from(file).toString("base64")}\x1b\\`);
  const marks = ["\u0305", "\u030D", "\u030E", "\u0310"];
  send("a=T,U=1,f=24,s=60,v=60,i=10,c=8,r=4,q=2", blue);
  for (let row = 0; row < 4; row += 1) process.stdout.write(`\x1b[${12 + row};20H\x1b[38;5;10m\u{10EEEE}${marks[row]}${"\u{10EEEE}".repeat(7)}\x1b[39m`);
  process.stdout.write("\x1b[18;3Hd deletes blue, q closes");
}

process.stdin.setRawMode(true);
process.stdin.on("data", (data) => {
  const text = data.toString("latin1");
  heard += text;
  if (text === "p") send("a=f,f=24,s=60,v=80,i=7,r=1,X=1,x=30,y=0,q=2", pixels(60, 80, () => [255, 255, 255]));
  if (text === "d") process.stdout.write("\x1b_Ga=d,d=I,i=8,q=2\x1b\\");
  if (text === "q") {
    process.stdout.write("\x1b[?1049l");
    process.exit(0);
  }
});
process.stdout.write("\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[14t\x1b[16t\x1b[c");
setTimeout(draw, 300);
setTimeout(() => {
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "picture.json"), JSON.stringify({ heard, columns: process.stdout.columns, rows: process.stdout.rows }));
}, 300 + wait);
