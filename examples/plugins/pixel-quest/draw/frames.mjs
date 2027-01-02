import { Canvas } from "./canvas.mjs";

const INK = "#2e1a12";

function random(seed) {
  let value = seed;
  return () => (value = (value * 16807) % 2147483647) / 2147483647;
}

function bevel(size, { face, high, low, ink = INK, cut = 1, w = size }) {
  const c = new Canvas(w, size).box(0, 0, w, size, ink).box(1, 1, w - 2, size - 2, face);
  c.box(1, 1, w - 2, 1, high).box(1, 1, 1, size - 2, high).box(1, size - 2, w - 2, 1, low).box(w - 2, 1, 1, size - 2, low);
  return c.cut(cut);
}

function paper(size, { face = "#f8ebc8", high = "#fffaea", low = "#dcc08a", edge = "#8a5a34", ink = INK, cut = 2 } = {}) {
  const c = new Canvas(size, size).box(0, 0, size, size, ink).box(1, 1, size - 2, size - 2, edge).box(2, 2, size - 4, size - 4, face);
  c.box(2, 2, size - 4, 1, high).box(2, size - 3, size - 4, 1, low).box(size - 3, 2, 1, size - 4, low);
  c.cut(cut);
  for (const [x, y] of [[cut, cut - 1], [cut - 1, cut]]) for (const [i, j] of [[x, y], [size - 1 - x, y], [x, size - 1 - y], [size - 1 - x, size - 1 - y]]) c.dot(i, j, ink);
  return c;
}

function gold(c) {
  const { width: w, height: h } = c;
  const corner = ["kkkkk...", "kyyyyk..", "kyoookk.", "kyokkk..", "kyok....", ".kk.....", "..k.....", "........"];
  const colors = { k: INK, y: "#ffd75e", o: "#d98b23" };
  corner.forEach((row, y) => [...row].forEach((each, x) => {
    if (each === ".") return;
    for (const [i, j] of [[x, y], [w - 1 - x, y], [x, h - 1 - y], [w - 1 - x, h - 1 - y]]) c.dot(i, j, colors[each]);
  }));
  return c;
}

function planks() {
  const c = new Canvas(64, 64);
  const next = random(7);
  for (let row = 0; row < 4; row += 1) {
    const face = ["#5f3b24", "#623d25", "#5b3922", "#603c24"][row];
    c.box(0, row * 16, 64, 16, face).box(0, row * 16, 64, 1, "#6d462c").box(0, row * 16 + 15, 64, 1, "#46291a");
    for (let i = 0; i < 4; i += 1) {
      const x = Math.floor(next() * 64);
      const y = row * 16 + 3 + Math.floor(next() * 10);
      const long = 6 + Math.floor(next() * 14);
      for (let k = 0; k < long; k += 1) c.dot((x + k) % 64, y, i % 2 ? "#573520" : "#68432a");
    }
    const joint = (row * 27 + 9) % 64;
    c.box(joint, row * 16, 1, 16, "#46291a").dot((joint + 3) % 64, row * 16 + 7, "#a07a4a").dot((joint + 61) % 64, row * 16 + 7, "#a07a4a");
  }
  return c;
}

function sign({ face, high, low, nail = "#e8c46a" }) {
  const c = bevel(16, { face, high, low, cut: 2 });
  for (const [x, y] of [[3, 3], [12, 3], [3, 12], [12, 12]]) c.dot(x, y, nail);
  return c;
}

function post() {
  const c = new Canvas(16, 16);
  c.box(11, 0, 5, 16, INK).box(12, 0, 3, 16, "#a8713e").box(12, 0, 1, 16, "#d09a62").box(14, 0, 1, 16, "#6b4226");
  c.box(0, 0, 16, 1, INK);
  return c;
}

function bubble({ face, high, low, edge }) {
  const c = new Canvas(24, 26);
  c.box(0, 0, 24, 22, INK).box(1, 1, 22, 20, edge).box(2, 2, 20, 18, face).box(2, 2, 20, 1, high).box(2, 19, 20, 1, low);
  for (const [x, y] of [[0, 0], [1, 0], [0, 1], [23, 0], [22, 0], [23, 1], [0, 21], [1, 21], [0, 20], [23, 21], [22, 21], [23, 20]]) c.dot(x, y, null);
  for (const [x, y] of [[1, 1], [22, 1], [1, 20], [22, 20]]) c.dot(x, y, INK);
  c.paint(15, 20, ["llll", "kffk", "kffk", ".kfk", "..kk", "...k"], { k: INK, f: face, l: face });
  return c;
}

function slot() {
  const c = new Canvas(12, 12).box(0, 0, 12, 12, INK).box(1, 1, 10, 10, "#fff9e6").box(1, 1, 10, 1, "#c9a874").box(1, 1, 1, 10, "#c9a874").box(1, 10, 10, 1, "#ffffff");
  return c.cut(1);
}

function bar(inside) {
  return new Canvas(9, 9).box(0, 0, 9, 9, INK).box(1, 1, 7, 7, inside).box(1, 1, 7, 2, "#1c100b").cut(1);
}

function fill() {
  return new Canvas(6, 9).box(0, 0, 6, 9, "#f4b62a").box(0, 1, 6, 2, "#fff0a0").box(0, 6, 6, 2, "#d98b23").box(0, 0, 6, 1, INK).box(0, 8, 6, 1, INK);
}

function thumb(face) {
  return bevel(9, { face, high: "#e0ae74", low: "#5a3620", cut: 1 });
}

function quest() {
  const c = new Canvas(28, 32).box(1, 3, 26, 26, INK).box(2, 4, 24, 24, "#f8ebc8").box(2, 26, 24, 2, "#dcc08a");
  for (const y of [0, 26]) c.box(0, y, 28, 6, INK).box(1, y + 1, 26, 4, "#b07a48").box(1, y + 1, 26, 1, "#dca870").box(1, y + 4, 26, 1, "#6b4226").box(0, y, 1, 6, "#8a2f28").box(27, y, 1, 6, "#8a2f28").box(1, y + 1, 2, 4, "#d8453e").box(25, y + 1, 2, 4, "#d8453e");
  return c;
}

function tab(on) {
  const face = on ? "#f8ebc8" : "#83502c";
  const c = new Canvas(16, 16).box(0, 0, 16, 16, INK).box(1, 1, 14, 15, face).box(1, 1, 14, 1, on ? "#fffaea" : "#b07a48").box(14, 2, 1, 14, on ? "#dcc08a" : "#573319");
  for (const [x, y] of [[0, 0], [1, 0], [0, 1], [15, 0], [14, 0], [15, 1]]) c.dot(x, y, null);
  c.dot(1, 1, INK).dot(14, 1, INK);
  if (!on) c.box(1, 15, 14, 1, INK);
  return c;
}

export function frames() {
  return {
    planks: planks(),
    post: post(),
    sign: sign({ face: "#83502c", high: "#b07a48", low: "#573319" }),
    "sign-hover": sign({ face: "#925b33", high: "#c98f58", low: "#63391d" }),
    "sign-on": sign({ face: "#f4c64e", high: "#fff0a8", low: "#c98a22", nail: "#8a5a34" }),
    paper: paper(20),
    card: paper(20, { face: "#fdf3d6", edge: "#c99e5c" }),
    dialog: gold(paper(28, { edge: "#b07a48" })),
    quest: quest(),
    "bubble-me": bubble({ face: "#cfeaa8", high: "#efffd6", low: "#9cc76a", edge: "#5b8f3a" }),
    "bubble-other": paper(20, { face: "#fff8e4", edge: "#c99e5c", cut: 3 }),
    button: bevel(12, { face: "#f3dba4", high: "#fff3cf", low: "#c4955a", cut: 1 }),
    "button-hover": bevel(12, { face: "#ffe9b8", high: "#fffbe8", low: "#d6a868", cut: 1 }),
    "button-main": bevel(12, { face: "#c9432f", high: "#f28a63", low: "#8a2418", cut: 1 }),
    "button-main-hover": bevel(12, { face: "#d9523b", high: "#ffa37c", low: "#98301f", cut: 1 }),
    slot: slot(),
    tab: tab(false),
    "tab-on": tab(true),
    "button-danger": bevel(12, { face: "#f3dba4", high: "#ffb8a0", low: "#a3372b", ink: "#7a1f18", cut: 1 }),
    "switch-on": bevel(9, { face: "#4fa83d", high: "#2f7a34", low: "#8fd06a", cut: 1 }),
    knob: bevel(9, { face: "#fff6dc", high: "#ffffff", low: "#c4955a", cut: 1 }),
    row: new Canvas(10, 10).box(0, 0, 10, 10, "#f4c64e").edge(0, 0, 10, 10, "#8a5a34").box(1, 1, 8, 1, "#fff0a8").cut(1),
    bar: bar("#4c2d1a"),
    fill: fill(),
    thumb: thumb("#b07a48"),
    track: new Canvas(9, 9).box(0, 0, 9, 9, "#4c2d1a").edge(0, 0, 9, 9, INK),
    badge: bevel(10, { face: "#d8453e", high: "#ff9a84", low: "#932a22", cut: 2 }),
    tag: bevel(10, { face: "#e9cf98", high: "#fff3cf", low: "#b98e52", cut: 1 }),
    key: bevel(12, { face: "#fffaea", high: "#ffffff", low: "#b98e52", cut: 1 }),
    code: bevel(12, { face: "#2b2233", high: "#16101c", low: "#4a3c58", cut: 1 }),
  };
}
