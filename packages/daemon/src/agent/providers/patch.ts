export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

const AROUND = 3;
const MAX_CELLS = 4_000_000;
const HUNK_HEAD = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function linesOf(text: string): string[] {
  if (text === "") return [];
  return (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
}

function middle(before: string[], after: string[]): string[] {
  const width = after.length + 1;
  if (before.length * after.length > MAX_CELLS) return [...before.map((line) => `-${line}`), ...after.map((line) => `+${line}`)];
  const common = new Uint32Array((before.length + 1) * width);
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      common[i * width + j] = before[i] === after[j] ? common[(i + 1) * width + j + 1]! + 1 : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      out.push(` ${before[i]}`);
      i += 1;
      j += 1;
    } else if (i < before.length && (j >= after.length || common[(i + 1) * width + j]! >= common[i * width + j + 1]!)) {
      out.push(`-${before[i]}`);
      i += 1;
    } else {
      out.push(`+${after[j]}`);
      j += 1;
    }
  }
  return out;
}

function hunk(oldStart: number, newStart: number, lines: string[]): Hunk {
  return {
    oldStart,
    newStart,
    oldLines: lines.filter((line) => !line.startsWith("+")).length,
    newLines: lines.filter((line) => !line.startsWith("-")).length,
    lines,
  };
}

export function hunksBetween(before: string, after: string): Hunk[] {
  const a = linesOf(before);
  const b = linesOf(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const all = [...a.slice(0, head).map((line) => ` ${line}`), ...middle(a.slice(head, a.length - tail), b.slice(head, b.length - tail)), ...a.slice(a.length - tail).map((line) => ` ${line}`)];
  const changed = all.flatMap((line, index) => (line.startsWith(" ") ? [] : [index]));
  const spans: [number, number][] = [];
  for (const at of changed) {
    const last = spans.at(-1);
    if (last && at - AROUND <= last[1]) last[1] = Math.min(all.length, at + AROUND + 1);
    else spans.push([Math.max(0, at - AROUND), Math.min(all.length, at + AROUND + 1)]);
  }
  return spans.map(([from, to]) => {
    const ahead = all.slice(0, from);
    return hunk(ahead.filter((line) => !line.startsWith("+")).length + 1, ahead.filter((line) => !line.startsWith("-")).length + 1, all.slice(from, to));
  });
}

export function hunksOfDiff(diff: string): Hunk[] {
  const out: Hunk[] = [];
  let at: [number, number] | null = null;
  let lines: string[] = [];
  const close = () => {
    if (at) out.push(hunk(at[0], at[1], lines));
    lines = [];
  };
  for (const line of linesOf(diff)) {
    const head = HUNK_HEAD.exec(line);
    if (head) {
      close();
      at = [Number(head[1]), Number(head[2])];
    } else if (at && /^[-+ ]/.test(line)) lines.push(line);
    else if (at && line === "") lines.push(" ");
  }
  close();
  return out;
}

export function wholeFile(text: string, sign: "+" | "-"): Hunk[] {
  const lines = linesOf(text).map((line) => sign + line);
  return lines.length > 0 ? [hunk(1, 1, lines)] : [];
}
