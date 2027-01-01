import assert from "node:assert/strict";
import { test } from "node:test";
import { FrameLog, Playback } from "./kitty-animation.js";
import { commandText, Refused } from "./kitty.js";

const image = { id: 7, number: 0, width: 4, height: 4 };
const whole = { width: 4, height: 4, opaque: true };
const text = (control: Record<string, string>) => commandText({ ...control, a: "f", i: 7, q: 2 }, "AAAA");

test("frames play in turn, skip those without a gap, and stop after the asked loops", () => {
  const play = new Playback();
  play.add(50);
  play.add(-1);
  play.add(0);
  play.control({ r: "1", z: "100" });
  assert.deepEqual(play.tick(0), { moved: false, wait: null });
  play.control({ s: "3", v: "3" });
  const seen: [number, number][] = [];
  for (let now = 0; ; ) {
    const { wait } = play.tick(now);
    seen.push([now, play.current + 1]);
    if (wait === null) break;
    now += wait;
  }
  assert.deepEqual(seen, [[0, 1], [100, 2], [150, 4], [190, 1], [290, 2], [340, 4], [380, 4]]);
});

test("a player still loading waits on the last frame until another comes", () => {
  const play = new Playback();
  play.add(10);
  play.control({ r: "1", z: "10" });
  play.control({ s: "2" });
  play.tick(0);
  assert.deepEqual(play.tick(10), { moved: true, wait: 10 });
  assert.deepEqual(play.tick(20), { moved: false, wait: null });
  play.add(30);
  assert.deepEqual(play.tick(25), { moved: true, wait: 30 });
  assert.equal(play.current, 2);
});

test("the log gives a new window the same frames and place", () => {
  const log = new FrameLog(image);
  assert.equal(log.frame({ a: "f" }, whole, text).frame, 2);
  assert.equal(log.frame({ a: "f", c: "2", z: "90" }, { ...whole, width: 1 }, text).frame, 3);
  log.control({ s: "3", c: "2" });
  const restored = log.restore();
  assert.deepEqual([...restored.matchAll(/a=(\w)/g)].map((found) => found[1]), ["f", "f", "a", "a", "a", "a"]);
  assert.match(restored, /s=3,c=2/);
});

test("a frame drawn over and over keeps only the latest picture, unless another frame was made from it", () => {
  const log = new FrameLog(image);
  log.frame({ a: "f" }, whole, text);
  for (let count = 0; count < 100; count += 1) log.frame({ a: "f", r: "2" }, whole, text);
  const small = log.chars;
  assert.ok(small < 200, String(small));
  log.frame({ a: "f", c: "2" }, whole, text);
  for (let count = 0; count < 100; count += 1) log.frame({ a: "f", r: "2" }, whole, text);
  assert.ok(log.chars < small * 2.5, String(log.chars));
});

test("wrong frames are refused with the words of the protocol", () => {
  const log = new FrameLog(image);
  const refused = (work: () => unknown, words: RegExp) => assert.throws(work, (error) => error instanceof Refused && words.test(error.message));
  refused(() => log.frame({ a: "f" }, { ...whole, width: 5 }, text), /^EINVAL: frame dimensions exceed image$/);
  refused(() => log.frame({ a: "f", c: "3" }, whole, text), /^EINVAL: base frame not found$/);
  refused(() => log.compose({ r: "2", c: "1" }), /^ENOENT: source frame not found$/);
  refused(() => log.compose({ r: "1", c: "1" }), /overlap$/);
  log.frame({ a: "f" }, whole, text);
  refused(() => log.compose({ r: "2", c: "1", x: "2", w: "3" }), /^EINVAL: destination rectangle out of bounds$/);
  assert.match(log.compose({ r: "2", c: "1", w: "2", h: "2" }), /a=c/);
});
