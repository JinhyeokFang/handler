const WORD = "\\p{Alphabetic}\\p{M}\\p{Nd}\\p{Pc}\\p{Join_Control}";
const SYNTAX = "^$\\.*+?()[]{}|/";

export function compileRustRegex(pattern: string): RegExp {
  let rest = pattern;
  const flags = new Set(["u"]);
  for (;;) {
    const match = /^\(\?([imsx]+)\)/.exec(rest);
    if (!match) break;
    for (const flag of match[1]!) {
      if (flag === "x") throw new Error(`unsupported flag x in ${pattern}`);
      flags.add(flag);
    }
    rest = rest.slice(match[0].length);
  }
  const dotAll = flags.has("s");
  let out = "";
  let inClass = false;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (ch === "\\") {
      const next = rest[i + 1];
      if (next === undefined) throw new Error(`trailing backslash in ${pattern}`);
      i++;
      if (next === "x" && rest[i + 1] === "{") {
        const end = rest.indexOf("}", i);
        out += `\\u{${rest.slice(i + 2, end)}}`;
        i = end;
      } else if (next === "x") {
        out += `\\x${rest.slice(i + 1, i + 3)}`;
        i += 2;
      } else if (next === "u" && rest[i + 1] === "{") {
        const end = rest.indexOf("}", i);
        out += `\\u{${rest.slice(i + 2, end)}}`;
        i = end;
      } else if (next === "u") {
        out += `\\u${rest.slice(i + 1, i + 5)}`;
        i += 4;
      } else if (next === "p" || next === "P") {
        if (rest[i + 1] === "{") {
          const end = rest.indexOf("}", i);
          out += `\\${next}{${rest.slice(i + 2, end)}}`;
          i = end;
        } else {
          out += `\\${next}{${rest[i + 1]}}`;
          i += 1;
        }
      } else if (next === "w") out += inClass ? WORD : `[${WORD}]`;
      else if (next === "W") out += inClass ? `\\P{Alphabetic}` : `[^${WORD}]`;
      else if (next === "d") out += "\\p{Nd}";
      else if (next === "D") out += "\\P{Nd}";
      else if (next === "b" && !inClass) out += `(?:(?<=[${WORD}])(?![${WORD}])|(?<![${WORD}])(?=[${WORD}]))`;
      else if (next === "B" && !inClass) out += `(?:(?<=[${WORD}])(?=[${WORD}])|(?<![${WORD}])(?![${WORD}]))`;
      else if (next === "A") out += "(?<![\\s\\S])";
      else if (next === "z") out += "(?![\\s\\S])";
      else if (/[a-zA-Z0-9]/.test(next)) out += `\\${next}`;
      else if (SYNTAX.includes(next) || (inClass && next === "-")) out += `\\${next}`;
      else out += next;
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      out += ch;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      out += ch;
      if (rest[i + 1] === "^") {
        out += "^";
        i++;
      }
      if (rest[i + 1] === "]") {
        out += "\\]";
        i++;
      }
      continue;
    }
    if (ch === "." && !dotAll) {
      out += "[^\\n]";
      continue;
    }
    out += ch;
  }
  flags.delete("s");
  return new RegExp(out, [...flags].join("") + (dotAll ? "s" : ""));
}
