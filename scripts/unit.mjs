import { spawn, spawnSync } from "node:child_process";
import { closeSync, globSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism } from "node:os";
import { delimiter, join, relative } from "node:path";
import { noKeychain } from "./own-home.mjs";
import { root, tmpRoot } from "./test-env.mjs";

const FILE_LIMIT_MS = 60_000;
const ONLY_ELSEWHERE = JSON.parse(readFileSync(join(import.meta.dirname, "windows-skips.json"), "utf8"));
const exact = (name) => `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
const skipsIn = (file) => (typeof ONLY_ELSEWHERE[file] === "object" ? Object.entries(ONLY_ELSEWHERE[file]) : []);
const asked = process.argv.slice(2);
const patterns = asked.length > 0 ? asked : ["packages/*/dist/**/*.test.js"];
mkdirSync(tmpRoot, { recursive: true });
const configDir = mkdtempSync(join(tmpRoot, "unit-config-"));
process.on("exit", () => rmSync(configDir, { recursive: true, force: true, maxRetries: 5 }));
const env = { ...process.env, HANDLER_CONFIG_DIR: configDir, HANDLER_UI_LANGUAGE: "ko", PATH: [noKeychain(tmpRoot), process.env.PATH].join(delimiter) };

function runFile(file, log) {
  return new Promise((resolve) => {
    const output = openSync(log, "w");
    const child = spawn(process.execPath, ["--import", "@handler/shared", "--test-reporter=spec", "--test-force-exit", ...skipsIn(file).map(([name]) => `--test-skip-pattern=${exact(name)}`), file], { cwd: root, env, stdio: ["ignore", output, output] });
    closeSync(output);
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)]);
    }, FILE_LIMIT_MS);
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve({ file, ok: code === 0 && !late, late, text: readFileSync(log, "utf8") });
    });
  });
}

async function runOnWindows() {
  const logs = join(root, "out", "ci", "unit");
  mkdirSync(logs, { recursive: true });
  const files = globSync(patterns, { cwd: root }).map((file) => relative(root, join(root, file)).replaceAll("\\", "/")).sort();
  const skipped = files.filter((file) => typeof ONLY_ELSEWHERE[file] === "string");
  const waiting = files.filter((file) => typeof ONLY_ELSEWHERE[file] !== "string");
  const total = waiting.length;
  const broken = [];
  const next = async () => {
    for (let file = waiting.shift(); file; file = waiting.shift()) {
      const result = await runFile(file, join(logs, `${file.replaceAll("/", "__")}.log`));
      console.log(`${result.ok ? "passed" : result.late ? "late" : "failed"} ${file}`);
      if (!result.ok) broken.push(result);
    }
  };
  await Promise.all(Array.from({ length: Math.max(2, availableParallelism() - 1) }, next));
  for (const { file, text } of broken) console.log(`\n== ${file}\n${text.slice(text.indexOf("failing tests:") < 0 ? -3000 : text.indexOf("failing tests:"))}`);
  for (const file of skipped) console.log(`skipped ${file}: ${ONLY_ELSEWHERE[file]}`);
  for (const file of files) for (const [name, why] of skipsIn(file)) console.log(`skipped ${file} "${name}": ${why}`);
  console.log(`${broken.length} of ${total} files failed, ${skipped.length} skipped`);
  return broken.length === 0 ? 0 : 1;
}

process.exit(process.platform === "win32" ? await runOnWindows() : (spawnSync(process.execPath, ["--import", "@handler/shared", "--test", "--test-timeout=120000", ...patterns], { cwd: root, env, stdio: "inherit" }).status ?? 1));
