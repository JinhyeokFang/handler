import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export const here = dirname(fileURLToPath(import.meta.url));
export const pluginsFolder = join(here, "plugins");

export async function until(read, ms = 10_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) {
    const value = await Promise.resolve().then(read).catch(() => null);
    if (value) return value;
  }
  return null;
}

export function checks() {
  const results = { failed: 0, count: 0 };
  return {
    results,
    check(name, ok, detail = "") {
      results.count += 1;
      if (!ok) results.failed += 1;
      console.log(`${ok ? "ok" : "FAIL"} ${name}${!ok && detail ? `\n    ${typeof detail === "string" ? detail : JSON.stringify(detail)}`.slice(0, 1200) : ""}`);
    },
  };
}

const FILES = {
  "package.json": '{\n  "name": "orbit",\n  "type": "module",\n  "scripts": { "test": "node test/run.js" }\n}\n',
  ".gitignore": "node_modules/\n",
  "README.md": "# Orbit\n\nDraws the planets where they are tonight.\n",
  "src/planets.js": `export const PLANETS = [
  { name: "Mercury", days: 88 },
  { name: "Venus", days: 224.7 },
  { name: "Earth", days: 365.2 },
  { name: "Mars", days: 687 },
];

export function angleAt(planet, day) {
  return ((day % planet.days) / planet.days) * 360;
}
`,
  "src/draw.js": `import { PLANETS, angleAt } from "./planets.js";

export function draw(context, day) {
  for (const planet of PLANETS) {
    context.rotate(angleAt(planet, day));
    context.fillText(planet.name, 0, 0);
  }
}
`,
  "src/stars.js": "export const STARS = [];\n",
  "test/run.js": `import { angleAt, PLANETS } from "../src/planets.js";

const CASES = [
  ["Mercury starts at zero", angleAt(PLANETS[0], 0), 0],
  ["Venus is back where it started", angleAt(PLANETS[1], 224.7), 0],
  ["Earth is halfway after half a year", angleAt(PLANETS[2], 182.6), 180],
];

const wrong = CASES.filter(([, angle, expected]) => angle !== expected);
for (const row of CASES) console.log(\`\${wrong.includes(row) ? "✗" : "✓"} \${row[0]}\`);
if (wrong.length > 0) {
  for (const [name, angle, expected] of wrong) console.log(\`\\n\${name}\\n  expected \${expected} degrees, got \${angle}\`);
  console.log(\`\\n\${wrong.length} of \${CASES.length} failed\`);
  process.exit(1);
}
console.log(\`\\n\${CASES.length} passed\`);
`,
};

export const TODOS = [
  { file: "src/planets.js", before: "export function angleAt", word: "TODO", text: "add Jupiter and its four large moons" },
  { file: "src/draw.js", before: "export function draw", word: "FIXME", text: "labels overlap when two planets line up" },
  { file: "src/draw.js", before: "    context.fillText", word: "HACK", text: "the canvas is twice as wide on high density screens" },
  { file: "src/stars.js", before: "export const STARS", word: "TODO", text: "read star positions from the Hipparcos catalog" },
  { file: "src/stars.js", before: "export const STARS", word: "TODO", text: "fade stars near the horizon" },
];

const BRANCHES = [
  ["moon-phases", "Show the phase of the moon", true, 24],
  ["fix-leap-years", "Count leap years in the orbit", true, 16],
  ["bigger-labels", "Make planet labels easier to read", true, 5],
  ["try-webgl", "Try drawing with WebGL", false, 2],
];

const AUTHOR = ["-c", "user.name=Sam Rivera", "-c", "user.email=sam@example.com", "-c", "commit.gpgsign=false"];

function withTodos(name, text) {
  return TODOS.filter(({ file }) => file === name).reduce((whole, { before, word, text: note }) => whole.replace(before, `${/^ */.exec(before)[0]}// ${word}: ${note}\n${before}`), text);
}

export function demoProject(folder) {
  const git = (...args) => execFileSync("git", ["-C", folder, ...AUTHOR, ...args], { encoding: "utf8" });
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), withTodos(name, text));
  }
  const on = (daysAgo, ...args) => {
    const date = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
    return execFileSync("git", ["-C", folder, ...AUTHOR, ...args], { env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  };
  git("init", "-q", "-b", "main");
  git("add", ".");
  on(41, "commit", "-q", "-m", "Draw the inner planets");
  for (const [name, subject, merged, daysAgo] of BRANCHES) {
    git("switch", "-q", "-c", name, "main");
    on(daysAgo, "commit", "-q", "--allow-empty", "-m", subject);
    git("switch", "-q", "main");
    if (merged) git("merge", "-q", "--ff-only", name);
  }
  return git;
}
