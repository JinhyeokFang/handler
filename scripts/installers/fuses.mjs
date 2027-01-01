import { readFileSync, writeFileSync } from "node:fs";

const SENTINEL = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";
const FUSES = { nodeOptions: 2, inspect: 3 };
const OFF = "0".charCodeAt(0);
const GONE = "r".charCodeAt(0);

export function turnOffNodeDebugging(program) {
  const bytes = readFileSync(program);
  const at = bytes.indexOf(SENTINEL);
  if (at < 0 || bytes.indexOf(SENTINEL, at + 1) >= 0) throw new Error(`${program}: expected one list of Electron fuses`);
  const [version, count] = [bytes[at + SENTINEL.length], bytes[at + SENTINEL.length + 1]];
  if (version !== 1) throw new Error(`${program}: Electron fuses are version ${version}`);
  for (const [name, index] of Object.entries(FUSES)) {
    const place = at + SENTINEL.length + 2 + index;
    if (index >= count || bytes[place] === GONE) throw new Error(`${program}: this Electron has no ${name} fuse`);
    bytes[place] = OFF;
  }
  writeFileSync(program, bytes);
}
