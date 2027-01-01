const CLASSES: Record<string, string> = {
  alnum: "0-9A-Za-z",
  alpha: "A-Za-z",
  ascii: "\\x00-\\x7F",
  blank: "\\t ",
  cntrl: "\\x00-\\x1F\\x7F",
  digit: "0-9",
  graph: "!-~",
  lower: "a-z",
  print: " -~",
  punct: "!-\\/:-@\\[-`\\{-~",
  space: "\\t\\n\\v\\f\\r ",
  upper: "A-Z",
  word: "0-9A-Za-z_",
  xdigit: "0-9A-Fa-f",
};
const WORD = "\\p{Alphabetic}\\p{M}\\p{Nd}\\p{Pc}";
const SYNTAX = "^$\\.*+?()[]{}|/";
const JS_FLAGS = "ims";

function property(name: string, negated: boolean): string {
  const letter = negated ? "P" : "p";
  for (const candidate of [name, `Script=${name}`]) {
    try {
      new RegExp(`\\p{${candidate}}`, "u");
      return `\\${letter}{${candidate}}`;
    } catch {
      continue;
    }
  }
  throw new Error(`unknown Unicode property ${name}`);
}

class Reader {
  at = 0;

  constructor(readonly text: string) {}

  get done(): boolean {
    return this.at >= this.text.length;
  }

  take(pattern: RegExp): RegExpExecArray | null {
    const sticky = new RegExp(pattern.source, "y");
    sticky.lastIndex = this.at;
    const found = sticky.exec(this.text);
    if (found) this.at = sticky.lastIndex;
    return found;
  }

  next(): string {
    const char = String.fromCodePoint(this.text.codePointAt(this.at)!);
    this.at += char.length;
    return char;
  }
}

function escape(input: Reader, inClass: boolean): string {
  const code = input.take(/[xuU]\{([0-9A-Fa-f]+)\}|x([0-9A-Fa-f]{2})|u([0-9A-Fa-f]{4})|U([0-9A-Fa-f]{8})/);
  if (code) return `\\u{${code.slice(1).find((part) => part !== undefined)}}`;
  const named = input.take(/([pP])(?:\{\^?([^}]+)\}|(\w))/);
  if (named) return property((named[2] ?? named[3])!, (named[1] === "P") !== named[0].includes("{^"));
  const char = input.next();
  if (char === "A" && !inClass) return "(?<![\\s\\S])";
  if (char === "z" && !inClass) return "(?![\\s\\S])";
  if (char === "<" && !inClass) return "\\b(?=\\w)";
  if (char === ">" && !inClass) return "\\b(?<=\\w)";
  if (char === "a") return "\\x07";
  if (char === "d") return "\\p{Nd}";
  if (char === "D") return "\\P{Nd}";
  if (char === "w") return inClass ? WORD : `[${WORD}]`;
  if (char === "W" && !inClass) return `[^${WORD}]`;
  if ("WsSbBnrtfv".includes(char)) return `\\${char}`;
  if (SYNTAX.includes(char) || (char === "-" && inClass)) return `\\${char}`;
  if (/[A-Za-z0-9]/.test(char)) throw new Error(`unrecognized escape \\${char}`);
  return char;
}

function charClass(input: Reader): string {
  let out = input.take(/\^/) ? "[^" : "[";
  if (input.take(/\]/)) out += "\\]";
  while (!input.done) {
    const named = input.take(/\[:([a-z]+):\]/);
    if (named) {
      const members = CLASSES[named[1]!];
      if (!members) throw new Error(`unknown character class ${named[1]}`);
      out += members;
      continue;
    }
    if (input.take(/\[|&&|--|~~/)) throw new Error("nested character classes and class operators are not supported");
    const char = input.next();
    if (char === "]") return `${out}]`;
    if (char === "\\") out += escape(input, true);
    else out += "(){}/|".includes(char) ? `\\${char}` : char;
  }
  throw new Error("unclosed character class");
}

export function rustRegex(pattern: string): RegExp {
  const input = new Reader(pattern);
  const open: { flags: string[]; verbose: boolean }[] = [{ flags: [], verbose: false }];
  let out = "";
  while (!input.done) {
    const group = open[open.length - 1]!;
    if (group.verbose && input.take(/\s+|#[^\n]*/)) continue;
    const flags = input.take(/\(\?([a-zA-Z]*)(?:-([a-zA-Z]+))?([:)])/);
    if (flags) {
      const on = [...flags[1]!].filter((flag) => JS_FLAGS.includes(flag)).join("");
      const off = [...(flags[2] ?? "")].filter((flag) => JS_FLAGS.includes(flag)).join("");
      const verbose = flags[1]!.includes("x") || (group.verbose && !(flags[2] ?? "").includes("x"));
      const start = `(?${on}${off ? `-${off}` : ""}:`;
      out += start;
      if (flags[3] === ":") open.push({ flags: [], verbose });
      else {
        group.flags.push(start);
        group.verbose = verbose;
      }
      continue;
    }
    if (input.take(/\(\?P?<(?=[A-Za-z_])/)) {
      out += "(?<";
      open.push({ flags: [], verbose: group.verbose });
      continue;
    }
    if (input.take(/\(\?<?[=!]/)) throw new Error("look-around is not supported");
    if (input.take(/\(\?/)) throw new Error("unrecognized group");
    const char = input.next();
    if (char === "\\") out += escape(input, false);
    else if (char === "[") out += charClass(input);
    else if (char === "(") {
      out += "(";
      open.push({ flags: [], verbose: group.verbose });
    } else if (char === "|") out += `${closing(group.flags)}|${group.flags.join("")}`;
    else if (char === ")") {
      if (open.length === 1) throw new Error("unopened group");
      out += `${closing(open.pop()!.flags)})`;
    } else out += char === "]" || char === "}" || char === "/" ? closer(out, char) : char;
  }
  if (open.length > 1) throw new Error("unclosed group");
  return new RegExp(out + closing(open[0]!.flags), "u");
}

function closing(flags: string[]): string {
  return ")".repeat(flags.length);
}

function closer(before: string, char: string): string {
  return char === "}" && /(?<!\\)\{\d+(?:,\d*)?$/.test(before) ? char : `\\${char}`;
}
