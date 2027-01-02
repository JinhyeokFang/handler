const INITIALS = ["ㄱ", "ㄲ", "ㄴ", "ㄷ", "ㄸ", "ㄹ", "ㅁ", "ㅂ", "ㅃ", "ㅅ", "ㅆ", "ㅇ", "ㅈ", "ㅉ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ"];
const VOWELS = ["ㅏ", "ㅐ", "ㅑ", "ㅒ", "ㅓ", "ㅔ", "ㅕ", "ㅖ", "ㅗ", "ㅘ", "ㅙ", "ㅚ", "ㅛ", "ㅜ", "ㅝ", "ㅞ", "ㅟ", "ㅠ", "ㅡ", "ㅢ", "ㅣ"];
const FINALS = ["", "ㄱ", "ㄲ", "ㄳ", "ㄴ", "ㄵ", "ㄶ", "ㄷ", "ㄹ", "ㄺ", "ㄻ", "ㄼ", "ㄽ", "ㄾ", "ㄿ", "ㅀ", "ㅁ", "ㅂ", "ㅄ", "ㅅ", "ㅆ", "ㅇ", "ㅈ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ"];
const PAIRS = { ㄲ: "ㄱㄱ", ㄸ: "ㄷㄷ", ㅃ: "ㅂㅂ", ㅆ: "ㅅㅅ", ㅉ: "ㅈㅈ", ㄳ: "ㄱㅅ", ㄵ: "ㄴㅈ", ㄶ: "ㄴㅎ", ㄺ: "ㄹㄱ", ㄻ: "ㄹㅁ", ㄼ: "ㄹㅂ", ㄽ: "ㄹㅅ", ㄾ: "ㄹㅌ", ㄿ: "ㄹㅍ", ㅀ: "ㄹㅎ", ㅄ: "ㅂㅅ" };
const LEFTWARD = new Set(["ㅓ", "ㅔ", "ㅕ", "ㅖ", "ㅝ", "ㅞ"]);

export class Dots {
  constructor() {
    this.set = new Set();
  }
  dot(x, y) {
    this.set.add(`${x},${y}`);
  }
  across(y, from, to) {
    for (let x = from; x <= to; x += 1) this.dot(x, y);
  }
  down(x, from, to) {
    for (let y = from; y <= to; y += 1) this.dot(x, y);
  }
  slope(x0, y0, x1, y1) {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    for (let i = 0; i <= steps; i += 1) this.dot(Math.round(x0 + ((x1 - x0) * i) / (steps || 1)), Math.round(y0 + ((y1 - y0) * i) / (steps || 1)));
  }
  list() {
    return [...this.set].map((each) => each.split(",").map(Number));
  }
}

function legs(d, x, y, w, h) {
  const left = x + Math.floor((w - 1) / 2);
  const right = x + Math.ceil((w - 1) / 2);
  const neck = h > 5 ? 2 : 1;
  d.down(left, y, y + neck - 1);
  d.down(right, y, y + neck - 1);
  d.slope(left, y + neck - 1, x, y + h - 1);
  d.slope(right, y + neck - 1, x + w - 1, y + h - 1);
}

function ring(d, x, y, w, h) {
  const cut = w > 3 && h > 3 ? 1 : w > 3 ? 1 : 0;
  d.across(y, x + cut, x + w - 1 - cut);
  d.across(y + h - 1, x + cut, x + w - 1 - cut);
  d.down(x, y + (h > 3 ? 1 : cut), y + h - 1 - (h > 3 ? 1 : cut));
  d.down(x + w - 1, y + (h > 3 ? 1 : cut), y + h - 1 - (h > 3 ? 1 : cut));
}

export function consonant(d, letter, x, y, w, h) {
  const pair = PAIRS[letter];
  if (pair) {
    const gap = w > 6 ? 1 : 0;
    const half = Math.floor((w - gap) / 2);
    consonant(d, pair[0], x, y, half, h);
    consonant(d, pair[1], x + w - half, y, half, h);
    return;
  }
  const r = x + w - 1;
  const b = y + h - 1;
  const m = y + Math.floor((h - 1) / 2);
  const mid = x + Math.floor((w - 1) / 2);
  switch (letter) {
    case "ㄱ": d.across(y, x, r); d.down(r, y, b); break;
    case "ㄴ": d.down(x, y, b); d.across(b, x, r); break;
    case "ㄷ": d.across(y, x, r); d.down(x, y, b); d.across(b, x, r); break;
    case "ㄹ": d.across(y, x, r); d.down(r, y, m); d.across(m, x, r); d.down(x, m, b); d.across(b, x, r); break;
    case "ㅁ": d.across(y, x, r); d.across(b, x, r); d.down(x, y, b); d.down(r, y, b); break;
    case "ㅂ": d.down(x, y, b); d.down(r, y, b); d.across(m, x, r); d.across(b, x, r); break;
    case "ㅅ": legs(d, x, y, w, h); break;
    case "ㅇ": ring(d, x, y, w, h); break;
    case "ㅈ": d.across(y, x, r); legs(d, x, y + 1, w, h - 1); break;
    case "ㅊ": d.across(y, mid, w % 2 ? mid : mid + 1); d.across(y + 1, x, r); legs(d, x, y + 2, w, h - 2); break;
    case "ㅋ": d.across(y, x, r); d.down(r, y, b); d.across(m, x, r); break;
    case "ㅌ": d.across(y, x, r); d.down(x, y, b); d.across(m, x, r); d.across(b, x, r); break;
    case "ㅍ": d.across(y, x, r); d.across(b, x, r); d.down(x + Math.max(1, Math.floor(w / 4)), y, b); d.down(r - Math.max(1, Math.floor(w / 4)), y, b); break;
    case "ㅎ": d.across(y, mid, w % 2 ? mid : mid + 1); d.across(y + 1, x, r); ring(d, x + (w > 6 ? 2 : 0), y + (h > 7 ? 3 : 2), w > 6 ? w - 4 : w, h - (h > 7 ? 3 : 2)); break;
  }
}

function stems(d, vowel, bottom) {
  const mid = Math.floor(bottom / 2);
  const two = bottom > 8 ? 2 : 1;
  const arm = (y, from, to) => d.across(y, from, to);
  switch (vowel) {
    case "ㅏ": d.down(9, 0, bottom); arm(mid, 10, 11); break;
    case "ㅐ": d.down(8, 0, bottom); d.down(11, 0, bottom); arm(mid, 9, 10); break;
    case "ㅑ": d.down(9, 0, bottom); arm(mid - two, 10, 11); arm(mid + two, 10, 11); break;
    case "ㅒ": d.down(8, 0, bottom); d.down(11, 0, bottom); arm(mid - two, 9, 10); arm(mid + two, 9, 10); break;
    case "ㅓ": d.down(10, 0, bottom); arm(mid, 7, 9); break;
    case "ㅔ": d.down(9, 0, bottom); d.down(11, 0, bottom); arm(mid, 7, 8); break;
    case "ㅕ": d.down(10, 0, bottom); arm(mid - two, 7, 9); arm(mid + two, 7, 9); break;
    case "ㅖ": d.down(9, 0, bottom); d.down(11, 0, bottom); arm(mid - two, 7, 8); arm(mid + two, 7, 8); break;
    case "ㅣ": d.down(10, 0, bottom); break;
  }
}

const RIGHT = { ㅘ: "ㅏ", ㅙ: "ㅐ", ㅚ: "ㅣ", ㅝ: "ㅓ", ㅞ: "ㅔ", ㅟ: "ㅣ", ㅢ: "ㅣ" };
const LOW = { ㅗ: "ㅗ", ㅛ: "ㅛ", ㅜ: "ㅜ", ㅠ: "ㅠ", ㅡ: "ㅡ", ㅘ: "ㅗ", ㅙ: "ㅗ", ㅚ: "ㅗ", ㅝ: "ㅜ", ㅞ: "ㅜ", ㅟ: "ㅜ", ㅢ: "ㅡ" };

function floor(d, vowel, closed, narrow) {
  const from = 0;
  const to = narrow ? 7 : 11;
  const near = narrow ? 3 : 5;
  const far = narrow ? 3 : 6;
  const top = closed ? 5 : 8;
  if (vowel === "ㅡ") return d.across(closed ? 6 : 10, from, to);
  if (vowel === "ㅗ" || vowel === "ㅛ") {
    const bar = closed ? 7 : 11;
    d.across(bar, from, to);
    if (vowel === "ㅗ") d.down(near, top, bar);
    else {
      d.down(near - 2, top, bar);
      d.down(far + 2, top, bar);
    }
    return undefined;
  }
  const bar = closed ? 6 : 9;
  d.across(bar, from, to);
  if (vowel === "ㅜ") d.down(near, bar, closed ? 7 : 12);
  else {
    d.down(near - 2, bar, closed ? 7 : 12);
    d.down(far + 2, bar, closed ? 7 : 12);
  }
  return undefined;
}

export const shapeOf = (vowel) => (RIGHT[vowel] ? (LEFTWARD.has(vowel) ? "both-left" : "both") : LOW[vowel] ? "low" : LEFTWARD.has(vowel) ? "right-left" : vowel === "ㅐ" || vowel === "ㅒ" ? "right-tight" : "right");

export function initialDots(letter, shape, closed) {
  const d = new Dots();
  const pair = letter in PAIRS;
  if (shape === "low") consonant(d, letter, 1, closed ? 0 : 1, 10, closed ? (["ㄹ", "ㅊ", "ㅌ", "ㅎ"].includes(letter) ? 5 : 4) : 6);
  else if (shape.startsWith("both")) consonant(d, letter, 0, 0, pair && shape === "both" ? 7 : 6, closed ? (["ㄹ", "ㅊ", "ㅌ", "ㅎ"].includes(letter) ? 5 : 4) : 7);
  else consonant(d, letter, 0, closed ? 0 : 2, pair && shape !== "right-left" ? 7 : shape === "right" ? 7 : 6, closed ? 7 : 9);
  return d.list();
}

export function vowelDots(vowel, closed) {
  const d = new Dots();
  const right = RIGHT[vowel] ?? (LOW[vowel] ? null : vowel);
  if (LOW[vowel]) floor(d, LOW[vowel], closed, !!RIGHT[vowel]);
  if (right) stems(d, right, closed ? 7 : 12);
  return d.list();
}

export function finalDots(letter) {
  const d = new Dots();
  consonant(d, letter, 1, 9, PAIRS[letter] ? 11 : 10, 5);
  return d.list();
}

export function loneDots(letter) {
  const d = new Dots();
  if (VOWELS.includes(letter)) return vowelDots(letter, false);
  consonant(d, letter, 1, 2, PAIRS[letter] ? 11 : 9, 9);
  return d.list();
}

export { INITIALS, VOWELS, FINALS, PAIRS };
