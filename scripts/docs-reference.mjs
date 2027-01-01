import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const assets = join(root, "packages", "cli", "assets");
const check = process.argv.includes("--check");
const MADE = "<!-- Written by `node scripts/docs-reference.mjs`. Edit packages/cli/assets instead. -->";
const fence = (text, kind = "text") => `\`\`\`${kind}\n${text.trimEnd()}\n\`\`\``;

function commands() {
  const help = Object.entries(JSON.parse(readFileSync(join(assets, "help.json"), "utf8")));
  const groups = Map.groupBy(help, ([name]) => name.split(" ")[0]);
  const tidy = (text) => text.split("\nAre you an AI?")[0].replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
  const body = [...groups].map(([group, entries]) => {
    const parts = entries.map(([name, text]) => `### \`handler ${name}\`\n\n${fence(tidy(text))}`);
    return `## ${group}\n\n${parts.join("\n\n")}`;
  });
  return `# Command reference

${MADE}

Every command of \`handler\`, with the text that \`--help\` prints. Commands that list or create things print one line of JSON, so you can pass the output to a program such as \`jq\`. \`handler api schema\` describes the socket API behind them.

${[...groups.keys()].map((group) => `[${group}](#${group})`).join(" · ")}

${body.join("\n\n")}
`;
}

function configuration() {
  const text = readFileSync(join(assets, "default-config.toml"), "utf8");
  return `# Configuration reference

${MADE}

Handler reads \`~/.config/handler/config.toml\`. Every setting is optional. The file below lists all of them, and a line that starts with \`#\` shows a default or an example.

- Write only the settings you want to change, and keep each one under its \`[section]\`.
- \`handler config check\` finds mistakes in your file.
- \`handler server reload-config\` applies changes to the running daemon.
- \`handler --default-config\` prints this file for the version you have installed.

${fence(text, "toml")}
`;
}

let old = 0;
for (const [name, text] of [["cli.md", commands()], ["configuration.md", configuration()]]) {
  const path = join(root, "docs", name);
  if (!check) {
    writeFileSync(path, text);
    continue;
  }
  let now = null;
  try {
    now = readFileSync(path, "utf8");
  } catch {}
  if (now === text) continue;
  console.log(`docs/${name} is out of date. Run node scripts/docs-reference.mjs`);
  old += 1;
}
if (check) console.log(`2 reference pages, ${old} problems`);
process.exit(old ? 1 : 0);
