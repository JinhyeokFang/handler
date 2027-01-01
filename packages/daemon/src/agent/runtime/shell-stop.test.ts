import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { stopper } from "./shell-stop.js";

const STARTED_MS = 100;

async function stopped(command: string, presses: number, waitMs: number): Promise<number> {
  const child = spawn("/bin/bash", ["-c", `echo 준비; ${command}`], { detached: true });
  const stop = stopper(child, waitMs);
  await once(child.stdout, "data");
  await sleep(STARTED_MS);
  const began = Date.now();
  for (let press = 0; press < presses; press += 1) stop();
  await once(child, "close");
  return Date.now() - began;
}

test("programs started by the command stop right away too", async () => {
  assert.ok((await stopped("sleep 20 & sleep 20", 1, 5_000)) < 1_000);
});

test("a command that ignores the stop signal is ended by force after a moment", async () => {
  const took = await stopped("trap '' TERM; while true; do sleep 1; done", 1, 300);
  assert.ok(took >= 250 && took < 2_000, `${took}ms`);
});

test("pressing once more doesn't wait", async () => {
  assert.ok((await stopped("trap '' TERM; while true; do sleep 1; done", 2, 10_000)) < 1_000);
});
