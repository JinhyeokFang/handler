#!/usr/bin/env node
const { mkdirSync, renameSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const kind = process.argv[2];
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(HERDR|HANDLER?)_/.test(key) || key === "PWD"));
const dir = join(process.env.HERDR_PLUGIN_STATE_DIR, "dumps");
const name = [kind, process.env.HERDR_PLUGIN_EVENT ?? process.env.HERDR_PLUGIN_ACTION_ID ?? "", Date.now(), process.pid].join("~");
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, `.${name}`), JSON.stringify({ kind, argv: process.argv.slice(2), cwd: process.cwd(), env }));
renameSync(join(dir, `.${name}`), join(dir, `${name}.json`));
console.log(`dumped ${kind}`);
