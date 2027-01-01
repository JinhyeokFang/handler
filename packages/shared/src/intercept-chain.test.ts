import assert from "node:assert/strict";
import { test } from "node:test";
import { InterceptChains, type Link } from "./intercept-chain.js";
import { PluginServices, versionFits } from "./plugin-services.js";

const as = (run: (value: string, next: (value?: string) => unknown) => unknown) => run as unknown as Link["run"];

test("lower order runs first, changes the value, and can stop the rest", () => {
  const chains = new InterceptChains(() => assert.fail("nothing fails here"));
  const seen: string[] = [];
  chains.add("b", "say", as((value, next) => next(`${value}b`)), 60);
  const off = chains.add("a", "say", as((value, next) => next(`${value}a`)), 10);
  assert.equal(chains.run("say", "-", (value) => (seen.push(value), value)), "-ab");
  off();
  chains.add("c", "say", as(() => undefined), 1);
  assert.equal(chains.run("say", "-", (value) => (seen.push(value), value)), undefined);
  assert.deepEqual(seen, ["-ab"]);
  assert.equal(chains.run("other", 1, (value) => value), 1);
  chains.paused = true;
  assert.equal(chains.has("say"), false);
  assert.equal(chains.run("say", "-", (value) => value), "-");
});

test("a link that throws is skipped, and the last step still runs once", async () => {
  const failed: string[] = [];
  const chains = new InterceptChains((owner) => failed.push(owner));
  let ran = 0;
  chains.add("early", "say", as(() => { throw new Error("early"); }));
  chains.add("late", "say", as(async (_value, next) => { await next(); throw new Error("late"); }));
  assert.equal(await chains.run("say", "x", async (value) => (ran++, value)), "x");
  assert.equal(ran, 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(failed.sort(), ["early", "late"]);
});

test("an error of the last step passes through and is not blamed on the plugin", async () => {
  const chains = new InterceptChains(() => assert.fail("the plugin did nothing wrong"));
  chains.add("a", "say", as(async (_value, next) => next()));
  chains.add("b", "say", as((_value, next) => next()));
  await assert.rejects(chains.run("say", "x", async () => { throw new Error("daemon"); }), /daemon/);
  assert.throws(() => new InterceptChains(() => undefined).run("say", "x", () => { throw new Error("own"); }), /own/);
});

test("what a plugin asks for inside its own link skips that link, and not those of others", async () => {
  const chains = new InterceptChains(() => assert.fail("nothing fails here"));
  const seen: string[] = [];
  chains.add("a", "say", as(async (value, next) => {
    await null;
    await chains.run("say", `${value}a`, (given) => (seen.push(given), given), { from: "a" });
    return next();
  }), 1);
  chains.add("b", "say", as(async (value, next) => {
    await null;
    await chains.run("say", `${value}b`, (given) => (seen.push(given), given), { from: "b" });
    return next();
  }), 2);
  await chains.run("say", "-", async (given) => (seen.push(given), given));
  assert.deepEqual(seen, ["-ab", "-a", "-ba", "-b", "-"]);
});

test("a step inside another reaches the link again only when the link passed it on", () => {
  const chains = new InterceptChains(() => assert.fail("nothing fails here"));
  const seen: string[] = [];
  chains.add("a", "do", as((value, next) => {
    seen.push(value);
    if (value === "outer") chains.run("do", "own", (given) => given);
    return next();
  }));
  chains.run("do", "outer", () => chains.run("do", "inner", (given) => given));
  assert.deepEqual(seen, ["outer", "inner"]);
});

test("an answer of the wrong kind is replaced by the one below and told", () => {
  const failed: string[] = [];
  const chains = new InterceptChains((owner, _point, error) => failed.push(`${owner} ${(error as Error).message}`));
  const wrong = (answer: unknown) => (answer instanceof Promise ? "no waiting" : typeof answer === "string" ? null : "not text");
  const say = () => chains.run("say", "x", (value) => value, { wrong });
  const late = chains.add("late", "say", as(async (value, next) => next(`${value}1`)));
  assert.equal(say(), "x1");
  late();
  const lost = chains.add("lost", "say", as(() => 7));
  assert.equal(say(), "x");
  lost();
  chains.add("fine", "say", as((_value, next) => `${next() as string}!`));
  assert.equal(say(), "x!");
  assert.deepEqual(failed, ["late no waiting", "lost not text"]);
});

test("services match by version and tell listeners when they come and go", () => {
  assert.equal(versionFits("1.4.0", "1.2"), true);
  assert.equal(versionFits("2.0.0", "1.2"), false);
  assert.equal(versionFits("1.1.9", "1.2"), false);
  const services = new PluginServices(() => assert.fail("nothing fails here"));
  const told: unknown[] = [];
  services.on("user", "weather", "1.1", (value) => told.push(value));
  assert.equal(services.use("weather"), null);
  const off = services.provide("maker", "weather", "1.2.0", "sunny");
  services.provide("other", "weather", "2.0.0", "new");
  assert.equal(services.use("weather", "1.1"), "sunny");
  assert.equal(services.use("weather"), "new");
  off();
  assert.deepEqual(told, ["sunny", null]);
  assert.throws(() => services.provide("bad", "x", "one", 1), /version/);
});
