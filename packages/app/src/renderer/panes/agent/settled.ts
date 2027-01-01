const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
const STARTS_BLOCK = /^(?:[^\s*+\-\d>=<[\]]|\*\*)/;

export function settledLength(text: string, from = 0): number {
  let settled = from;
  let fence: string | null = null;
  let outer = false;
  let afterBlank = false;
  for (let at = from; at < text.length; ) {
    const end = text.indexOf("\n", at);
    const line = text.slice(at, end < 0 ? text.length : end);
    if (fence === null && afterBlank && STARTS_BLOCK.test(line)) settled = at;
    if (end < 0) break;
    const mark = FENCE.exec(line);
    if (fence === null) {
      if (mark && !(mark[1]![0] === "`" && mark[2]!.includes("`"))) {
        fence = mark[1]!;
        outer = line.startsWith(fence);
        if (outer) settled = at;
      }
    } else if (mark && mark[1]![0] === fence[0] && mark[1]!.length >= fence.length && !mark[2]!.trim() && !(outer && /^\s{4}/.test(line))) {
      fence = null;
      if (outer) settled = end + 1;
    }
    afterBlank = !line.trim();
    at = end + 1;
  }
  return settled;
}
