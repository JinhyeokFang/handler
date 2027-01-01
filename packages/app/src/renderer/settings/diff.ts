import { tr } from "@handler/shared/i18n";
import { h } from "../layers.js";

const CONTEXT = 3;
const MAX_CELLS = 4_000_000;

export interface DiffLine {
  sign: " " | "+" | "-";
  text: string;
  oldNo: number | null;
  newNo: number | null;
}

function middle(before: string[], after: string[]): { sign: DiffLine["sign"]; text: string }[] {
  const rows = before.length;
  const cols = after.length;
  if (rows * cols > MAX_CELLS) return [...before.map((text) => ({ sign: "-" as const, text })), ...after.map((text) => ({ sign: "+" as const, text }))];
  const width = cols + 1;
  const table = new Uint32Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      table[i * width + j] = before[i] === after[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const out: { sign: DiffLine["sign"]; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < rows || j < cols) {
    if (i < rows && j < cols && before[i] === after[j]) {
      out.push({ sign: " ", text: before[i]! });
      i += 1;
      j += 1;
    } else if (i < rows && (j >= cols || table[(i + 1) * width + j]! >= table[i * width + j + 1]!)) {
      out.push({ sign: "-", text: before[i]! });
      i += 1;
    } else {
      out.push({ sign: "+", text: after[j]! });
      j += 1;
    }
  }
  return out;
}

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before === "" ? [] : before.replace(/\n$/, "").split("\n");
  const b = after === "" ? [] : after.replace(/\n$/, "").split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const parts = [
    ...a.slice(0, head).map((text) => ({ sign: " " as const, text })),
    ...middle(a.slice(head, a.length - tail), b.slice(head, b.length - tail)),
    ...a.slice(a.length - tail).map((text) => ({ sign: " " as const, text })),
  ];
  let oldNo = 0;
  let newNo = 0;
  return parts.map(({ sign, text }) => {
    if (sign !== "+") oldNo += 1;
    if (sign !== "-") newNo += 1;
    return { sign, text, oldNo: sign === "+" ? null : oldNo, newNo: sign === "-" ? null : newNo };
  });
}

export function diffView(before: string, after: string): HTMLElement {
  const lines = diffLines(before, after);
  const box = h("div", { class: "st-diff" });
  const visible = lines.map((_, index) => lines.slice(Math.max(0, index - CONTEXT), index + CONTEXT + 1).some((line) => line.sign !== " "));
  if (!visible.includes(true)) {
    box.append(h("div", { class: "st-diff-gap" }, tr("settings.no_lines_changed")));
    return box;
  }
  let gap = false;
  lines.forEach((line, index) => {
    if (!visible[index]) {
      if (!gap) box.append(h("div", { class: "st-diff-gap" }, "⋯"));
      gap = true;
      return;
    }
    gap = false;
    const kind = line.sign === "+" ? "add" : line.sign === "-" ? "del" : "same";
    box.append(
      h("div", { class: `st-diff-row ${kind}` }, h("span", { class: "st-diff-no" }, String(line.newNo ?? line.oldNo ?? "")), h("span", { class: "st-diff-sign" }, line.sign), h("span", { class: "st-diff-text" }, line.text)),
    );
  });
  return box;
}
