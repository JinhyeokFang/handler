import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import "./test-env.mjs";
import { windowsRun } from "./windows-env.mjs";

const LINES = 500;
const ROUNDS = 14;
const SLOW_LINES = 30;
const { out, home, config, handler, answer, until, step, finish } = windowsRun("handoff");

await step(`all ${LINES} lines printed while the daemon changed four times are there in order`, async () => {
  handler("server", "start");
  const pane = answer("workspace", "create", "--cwd", home, "--label", "handoff").root_pane.pane_id;
  const read = () => handler("pane", "read", pane, "--source", "recent", "--lines", "900");
  handler("pane", "run", pane, `foreach ($n in 1..${LINES}) { Write-Output ('hand-' + $n + '.'); Start-Sleep -Milliseconds 15 }`);
  await until("first text", () => /hand-5\./.test(read()));
  for (let time = 0; time < 4; time += 1) {
    const before = readFileSync(join(config, "daemon.pid"), "utf8").trim();
    handler("server", "live-handoff");
    await until("new daemon", () => readFileSync(join(config, "daemon.pid"), "utf8").trim() !== before);
  }
  const at = Math.max(0, ...[...read().matchAll(/hand-(\d+)\./g)].map((match) => Number(match[1])));
  const text = await until("last text", () => read().includes(`hand-${LINES}.`) && read(), 40_000);
  writeFileSync(join(out, "pane.txt"), text);
  const seen = [...text.matchAll(/^hand-(\d+)\.$/gm)].map((match) => Number(match[1]));
  const missing = Array.from({ length: LINES }, (_, index) => index + 1).filter((number) => !seen.includes(number));
  console.log(`at the fourth change, up to line ${at} was printed. Missing lines:`, missing, "out of order at:", seen.filter((number, index) => index > 0 && number !== seen[index - 1] + 1));
  assert.ok(at < LINES, "명령이 끝난 뒤에 데몬을 바꿨다");
  assert.deepEqual(seen, Array.from({ length: LINES }, (_, index) => index + 1));
});
await step("slow output on a screen that isn't full isn't lost while the daemon changes", async () => {
  const pane = answer("pane", "list").panes[0].pane_id;
  const read = (format = "text") => handler("pane", "read", pane, "--source", "recent", "--lines", "200", "--format", format);
  const broken = [];
  for (let round = 1; round <= ROUNDS; round += 1) {
    handler("pane", "run", pane, `Clear-Host; foreach ($n in 1..${SLOW_LINES}) { Write-Output ('r${round}-' + $n + '.'); Start-Sleep -Milliseconds 70 }`);
    await until("first text", () => read().includes(`r${round}-1.`));
    handler("server", "live-handoff");
    const text = await until("last text", () => read().includes(`r${round}-${SLOW_LINES}.`) && read());
    const seen = [...text.matchAll(new RegExp(`^r${round}-(\\d+)\\.$`, "gm"))].map((match) => Number(match[1]));
    const missing = Array.from({ length: SLOW_LINES }, (_, index) => index + 1).filter((number) => !seen.includes(number));
    if (missing.length > 0 || seen.length !== SLOW_LINES) {
      broken.push({ round, missing, seen: seen.length });
      writeFileSync(join(out, `round-${round}.ansi`), read("ansi"));
    }
  }
  console.log(`broken out of ${ROUNDS}:`, JSON.stringify(broken));
  assert.deepEqual(broken, []);
});
await step("the daemon is stopped", () => void handler("server", "stop"));
finish();
