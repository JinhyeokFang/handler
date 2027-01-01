import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Grid } from "./grid.js";
import { Host } from "./host.js";

function terminal(late: number | null) {
  const input = Object.assign(new PassThrough(), { isTTY: true, raw: false, setRawMode(on: boolean) { this.raw = on; return this; } });
  const output = Object.assign(new PassThrough(), { columns: 20, rows: 4 });
  output.on("data", (data: Buffer) => {
    for (const _ of data.toString().matchAll(/\x1b\[5n/g)) if (late !== null) setTimeout(() => input.write("\x1b[0n"), late);
  });
  const heard: unknown[] = [];
  const host = new Host({ input: input as never, output: output as never, env: {} }, () => new Grid(20, 4), (each) => heard.push(each), () => undefined);
  return { input, host, heard };
}

test("answers that are still on their way do not reach the next program", async () => {
  const { input, host, heard } = terminal(200);
  host.start(false);
  await sleep(60);
  const left = host.stop();
  input.write("x");
  assert.equal(input.raw, true);
  await left;
  assert.equal(input.raw, false);
  await sleep(250);
  assert.equal(input.read(), null);
  assert.deepEqual(heard, []);
});

test("a terminal that never answers does not keep the screen from closing", async () => {
  const { host } = terminal(null);
  host.start(false);
  await sleep(60);
  const at = performance.now();
  await host.stop();
  assert.ok(performance.now() - at < 1_500);
});

test("closing does not wait for a connection that is gone", async () => {
  const { input, host } = terminal(null);
  host.start(false);
  await sleep(60);
  const at = performance.now();
  const left = host.stop();
  input.end();
  await left;
  assert.ok(performance.now() - at < 500);
});
