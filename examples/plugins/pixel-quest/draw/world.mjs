import { Canvas } from "./canvas.mjs";

const INK = "#2e1a12";

function random(seed) {
  let value = seed;
  return () => (value = (value * 48271) % 2147483647) / 2147483647;
}

function sky() {
  const bands = ["#6fb7ea", "#7fc2ee", "#8fccf1", "#a1d6f4", "#b4e0f6", "#c7e9f7", "#d9f1f6", "#e8f6ef"];
  const c = new Canvas(8, 256);
  for (let y = 0; y < 256; y += 1) {
    const band = Math.floor(y / 32);
    const into = y % 32;
    for (let x = 0; x < 8; x += 1) {
      const next = bands[band + 1] ?? bands[band];
      const mixed = into >= 28 ? (x + y) % 2 === 0 : into >= 24 ? x % 4 === (y % 2) * 2 : false;
      c.dot(x, y, mixed ? next : bands[band]);
    }
  }
  return c;
}

function clouds() {
  const c = new Canvas(240, 90);
  const puff = (x, y, size) => {
    const parts = [[0, 0, 11, 7], [-10, 3, 8, 5], [11, 3, 9, 5], [4, -5, 7, 5], [-4, 4, 15, 4]];
    for (const [dx, dy, rx, ry] of parts) c.disc(x + dx * size, y + dy * size + 1, rx * size, ry * size, "#bfe0ee");
    for (const [dx, dy, rx, ry] of parts) c.disc(x + dx * size, y + dy * size - 1, rx * size, ry * size, "#ffffff");
    c.disc(x - 3 * size, y - 3 * size, 4 * size, 2 * size, "#ffffff");
  };
  puff(36, 30, 1.2);
  puff(128, 58, 0.8);
  puff(196, 24, 1);
  return c;
}

function hills() {
  const c = new Canvas(240, 90);
  const top = (x, tall, wide, shift) => Math.round(tall * (0.5 + 0.5 * Math.sin(((x + shift) / 240) * Math.PI * 2 * wide)));
  for (let x = 0; x < 240; x += 1) {
    const far = 30 - top(x, 20, 2, 20) - top(x, 6, 5, 3);
    for (let y = far + 10; y < 90; y += 1) c.dot(x, y, y < far + 12 ? "#bfe5c8" : (x + y * 3) % 17 === 0 ? "#9ad0a8" : "#a6d9b3");
    const near = 62 - top(x, 18, 3, 60) - top(x, 4, 7, 0);
    for (let y = near; y < 90; y += 1) c.dot(x, y, y < near + 2 ? "#a8dd8c" : (x * 3 + y * 5) % 23 === 0 ? "#6db36a" : "#7fc478");
  }
  return c;
}

function tree(c, x, base, size) {
  const tall = Math.round(14 * size);
  c.box(x - 2, base - tall, 5, tall, INK).box(x - 1, base - tall, 3, tall, "#8a5a34").box(x - 1, base - tall, 1, tall, "#b98048");
  const crown = base - 20 * size;
  for (const [dx, dy, r] of [[-9, 3, 8], [9, 3, 8], [0, -5, 11], [0, 4, 11]]) c.disc(x + dx * size, crown + dy * size, r * size + 1, r * size * 0.85 + 1, INK);
  for (const [dx, dy, r] of [[-9, 3, 8], [9, 3, 8], [0, -5, 11], [0, 4, 11]]) c.disc(x + dx * size, crown + dy * size, r * size, r * size * 0.85, "#3f8f45");
  for (const [dx, dy, r] of [[-9, 1, 6], [8, 0, 6], [-1, -7, 8]]) c.disc(x + dx * size, crown + dy * size, r * size, r * size * 0.7, "#5fb04f");
  for (const [dx, dy, r] of [[-10, -1, 3], [7, -2, 3], [-3, -10, 4]]) c.disc(x + dx * size, crown + dy * size, r * size, r * size * 0.6, "#8ed066");
  for (const [dx, dy] of [[-6, 6], [5, 7], [10, 5], [-12, 5], [2, 1]]) c.box(Math.round(x + dx * size), Math.round(crown + dy * size), 2, 2, "#e8552e");
}

function woods() {
  const c = new Canvas(240, 70);
  const next = random(11);
  for (let x = 0; x < 240; x += 1) {
    const top = 60 + Math.round(2 * Math.sin((x / 240) * Math.PI * 8));
    for (let y = top; y < 70; y += 1) c.dot(x, y, y === top ? "#8ed066" : y < top + 3 ? "#5fb04f" : "#3f8f45");
  }
  tree(c, 34, 62, 1.2);
  tree(c, 86, 63, 0.9);
  tree(c, 196, 62, 1.1);
  for (let i = 0; i < 16; i += 1) {
    const x = Math.floor(next() * 236) + 2;
    const y = 58 + Math.floor(next() * 3);
    c.dot(x, y, "#ffffff").dot(x - 1, y + 1, "#ffffff").dot(x + 1, y + 1, "#ffffff").dot(x, y + 1, "#ffc93c").dot(x, y + 2, "#ffffff");
  }
  c.box(132, 44, 3, 20, INK).box(133, 44, 1, 20, "#b98048").box(120, 42, 28, 12, INK).box(121, 43, 26, 10, "#b07a48").box(121, 43, 26, 1, "#dca870").box(124, 46, 14, 1, INK).box(124, 49, 18, 1, INK);
  return c;
}

function ground() {
  const c = new Canvas(64, 16);
  const next = random(5);
  c.box(0, 0, 64, 16, "#a8713e").box(0, 0, 64, 1, INK).box(0, 1, 64, 2, "#a6e063").box(0, 3, 64, 2, "#63b440");
  for (let x = 0; x < 64; x += 1) {
    const deep = [1, 2, 1, 0, 1, 2, 2, 1][x % 8];
    c.box(x, 5, 1, deep, "#4a9434").dot(x, 5 + deep, "#6b4226");
  }
  for (let i = 0; i < 9; i += 1) {
    const x = Math.floor(next() * 60);
    const y = 9 + Math.floor(next() * 5);
    c.box(x, y, 3, 2, "#c99660").box(x, y + 1, 3, 1, "#7a4b29");
  }
  return c;
}

const KID = { k: INK, n: "#9a643a", N: "#6b3f22", h: "#c98f58", s: "#ffd9b0", S: "#eab184", e: "#2e1a12", r: "#e0554a", g: "#4fa83d", G: "#2f7a34", b: "#4a78c9", B: "#2f4f93", w: "#ffffff", y: "#ffc93c", t: "#7a4b29", x: "#d8453e", z: "#4a90d9" };
const HEAD = ["......kk......", ".....ktk......", "...kkkkkkkk...", "..khnnnnnnnk..", ".khnNnNnNnNnk.", ".knNnNnNnNnNk.", ".kkkkkkkkkkkk.", "..kssssssssk..", "..ksesssseSk..", "..ksesssseSk..", "..krsssssrSk..", "...kkssssSk..."];
const SHUT = HEAD.map((row, y) => (y === 8 ? "..kssssssSSk.." : y === 9 ? "..kseessesek..".slice(0, 14) : row));
const BODY = ["..kggggggGk...", ".kbkgggGGkbk..", ".kbbbbbbbbBk..", "..kbbbbbbBk..."];
const LEGS = {
  stand: ["..kbbkkbBk....", "..kttkkttk....", "..kkk..kkk...."],
  one: ["..kbbkkbBkk...", ".kttk..kttk...", ".kkk....kk...."],
  two: ["...kbbbBk.....", "...kttttk.....", "...kkkkkk....."],
  three: [".kkbBkkbbk....", "..kttk.kttk...", "...kk...kkk..."],
};

function actor(frames) {
  const c = new Canvas(24 * frames.length, 24);
  frames.forEach((draw, at) => draw((x, y, rows) => c.paint(at * 24 + x, y, rows, KID)));
  return c;
}

const kid = (put, legs, up = 0, head = HEAD) => {
  put(5, 5 - up, head);
  put(5, 17 - up, BODY);
  put(5, 21 - up, legs);
};

function actors() {
  const mark = ["kkkk", "kxxk", "kxxk", "kxxk", ".kk.", "kxxk", "kkkk"];
  const star = ["...k...", "..kyk..", "kkyyykk", "kyywyyk", ".kyyyk.", "kyykyyk", "kk...kk"];
  const zed = ["zzzz", "..z.", ".z..", "zzzz"];
  const glass = ["kkkkkk", ".kyyk.", "..kk..", ".kywk.", "kkkkkk"];
  const sleeping = (put) => {
    put(5, 8, SHUT);
    put(5, 19, [".kkggggggGkk..", "kbbbbbbbbbBBk.", "kttkkkkkkkttk.", "kkkk.....kkkk."]);
  };
  return {
    "kid-walk": actor([(put) => kid(put, LEGS.stand), (put) => kid(put, LEGS.one, 1), (put) => kid(put, LEGS.two), (put) => kid(put, LEGS.three, 1)]),
    "kid-ask": actor([(put) => { kid(put, LEGS.stand); put(19, 0, mark); }, (put) => { kid(put, LEGS.stand); put(19, 2, mark); }]),
    "kid-cheer": actor([(put) => kid(put, LEGS.stand), (put) => { kid(put, LEGS.two, 3); put(0, 1, star); }, (put) => { kid(put, LEGS.two, 4); put(17, 0, star); }, (put) => kid(put, LEGS.stand)]),
    "kid-sleep": actor([(put) => { sleeping(put); put(19, 7, zed); }, (put) => { sleeping(put); put(20, 4, zed); }, (put) => { sleeping(put); put(19, 1, zed); }, sleeping]),
    "kid-wait": actor([(put) => { sleeping(put); put(18, 3, glass); }, (put) => { sleeping(put); put(18, 4, glass); }]),
  };
}

function cursors() {
  const arrow = new Canvas(16, 16).paint(0, 0, ["kk..........", "kwk.........", "kwwk........", "kwwwk.......", "kwwwwk......", "kwwwwwk.....", "kwwwwwwk....", "kwwwwwwwk...", "kwwwwkkkk...", "kwwkGgk.....", "kwk.kGgk....", "kk..kGgk....", ".....kGgk...", ".....kkkk..."], KID);
  const hand = new Canvas(16, 16).paint(0, 0, ["....kk......", "...kyyk.....", "...kyyk.....", "...kyyk.....", "...kyykkk...", "...kyykyykk.", ".kkkyykyykyk", "kyykyyyyyyyk", "kyyyyyyyyyyk", ".kyyyyyyyyyk", "..kyyyyyyyyk", "..kyyyyyyyk.", "...kyyyyyyk.", "...kxxxxxxk.", "...kxxxxxxk.", "...kkkkkkkk."], { ...KID, y: "#ffe9b8" });
  return { arrow, hand };
}

function big(source, scale) {
  const c = new Canvas(source.width * scale, source.height * scale);
  for (let y = 0; y < c.height; y += 1)
    for (let x = 0; x < c.width; x += 1) {
      const at = (Math.floor(y / scale) * source.width + Math.floor(x / scale)) * 4;
      c.data.set(source.data.subarray(at, at + 4), (y * c.width + x) * 4);
    }
  return c;
}

export function world() {
  const { arrow, hand } = cursors();
  return { sky: sky(), clouds: clouds(), hills: hills(), woods: woods(), ground: ground(), ...actors(), arrow: big(arrow, 2), hand: big(hand, 2) };
}
