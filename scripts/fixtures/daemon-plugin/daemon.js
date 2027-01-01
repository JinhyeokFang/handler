import { appendFileSync } from "node:fs";
import { join } from "node:path";

export function activate(api) {
  const note = (line) => appendFileSync(join(api.paths.state, "notes.txt"), `${line}\n`);
  const running = { slow: 0, most: 0 };
  const slow = async () => {
    running.slow += 1;
    running.most = Math.max(running.most, running.slow);
    await new Promise((done) => setTimeout(done, 150));
    running.slow -= 1;
    return { most: running.most };
  };
  note("activate");
  api.registerMethod("fixture.echo", (params) => ({ type: "fixture_echo", params, areas: api.section("fixture").areas, since: api.section("fixture").since, folders: api.section("folders") }));
  api.registerMethod("fixture.plain", () => [1, 2]);
  api.registerMethod("fixture.refuse", () => {
    throw Object.assign(new Error("not today"), { code: "fixture_refused" });
  });
  api.registerMethod("fixture.break", () => null.nothing);
  api.registerMethod("fixture.window", () => ({ type: "ok" }), { windowOnly: true });
  api.registerMethod("fixture.turns", slow, { lane: "fixture" });
  api.registerMethod("fixture.together", slow, { together: true });
  api.registerMethod("fixture.most", () => {
    const { most } = running;
    running.most = 0;
    return { most };
  });
  api.registerMethod("fixture.publish", (params) => api.events.publish(params.name, { value: params.value }));
  api.registerMethod("fixture.later", () => void setTimeout(() => null.later, 10));
  api.registerMethod("fixture.spin", () => {
    for (;;) Math.random();
  });
  api.registerMethod("fixture.child", (params) => new Promise((done) => {
    const child = api.spawn("child.js", ["one"], { ipc: true, background: true, env: { FIXTURE: params.value } });
    child.on("message", done);
  }));
  api.registerMethod("fixture.worker", () => new Promise((done) => {
    const worker = api.worker("worker.js", { n: 20 });
    worker.on("message", (value) => done({ value }));
  }));
  api.events.on("tab.created", ({ tab }) => note(`tab ${tab.label}`));
  api.events.on("app.quitting", () => note("quitting"));
  api.events.onWindow(({ attached }) => note(`window ${attached}`));
  api.onConfig(() => note(`config ${api.section("fixture").since}`));
  api.onDispose(() => note("dispose"));
  return () => note("returned dispose");
}
