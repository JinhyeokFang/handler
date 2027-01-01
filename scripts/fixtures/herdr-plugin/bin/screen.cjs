#!/usr/bin/env node
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(HERDR|HANDLER?)_/.test(key) || ["PWD", "TERM", "FIXTURE"].includes(key)));
const dir = join(process.env.HERDR_PLUGIN_STATE_DIR, "dumps");
const keys = [];

function draw() {
  const { columns, rows } = process.stdout;
  const wide = columns - 2;
  const line = (text) => `│${text.slice(0, wide).padEnd(wide)}│`;
  const body = [`fixture ${process.argv[2]}`, `size ${columns}x${rows}`, `keys ${keys.join(" ")}`, "q closes"];
  const lines = [`┌${"─".repeat(wide)}┐`, ...Array.from({ length: rows - 2 }, (_, at) => line(body[at] ?? "")), `└${"─".repeat(wide)}┘`];
  process.stdout.write(`\x1b[H${lines.join("\r\n")}`);
}

mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, `pane~${process.argv[2]}~${Date.now()}~${process.pid}.json`), JSON.stringify({ kind: "pane", argv: process.argv.slice(2), cwd: process.cwd(), size: [process.stdout.columns, process.stdout.rows], env }));
process.stdout.write("\x1b[?1049h\x1b[?25l");
process.stdin.setRawMode(true);
process.stdin.on("data", (data) => {
  const text = data.toString("utf8");
  if (text === "q") {
    process.stdout.write("\x1b[?25h\x1b[?1049l");
    process.exit(0);
  }
  keys.push(JSON.stringify(text));
  draw();
});
process.stdout.on("resize", draw);
draw();
