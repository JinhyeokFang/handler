import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ownHome, withoutService } from "./own-home.mjs";

const [archive, work] = process.argv.slice(2).map((path) => resolve(path));
const home = join(work, "h");
const data = join(home, ".config", "handler");
const command = join(home, ".local", "bin", "handler");
const project = join(home, "project");
const linux = process.platform === "linux";
assert.ok(!existsSync(home), `${home} already exists`);
const env = withoutService(ownHome(home, { USER: process.env.USER ?? "user", SHELL: linux ? "/bin/bash" : "/bin/zsh", LANG: "C.UTF-8", TERM: "xterm-256color", HANDLER_UI_LANGUAGE: "en", PATH: "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" }));
const has = (name) => spawnSync("/bin/sh", ["-c", `command -v ${name}`], { env }).status === 0;
mkdirSync(project, { recursive: true });
mkdirSync(join(work, "x"));

class Window {
  constructor() {
    this.waiting = new Map();
    this.events = [];
    this.output = new Map();
    this.next = 1;
    this.socket = connect(join(data, "handler-client.sock"));
    let rest = "";
    this.socket.setEncoding("utf8").on("data", (chunk) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop();
      for (const line of lines.filter(Boolean)) this.take(JSON.parse(line));
    });
  }

  take(message) {
    if (message.id !== undefined) return this.waiting.get(message.id)?.(message);
    this.events.push(message);
    const { pane_id: pane, data: text } = message.data ?? {};
    if (pane && typeof text === "string") this.output.set(pane, (this.output.get(pane) ?? "") + text);
  }

  tell(method, params) {
    this.socket.write(`${JSON.stringify({ id: String(this.next++), method, params })}\n`);
  }

  ask(method, params = {}) {
    const id = String(this.next++);
    return new Promise((done, failed) => {
      const timer = setTimeout(() => failed(new Error(`${method}: no answer`)), 20_000);
      this.waiting.set(id, (message) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        if (message.error) failed(Object.assign(new Error(`${method}: ${message.error.message}`), { code: message.error.code }));
        else done(message.result);
      });
      this.socket.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }
}

async function until(what, check, ms = 15_000) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await sleep(100);
  }
  assert.fail(`waited ${ms}ms for ${what}`);
}

const results = { ok: 0, failed: [] };
async function check(name, run) {
  try {
    const note = await run();
    results.ok += 1;
    console.log(`ok  ${name}${note ? ` (${note})` : ""}`);
  } catch (error) {
    results.failed.push(name);
    console.log(`BAD ${name}: ${error.message.split("\n").slice(0, 6).join(" | ")}`);
  }
}

execFileSync("tar", ["-xzf", archive, "-C", join(work, "x")]);
execFileSync(join(work, "x", "handler-server", "install.sh"), { env, cwd: home });
const window = new Window();
try {
  const attached = await window.ask("client.attach");
  assert.ok(attached.snapshot);
  const made = await window.ask("workspace.create", { cwd: project, label: "Features", focus: true });
  const pane = made.root_pane.pane_id;
  const type = (text) => window.ask("pane.send_text", { pane_id: pane, text }).then(() => window.ask("pane.send_keys", { pane_id: pane, keys: ["enter"] }));
  const seen = (text) => until(`${text} on the screen`, async () => (await window.ask("pane.read", { pane_id: pane, source: "recent" })).read.text.split("\n").some((line) => line.trim() === text));

  await check("typed text reaches the shell and its output reaches the window", async () => {
    await type("echo hangul-가나-$((40+2))");
    await seen("hangul-가나-42");
    assert.ok([...window.output.values()].join("").includes("hangul-가나-42"));
  });
  await check("resizing the window resizes the terminal", async () => {
    window.tell("pane.set_size", { pane_id: pane, cols: 91, rows: 33 });
    await type("stty size");
    await seen("33 91");
  });
  await check("the running command, its folder and its age are recognised", async () => {
    await type("cd / && sleep 47");
    const info = await until("sleep in the foreground", async () => {
      const { process_info: found } = await window.ask("pane.process_info", { pane_id: pane });
      return JSON.stringify(found).includes("sleep") && found;
    });
    assert.ok(JSON.stringify(info).includes('"cwd":"/"'), JSON.stringify(info));
    const { ages } = await window.ask("ext.pane.ages", { pane_ids: [pane] });
    assert.ok(ages[pane] >= 0 && ages[pane] < 30, JSON.stringify(ages));
    await window.ask("pane.send_keys", { pane_id: pane, keys: ["ctrl+c"] });
    return `age ${ages[pane]}s`;
  });
  await check("closing a pane ends every program in it", async () => {
    const { pane: extra } = await window.ask("pane.split", { target_pane_id: pane, direction: "right", cwd: project });
    await window.ask("pane.send_text", { pane_id: extra.pane_id, text: "sh -c 'echo $$ > child; sleep 300' & sleep 301" });
    await window.ask("pane.send_keys", { pane_id: extra.pane_id, keys: ["enter"] });
    const child = await until("the child", () => existsSync(join(project, "child")) && Number(readFileSync(join(project, "child"), "utf8")));
    await window.ask("pane.close", { pane_id: extra.pane_id });
    await until("the child to end", () => {
      try {
        process.kill(child, 0);
        return false;
      } catch {
        return true;
      }
    });
    rmSync(join(project, "child"));
  });
  await check("files are listed, read, written, made, renamed and found", async () => {
    writeFileSync(join(project, "a.txt"), "first needle\n");
    assert.deepEqual((await window.ask("ext.fs.tree", { root: project })).files, ["a.txt"]);
    assert.equal((await window.ask("ext.fs.read", { path: join(project, "a.txt") })).text, "first needle\n");
    await window.ask("ext.fs.write", { path: join(project, "a.txt"), base: "first needle\n", text: "second needle\n" });
    assert.equal(readFileSync(join(project, "a.txt"), "utf8"), "second needle\n");
    await window.ask("ext.fs.create", { root: project, path: "sub/b.txt" });
    await window.ask("ext.fs.rename", { root: project, from: "sub/b.txt", to: "sub/B.txt" });
    assert.ok(JSON.stringify(await window.ask("ext.fs.search", { root: project, query: "needle" })).includes("a.txt"));
    assert.ok(JSON.stringify(await window.ask("ext.fs.find", { root: project, words: ["b.txt"] })).includes("sub/B.txt"));
  });
  await check("a rename never replaces another file, even one that differs only in case", async () => {
    writeFileSync(join(project, "case.txt"), "one");
    const other = join(project, "CASE.txt");
    if (existsSync(other)) return "this disk ignores case";
    writeFileSync(other, "two");
    await assert.rejects(window.ask("ext.fs.rename", { root: project, from: "case.txt", to: "CASE.txt" }));
    assert.equal(readFileSync(other, "utf8"), "two");
    rmSync(other);
  });
  await check("a deleted file goes to the trash", async () => {
    if (!linux) return "only checked on Linux";
    writeFileSync(join(project, "old note.txt"), "keep me");
    await window.ask("ext.fs.trash", { root: project, path: "old note.txt" });
    assert.equal(readFileSync(join(home, ".local", "share", "Trash", "files", "old note.txt"), "utf8"), "keep me");
    assert.ok(readFileSync(join(home, ".local", "share", "Trash", "info", "old note.txt.trashinfo"), "utf8").includes("project/old%20note.txt"));
  });
  await check("git status, changes and worktrees", async () => {
    if (!has("git")) {
      const error = await window.ask("ext.git.status", { root: project }).then((value) => new Error(JSON.stringify(value)), (failure) => failure);
      assert.ok(!/xcode/.test(error.message), error.message);
      return `git is not installed: ${error.message}`;
    }
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-C", project, ...args], { env });
    git("init", "-q", "-b", "main");
    git("add", ".");
    git("commit", "-qm", "first");
    writeFileSync(join(project, "a.txt"), "third needle\n");
    assert.ok(JSON.stringify(await window.ask("ext.git.status", { root: project })).includes("a.txt"));
    assert.ok(JSON.stringify(await window.ask("ext.git.diff", { root: project, path: "a.txt" })).includes("third needle"));
    const tree = await window.ask("worktree.create", { cwd: project, branch: "side", focus: false });
    assert.ok(JSON.stringify(await window.ask("ext.git.worktrees", { root: project })).includes("side"));
    return tree.type;
  });
  await check("a Node program is called by its own name", async () => {
    writeFileSync(join(project, "serve.cjs"), "setTimeout(() => undefined, 60000)");
    await window.ask("pane.send_text", { pane_id: pane, text: `${join(home, ".local", "share", "handler", "server", "node", "bin", "node")} ${join(project, "serve.cjs")}` });
    await window.ask("pane.send_keys", { pane_id: pane, keys: ["enter"] });
    const info = await until("node in the foreground", async () => {
      const text = JSON.stringify(await window.ask("pane.process_info", { pane_id: pane }));
      return text.includes("serve.cjs") && text;
    });
    await window.ask("pane.send_keys", { pane_id: pane, keys: ["ctrl+c"] });
    assert.ok(info.includes('"name":"node"') && !info.includes("MainThread"), info);
  });
  await check("the first talk on a new computer is found", async () => {
    const folder = join(home, ".claude", "projects", "-project");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "11111111-1111-4111-8111-111111111111.jsonl"), `${JSON.stringify({ type: "user", timestamp: new Date().toISOString(), cwd: project, origin: { kind: "human" }, message: { content: "umbrella question" } })}\n`);
    await until("the talk", async () => JSON.stringify(await window.ask("ext.conversation.search", { query: "umbrella" })).includes("umbrella question"), 10_000);
  });
  await check("a schedule runs its command and keeps its log", async () => {
    const saved = await window.ask("schedule.save", { schedule: { name: "tick", command: "echo from-schedule", cwd: project, when: { kind: "daily", times: ["03:00"], days: [0, 1, 2, 3, 4, 5, 6] } } });
    const { run } = await window.ask("schedule.run", { schedule_id: saved.schedule.id });
    await until("the log", async () => JSON.stringify(await window.ask("schedule.log", { run_id: run.id })).includes("from-schedule"));
  });
  await check("the side panel, search and duplicating a session are always on", async () => {
    const { plugins: shown } = await window.ask("plugin.app.list");
    for (const id of ["handler.side", "handler.search", "handler.clone"]) assert.ok(shown.some((plugin) => plugin.plugin_id === id), id);
    const { plugins } = await window.ask("plugin.list");
    assert.deepEqual(plugins, []);
  });
  for (const [method, params] of [
    ["ext.fs.complete", { query: "~/pro" }],
    ["ext.media.list"],
    ["ext.pane.activity"],
    ["ext.usage.insights"],
    ["ext.agent.sessions"],
    ["agent.ui.providers"],
    ["agent.ui.recent_folders"],
    ["settings.overview", { cwd: project }],
    ["integration.list"],
    ["made.list"],
    ["notification.log"],
    ["server.config"],
    ["server.errors"],
    ["stay_awake.get"],
    ["cleanup.plan", { pane_ids: [pane] }],
  ]) await check(method, async () => void (await window.ask(method, params)));
  await check("keeping the computer awake works with systemd, or is refused with a reason", async () => {
    if (!linux) return "only checked on Linux";
    const answer = await window.ask("stay_awake.set", { on: true }).catch((error) => error);
    if (answer instanceof Error) {
      assert.ok(["stay_awake_unsupported", "stay_awake_failed"].includes(answer.code) && answer.message.length > 20, `${answer.code} ${answer.message}`);
      return answer.message;
    }
    assert.equal(answer.on, true);
    await sleep(500);
    const listed = execFileSync("systemd-inhibit", ["--list", "--no-pager"], { encoding: "utf8" });
    assert.match(listed, /Handler.*(idle|sleep)/);
    await window.ask("stay_awake.set", { on: false });
    await until("the block to end", () => !/Handler/.test(execFileSync("systemd-inhibit", ["--list", "--no-pager"], { encoding: "utf8" })));
    return "held and released";
  });
  const log = readFileSync(join(data, "daemon.log"), "utf8");
  const errors = existsSync(join(data, "errors.jsonl")) ? readFileSync(join(data, "errors.jsonl"), "utf8") : "";
  await check("nothing in the log asks for a macOS program", () => assert.doesNotMatch(log + errors, /ENOENT|xcode|\/usr\/sbin|osascript/));
  await check("uninstall typed in a pane finishes: the program is gone and everything has ended", async () => {
    const ids = ["daemon", "holder"].map((name) => Number(readFileSync(join(data, `${name}.pid`), "utf8")));
    window.tell("pane.send_text", { pane_id: pane, text: `${command} server uninstall` });
    window.tell("pane.send_keys", { pane_id: pane, keys: ["enter"] });
    await until("everything to end", () => !existsSync(command) && !existsSync(join(home, ".local", "share", "handler", "server")) && ids.every((id) => {
      try {
        process.kill(id, 0);
        return false;
      } catch {
        return true;
      }
    }), 30_000);
  });
  if (process.argv.includes("--log")) console.log(log, errors);
} finally {
  window.socket.destroy();
  if (existsSync(command)) spawnSync(command, ["server", "uninstall"], { env, stdio: "inherit" });
}
console.log(`${results.ok} ok, ${results.failed.length} failed`);
process.exitCode = results.failed.length > 0 ? 1 : 0;
