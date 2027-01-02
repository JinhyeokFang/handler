import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Grid } from "./grid.js";
import { Host } from "./host.js";
import { Picture } from "./pictures/picture.js";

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

function drawing(answers: (asked: string) => string, env: NodeJS.ProcessEnv = {}) {
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return this; } });
  const output = Object.assign(new PassThrough(), { columns: 20, rows: 4 });
  let said = "";
  output.on("data", (data: Buffer) => {
    const text = data.toString();
    said += text;
    const answer = answers(text) + "\x1b[0n".repeat(text.split("\x1b[5n").length - 1);
    if (answer) setTimeout(() => input.write(answer), 1);
  });
  const picture = new Picture(40, 40, { control: { a: "t", f: "100" }, payload: "A".repeat(100_000) });
  let looks = 0;
  const paint = () => {
    const grid = new Grid(20, 4);
    grid.picture({ picture, x: 1, y: 1, columns: 4, rows: 2, shown: picture, offset: { x: 0, y: 0 }, source: { x: 0, y: 0, width: 40, height: 40 }, z: 0 }, { x: 0, y: 0, width: 20, height: 4 });
    return grid;
  };
  const host = new Host({ input: input as never, output: output as never, env }, paint, () => undefined, () => undefined, () => {
    looks += 1;
    host.draw();
  });
  return { host, said: () => said, looks: () => looks, picture };
}

const KITTY = (text: string) => (text.includes("a=q") ? "\x1b_Gi=31;OK\x1b\\\x1b[6;20;10t" : "");

for (const [where, env] of [["here", {}], ["over ssh", { SSH_CONNECTION: "1" }]] as const) {
  test(`a terminal that draws pictures gets them and is left clean, ${where}`, async () => {
    const { host, said } = drawing(KITTY, env);
    host.start(false, true);
    await sleep(400);
    assert.deepEqual(host.cell, { width: 10, height: 20 });
    const [, id] = /a=t,i=(\d+)/.exec(said())!;
    assert.match(said(), new RegExp(`\\x1b\\[2;2H\\x1b_Ga=p,i=${id},`));
    assert.ok(said().indexOf("m=0") < said().indexOf("a=p"));
    await host.stop();
    assert.ok(said().includes(`\x1b_Ga=d,d=I,i=${id},q=2\x1b\\`));
  });
}

test("a terminal that says nothing about pictures gets none", async () => {
  const { host, said } = drawing(() => "");
  host.start(false, true);
  await sleep(200);
  assert.deepEqual([host.draws, host.cell], [false, null]);
  await host.stop();
  assert.doesNotMatch(said(), /a=[tp]/);
});

test("nothing is asked where the question itself would show or reach another program", async () => {
  for (const env of [{ TMUX: "/tmp/x" }, { TERM_PROGRAM: "Apple_Terminal" }, { TERM: "screen-256color" }]) {
    const { host, said } = drawing(KITTY, env);
    host.start(false, true);
    await sleep(40);
    await host.stop();
    assert.ok(!said().includes("\x1b_G"), JSON.stringify(env));
  }
});

test("a picture the terminal forgot is sent again", async () => {
  let forgot = false;
  const { host, said } = drawing((text) => {
    const id = /a=p,i=(\d+)/.exec(text)?.[1];
    if (!id || forgot) return KITTY(text);
    forgot = true;
    return `\x1b_Gi=${id};ENOENT: no such image\x1b\\`;
  });
  host.start(false, true);
  await sleep(300);
  await host.stop();
  assert.equal([...said().matchAll(/a=t,i=/g)].length, 2);
});

for (const [where, env] of [["here", {}], ["over ssh", { SSH_CONNECTION: "1" }]] as const) {
  test(`a picture the terminal can't take is sent twice at most, ${where}`, async () => {
    let refused = 0;
    const { host, said, picture } = drawing((text) => KITTY(text) + [...text.matchAll(/a=p,i=(\d+)/g)].map(([, id]) => `\x1b_Gi=${id};ENOENT: no such image\x1b\\`).join(""), env);
    picture.onRefused = () => (refused += 1);
    host.start(false, true);
    await sleep(500);
    const ticks = setInterval(() => host.draw(), 20);
    await sleep(300);
    clearInterval(ticks);
    await host.stop();
    assert.equal([...said().matchAll(/a=t,i=/g)].length, 2);
    assert.deepEqual([refused, picture.refused], [1, true]);
  });
}

test("letters go on while a large picture is on its way, and one that leaves the screen is given up", async () => {
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return this; } });
  const output = Object.assign(new PassThrough(), { columns: 20, rows: 4 });
  let said = "";
  output.on("data", (data: Buffer) => {
    const text = data.toString();
    said += text;
    for (const answer of [KITTY(text), ...Array.from({ length: text.split("\x1b[5n").length - 1 }, () => "\x1b[0n")]) if (answer) setTimeout(() => input.write(answer), 30);
  });
  const small = new Picture(40, 40, { control: { a: "t", f: "100" }, payload: "AAAA" });
  const large = new Picture(40, 40, { control: { a: "t", f: "100" }, payload: "B".repeat(4_000_000) });
  let both = false;
  let text = "QQQQ";
  const place = (picture: Picture, x: number) => ({ picture, x, y: 1, columns: 4, rows: 2, shown: picture, offset: { x: 0, y: 0 }, source: { x: 0, y: 0, width: 40, height: 40 }, z: 0 });
  const host = new Host({ input: input as never, output: output as never, env: { SSH_CONNECTION: "1" } }, () => {
    const grid = new Grid(20, 4);
    const all = { x: 0, y: 0, width: 20, height: 4 };
    grid.picture(place(both ? large : small, both ? 8 : 1), all);
    grid.put(0, 0, text, 0);
    return grid;
  }, () => undefined, () => undefined, () => host.draw());
  host.start(false, true);
  await sleep(400);
  assert.match(said, /a=p,i=/);
  said = "";
  both = true;
  text = "ZZZZ";
  host.draw();
  await sleep(200);
  assert.match(said, /ZZZZ/);
  assert.ok(!said.includes("m=0"), "the large picture is still on its way");
  said = "";
  text = "QQQQ";
  host.draw();
  await sleep(150);
  assert.match(said, /QQQQ/);
  assert.ok(!said.includes("m=0"), "and goes on");
  said = "";
  both = false;
  host.draw();
  await sleep(100);
  assert.match(said, /\x1b_Gm=0,q=2\x1b\\\x1b_Ga=d,d=I,i=\d+,q=2\x1b\\/);
  assert.ok(said.split("BBBB").length < 40_000, "the rest is not sent");
  await host.stop();
});
