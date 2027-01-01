export const SCORE_MATCH = 16;
export const BONUS_BOUNDARY = 16;
export const BONUS_CAMEL = 12;
export const BONUS_CONSECUTIVE = 16;
export const BONUS_FIRST_CHAR_MULTIPLIER = 2;
export const PENALTY_GAP_START = -3;
export const PENALTY_GAP_EXTENSION = -1;

const NEG = -1_000_000_000;
const DELIMITERS = new Set([" ", "\t", "/", "\\", "-", "_", ".", ":", ",", ";", "|", "(", ")", "[", "]", "{", "}", "<", ">", "@", "#", "'", '"', "~", "+", "*", "=", "&", "%", "!", "?"]);

export interface Match {
  score: number;
  positions: number[];
}

export function splitQuery(query: string): string[] {
  const terms: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const c of query) {
    if (quote) {
      if (c === quote) quote = null;
      else current += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (/\s/.test(c)) {
      if (current) terms.push(current);
      current = "";
      continue;
    }
    current += c;
  }
  if (current) terms.push(current);
  return terms;
}

const isLower = (c: string) => c !== c.toUpperCase() && c === c.toLowerCase();
const isUpper = (c: string) => c !== c.toLowerCase() && c === c.toUpperCase();
const isDigit = (c: string) => /\p{Nd}/u.test(c);

export class Prepared {
  readonly chars: string[];
  readonly folded: string[];
  readonly bonus: number[];

  constructor(text: string) {
    this.chars = [...text];
    this.folded = this.chars.map((c) => [...c.toLowerCase()][0] ?? c);
    this.bonus = this.chars.map((c, index) => {
      if (index === 0) return BONUS_BOUNDARY;
      const previous = this.chars[index - 1]!;
      if (DELIMITERS.has(previous)) return BONUS_BOUNDARY;
      if ((isLower(previous) && isUpper(c)) || isDigit(previous) !== isDigit(c)) return BONUS_CAMEL;
      return 0;
    });
  }
}

export class Term {
  readonly fold: boolean;
  readonly needle: string[];

  constructor(query: string) {
    this.fold = /\p{Lu}/u.test(query) ? false : /\p{Ll}/u.test(query);
    this.needle = [...(this.fold ? query.toLowerCase() : query)];
  }
}

function find(haystack: string[], c: string, from: number): number {
  for (let index = from; index < haystack.length; index += 1) if (haystack[index] === c) return index;
  return -1;
}

export function matchPrepared(term: Term, field: Prepared): Match | null {
  const needle = term.needle;
  if (needle.length === 0) return { score: 0, positions: [] };
  if (field.chars.length === 0) return null;
  const haystack = term.fold ? field.folded : field.chars;
  let cursor = 0;
  for (const c of needle) {
    const at = find(haystack, c, cursor);
    if (at < 0) return null;
    cursor = at + 1;
  }
  const n = haystack.length;
  const m = needle.length;
  const low = find(haystack, needle[0]!, 0);
  const high = haystack.lastIndexOf(needle[m - 1]!);
  const scores = new Float64Array(m * n).fill(NEG);
  const parents = new Int32Array(m * n).fill(-1);
  const ceiling0 = high - m + 1;
  for (let a = low; a >= 0 && a <= ceiling0; a = find(haystack, needle[0]!, a + 1)) {
    scores[a] = SCORE_MATCH + field.bonus[a]! * BONUS_FIRST_CHAR_MULTIPLIER;
  }
  for (let j = 1; j < m; j += 1) {
    const qchar = needle[j]!;
    const ceiling = high - m + 1 + j;
    let carry = NEG;
    let carryFrom = -1;
    let carryGap = 0;
    let landed = false;
    for (let i = low + 1; i <= ceiling; i += 1) {
      if (carry > NEG) {
        carry += carryGap === 0 ? PENALTY_GAP_START : PENALTY_GAP_EXTENSION;
        carryGap += 1;
      }
      const adjacent = scores[(j - 1) * n + i - 1]!;
      if (adjacent > NEG && adjacent >= carry) {
        carry = adjacent;
        carryFrom = i - 1;
        carryGap = 0;
      }
      if (carry === NEG || haystack[i] !== qchar) continue;
      let gained = field.bonus[i]!;
      if (carryGap === 0 && gained < BONUS_CONSECUTIVE) gained = BONUS_CONSECUTIVE;
      scores[j * n + i] = carry + SCORE_MATCH + gained;
      parents[j * n + i] = carryFrom;
      landed = true;
    }
    if (!landed) return null;
  }
  let best = NEG;
  let bestIndex = -1;
  for (let i = 0; i < n; i += 1) {
    const value = scores[(m - 1) * n + i]!;
    if (value > best) {
      best = value;
      bestIndex = i;
    }
  }
  if (best === NEG) return null;
  const positions: number[] = [];
  let index = bestIndex;
  for (let j = m - 1; j >= 0; j -= 1) {
    positions.push(index);
    index = parents[j * n + index]!;
    if (index < 0) break;
  }
  positions.reverse();
  return { score: best, positions };
}
