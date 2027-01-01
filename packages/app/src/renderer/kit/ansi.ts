const BASE = ["var(--hd-ansi-0, #1e2127)", "var(--hd-ansi-1, #e06c75)", "var(--hd-ansi-2, #98c379)", "var(--hd-ansi-3, #d19a66)", "var(--hd-ansi-4, #61afef)", "var(--hd-ansi-5, #c678dd)", "var(--hd-ansi-6, #56b6c2)", "var(--hd-ansi-7, #abb2bf)"];
const BRIGHT = ["var(--hd-ansi-8, #5c6370)", "var(--hd-ansi-9, #ff7b86)", "var(--hd-ansi-10, #b5e890)", "var(--hd-ansi-11, #f0c674)", "var(--hd-ansi-12, #82c4ff)", "var(--hd-ansi-13, #e099ff)", "var(--hd-ansi-14, #7fd8e3)", "var(--hd-ansi-15, #ffffff)"];

function color256(n: number): string {
  if (n < 8) return BASE[n]!;
  if (n < 16) return BRIGHT[n - 8]!;
  if (n < 232) {
    const v = n - 16;
    const steps = [0, 95, 135, 175, 215, 255];
    return `rgb(${steps[Math.floor(v / 36)]},${steps[Math.floor(v / 6) % 6]},${steps[v % 6]})`;
  }
  const gray = 8 + (n - 232) * 10;
  return `rgb(${gray},${gray},${gray})`;
}

interface Style {
  fg: string | null;
  bg: string | null;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  inverse: boolean;
}

function fresh(): Style {
  return { fg: null, bg: null, bold: false, dim: false, italic: false, underline: false, inverse: false };
}

function apply(style: Style, codes: number[]): void {
  for (let i = 0; i < codes.length; i += 1) {
    const c = codes[i]!;
    if (c === 0) Object.assign(style, fresh());
    else if (c === 1) style.bold = true;
    else if (c === 2) style.dim = true;
    else if (c === 3) style.italic = true;
    else if (c === 4) style.underline = true;
    else if (c === 7) style.inverse = true;
    else if (c === 22) style.bold = style.dim = false;
    else if (c === 23) style.italic = false;
    else if (c === 24) style.underline = false;
    else if (c === 27) style.inverse = false;
    else if (c >= 30 && c <= 37) style.fg = BASE[c - 30]!;
    else if (c === 39) style.fg = null;
    else if (c >= 40 && c <= 47) style.bg = BASE[c - 40]!;
    else if (c === 49) style.bg = null;
    else if (c >= 90 && c <= 97) style.fg = BRIGHT[c - 90]!;
    else if (c >= 100 && c <= 107) style.bg = BRIGHT[c - 100]!;
    else if ((c === 38 || c === 48) && codes[i + 1] === 5) {
      const value = color256(codes[i + 2] ?? 0);
      if (c === 38) style.fg = value;
      else style.bg = value;
      i += 2;
    } else if ((c === 38 || c === 48) && codes[i + 1] === 2) {
      const value = `rgb(${codes[i + 2] ?? 0},${codes[i + 3] ?? 0},${codes[i + 4] ?? 0})`;
      if (c === 38) style.fg = value;
      else style.bg = value;
      i += 4;
    }
  }
}

function span(text: string, style: Style): Node {
  if (!style.fg && !style.bg && !style.bold && !style.dim && !style.italic && !style.underline && !style.inverse) return document.createTextNode(text);
  const node = document.createElement("span");
  node.textContent = text;
  const fg = style.inverse ? style.bg ?? "var(--hd-bg)" : style.fg;
  const bg = style.inverse ? style.fg ?? "var(--hd-text)" : style.bg;
  if (fg) node.style.color = fg;
  if (bg) node.style.backgroundColor = bg;
  if (style.bold) node.style.fontWeight = "bold";
  if (style.dim) node.style.opacity = "0.6";
  if (style.italic) node.style.fontStyle = "italic";
  if (style.underline) node.style.textDecoration = "underline";
  return node;
}

export function ansiToFragment(input: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const style = fresh();
  const pattern = /\x1b\[([0-9;]*)m|\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
  let last = 0;
  for (const match of input.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) fragment.appendChild(span(input.slice(last, index), style));
    if (match[1] !== undefined && match[0].endsWith("m")) apply(style, match[1] === "" ? [0] : match[1].split(";").map((v) => Number(v || 0)));
    last = index + match[0].length;
  }
  if (last < input.length) fragment.appendChild(span(input.slice(last), style));
  return fragment;
}

export function diffFragment(text: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  for (const line of text.split("\n")) {
    const color = line.startsWith("+") ? BASE[2] : line.startsWith("-") ? BASE[1] : line.startsWith("@@") ? BASE[6] : null;
    const node = document.createElement("span");
    node.textContent = `${line}\n`;
    if (color) node.style.color = color;
    fragment.appendChild(node);
  }
  return fragment;
}
