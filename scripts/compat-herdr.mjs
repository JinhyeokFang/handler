import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, constants, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, closeSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ownHome } from "./own-home.mjs";
import { inside, root, testEnv, tmpRoot } from "./test-env.mjs";

const verbose = process.argv.includes("--verbose");
const only = process.argv.slice(2).filter((arg) => !arg.startsWith("-"));
const withSsh = process.argv.includes("--fake-ssh");
const report = process.argv.find((arg) => arg.startsWith("--json="))?.slice("--json=".length);
const TIMEOUT_MS = 40_000;
const LATE_MS = 10_000;

const WANTED = "0.9.5";
const RUNS = join(tmpRoot, "dev-compat", "r");
const ISOLATED = join(RUNS, "bin", "herdr");

function isScript(path) {
  const file = openSync(path, "r");
  const head = Buffer.alloc(2);
  readSync(file, head, 0, 2, 0);
  closeSync(file);
  return head.toString("latin1") === "#!";
}

function copyHerdr() {
  mkdirSync(join(RUNS, "bin"), { recursive: true });
  const listed = [join(tmpRoot, "dev-compat", `herdr-${WANTED}`, "herdr-macos-aarch64"), ...(process.env.PATH ?? "").split(delimiter).map((dir) => dir && join(dir, "herdr"))];
  for (const path of listed) {
    if (!path || !existsSync(path) || isScript(path)) continue;
    rmSync(ISOLATED, { force: true });
    copyFileSync(path, ISOLATED, constants.COPYFILE_FICLONE);
    chmodSync(ISOLATED, 0o755);
    const said = spawnSync(ISOLATED, ["--version"], { env: ownHome(RUNS, { PATH: "/usr/bin:/bin" }), encoding: "utf8" }).stdout.trim();
    if (said === `herdr ${WANTED}`) return ISOLATED;
  }
  return null;
}

const herdrBin = only.length === 1 && process.env.HERDR_COMPAT_CHILD === "1" ? ISOLATED : copyHerdr();
if (!herdrBin) {
  console.log(`Skipped: this test needs the herdr ${WANTED} program`);
  process.exit(0);
}

const SECTIONS = ["before", "usage", "layout", "terminal", "graphics", "keys", "agents", "kinds", "attach", "copy", "errors", "worktrees", "machines", "config", "integrations", "sessions", "resume", "lifecycle", "restart"];
const NO_SSH = "The machines section is skipped. herdr only looks for the name ssh on PATH, so a test script with that name is needed. Add --fake-ssh to run it";
if (only.length !== 1) {
  const chosen = (only.length > 0 ? only : SECTIONS).filter((name) => name !== "machines" || withSsh);
  if (!withSsh) console.log(NO_SSH);
  const runs = (names) => Promise.all(
    names.map(
      (name) =>
        new Promise((resolve) => {
          const child = spawn(process.execPath, [fileURLToPath(import.meta.url), name, ...process.argv.slice(2).filter((arg) => arg === "--verbose" || arg === "--fake-ssh" || arg.startsWith("--own="))], { env: { ...process.env, HERDR_COMPAT_CHILD: "1" }, stdio: ["ignore", "pipe", "pipe"] });
          const said = [];
          for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => said.push(chunk));
          child.on("close", (code) => {
            const text = Buffer.concat(said).toString("utf8");
            console.log(`── ${name}\n${text.trimEnd()}`);
            resolve({ code, counts: /(\d+) comparisons: (\d+) the same, (\d+) different for a known reason, (\d+) different/.exec(text)?.slice(1).map(Number) ?? null });
          });
        }),
    ),
  );
  const TIMED = ["lifecycle"];
  const done = [...(await runs(chosen.filter((name) => !TIMED.includes(name)))), ...(await runs(chosen.filter((name) => TIMED.includes(name))))];
  const total = [0, 1, 2, 3].map((at) => done.reduce((sum, entry) => sum + (entry.counts?.[at] ?? 0), 0));
  const broken = done.filter((entry) => entry.counts === null).length;
  console.log(`\n${total[0]} comparisons: ${total[1]} the same, ${total[2]} different for a known reason, ${total[3]} different${broken > 0 ? `, ${broken} sections didn't finish` : ""}`);
  process.exit(done.every((entry) => entry.code === 0) ? 0 : 1);
}

const section = only[0];
if (!SECTIONS.includes(section)) {
  console.error(`No section named ${section}. Choose from ${SECTIONS.join(", ")}`);
  process.exit(2);
}
if (section === "machines" && !withSsh) {
  console.log(NO_SSH);
  process.exit(0);
}
const path = process.env.PATH.split(delimiter).filter((dir) => dir && !["herdr", "handler"].some((name) => existsSync(join(dir, name)))).join(delimiter);
const base = join(RUNS, section);
if (!inside(base)) process.exit(2);
rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
const test = await testEnv(`compat-${section}`, { home: join(base, "handler") });
const herdrDir = join(base, "h");
const herdrCopy = join(herdrDir, "bin", "herdr");
mkdirSync(join(herdrDir, "bin"), { recursive: true });
copyFileSync(herdrBin, herdrCopy, constants.COPYFILE_FICLONE);
chmodSync(herdrCopy, 0o755);

const CONFIG = "onboarding = false\n[update]\nversion_check = false\nmanifest_check = false\n";

function side(name, dir, home, config, command, own) {
  const work = join(dir, "work");
  mkdirSync(work, { recursive: true });
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(config, { recursive: true });
  writeFileSync(join(home, ".profile"), "PS1='$ '\n");
  writeFileSync(join(config, "config.toml"), CONFIG);
  const env = { PATH: `${join(dir, "bin")}:${path}`, USER: process.env.USER, LOGNAME: process.env.LOGNAME, TMPDIR: process.env.TMPDIR, LANG: "en_US.UTF-8", SHELL: "/bin/sh", HTTPS_PROXY: "http://127.0.0.1:9", https_proxy: "http://127.0.0.1:9", ...own };
  ownHome(home, env);
  return { name, dir, home, config, command, env, work, saved: {}, events: [], server: null };
}

const herdr = side("herdr", herdrDir, join(herdrDir, "home"), join(herdrDir, "c", "herdr"), herdrCopy, { XDG_CONFIG_HOME: join(herdrDir, "c"), XDG_STATE_HOME: join(herdrDir, "state") });
const handler = side("Handler", test.configDir, test.home, test.configDir, join(test.configDir, "herdr", "herdr"), { XDG_CONFIG_HOME: join(base, "x", "c"), XDG_STATE_HOME: join(base, "x", "state"), HANDLER_CONFIG_DIR: test.configDir, HANDLER_BIN_PATH: test.bin });
herdr.socket = join(herdr.config, "herdr.sock");
handler.socket = join(handler.config, "handler.sock");
const sides = [herdr, handler];

for (const one of sides) {
  const repo = join(one.work, "repo");
  mkdirSync(repo);
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", ...args], { cwd: repo, env: one.env, stdio: "ignore" });
  git("init");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git("add", ".");
  git("commit", "-m", "first");
  git("branch", "topic");
}

function fill(value, one) {
  if (typeof value === "string") return value.replace(/\{(\w+)\}/g, (whole, key) => (key === "work" ? one.work : key === "home" ? one.home : key === "config" ? one.config : (one.saved[key] ?? whole)));
  if (Array.isArray(value)) return value.map((item) => fill(item, one));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item, one)]));
  return value;
}

function plain(text, one) {
  let out = text;
  for (const [from, to] of [[herdrCopy, "{bin}"], [handler.command, "{bin}"], [test.bin, "{bin}"], [one.work, "{work}"], [one.home, "{home}"], [one.config, "{config}"], [one.env.XDG_CONFIG_HOME, "{xdg}"], [one.dir, "{dir}"], [join(root, "packages", "cli", "dist", "main.js"), "{bin}"]]) out = out.replaceAll(from, to);
  return out
    .replace(/HANDLER_/g, "HERDR_")
    .replace(/handler|herdr/gi, (word) => (word === "HERDR" ? word : "herdr"))
    .replace(/ at line 1 column \d+$/, "")
    .replace(/term_[0-9a-zA-Z]+/g, "{terminal}");
}

const VOLATILE = new Set(["revision", "content_revision", "state_change_seq", "completion_seq", "projection_revision", "shell_pid", "pid", "foreground_process_group_id", "started_unix_ms", "finished_unix_ms", "last_check_unix", "ppid", "build"]);

function shape(value, one, key = "") {
  if (typeof value === "string") return plain(value, one);
  if (VOLATILE.has(key) && typeof value === "number") return "{number}";
  if (Array.isArray(value)) return value.map((item) => shape(item, one));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [plain(name, one), shape(item, one, name)]));
  return value;
}

function compare(left, right, at = "") {
  if (left && right && typeof left === "object" && typeof right === "object" && Array.isArray(left) === Array.isArray(right)) {
    if (Array.isArray(left)) {
      if (left.length !== right.length) return [`${at || "."} count ${left.length} ↔ ${right.length}`];
      return left.flatMap((item, index) => compare(item, right[index], `${at}[${index}]`));
    }
    return Object.keys(left).flatMap((key) => (key in right ? compare(left[key], right[key], `${at}.${key}`) : left[key] === null ? [] : [`${at}.${key} missing (herdr ${JSON.stringify(left[key]).slice(0, 80)})`]));
  }
  if (typeof left === "string" && typeof right === "string" && left !== right && left.includes("\n")) {
    const [a, b] = [left.split("\n"), right.split("\n")];
    const line = a.findIndex((text, index) => text !== b[index]);
    return [`${at || "."} line ${line + 1} ${JSON.stringify(a[line] ?? null)?.slice(0, 300)} ↔ ${JSON.stringify(b[line] ?? null)?.slice(0, 300)}`];
  }
  return left === right ? [] : [`${at || "."} ${JSON.stringify(left)?.slice(0, 200)} ↔ ${JSON.stringify(right)?.slice(0, 200)}`];
}

function extras(left, right, at = "") {
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return [];
  if (Array.isArray(left)) return left.flatMap((item, index) => extras(item, right[index], `${at}[]`));
  return Object.keys(right).flatMap((key) => (key in left ? extras(left[key], right[key], `${at}.${key}`) : right[key] === null ? [] : [`${at}.${key}`]));
}

function parsed(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return text;
  try {
    return JSON.parse(trimmed);
  } catch {
    const lines = trimmed.split("\n");
    try {
      return lines.map((line) => JSON.parse(line));
    } catch {
      return text;
    }
  }
}

function dig(value, at) {
  return at.split(".").reduce((found, key) => found?.[key], value);
}

const KNOWN = [
  [/^CLI shell arguments of pane process-info$/, "herdr starts a login shell with - before its name, and Handler with -l. Both are login shells"],
  [/^CLI (workspace close|session delete|session stop|terminal session (control|observe)) --no-such-option$/, "herdr takes an unknown option as a name, and Handler ends with a usage error"],
  [/^key send-keys (home|end|pageup|pagedown|delete|insert)$/, "Handler accepts a key that herdr doesn't"],
  [/^continuing claude/, "Handler opens claude typed in a terminal as the conversation view of that pane. The conversation ID belongs to that view, and a restart opens it again"],
  [/^picture missing shared memory$/, "Handler doesn't accept shared memory pictures on macOS by default. A setting turns them on"],
  [/^(CLI status --json|socket ping$)/, "This value announces a private channel between window and server. Handler draws windows another way and doesn't use it"],
];
const results = [];
const added = new Set();

function record(id, title, differences, detail) {
  const reason = differences.length > 0 ? KNOWN.find(([name]) => name.test(`${id} ${title}`))?.[1] : undefined;
  results.push({ id, title, ok: differences.length === 0, reason, differences });
  if (reason) console.log(`NOTE  ${id} ${title}: ${reason}`);
  else if (differences.length > 0) {
    console.log(`FAIL  ${id} ${title}`);
    for (const line of differences.slice(0, 12)) console.log(`        ${line}`);
  } else if (verbose) console.log(`ok  ${id} ${title}`);
  if (verbose && detail) console.log(detail);
}

function runSync(one, args, options = {}) {
  const command = options.command ?? one.command;
  const done = spawnSync(command, fill(args, one), { cwd: fill(options.cwd ?? "{work}", one), env: { ...one.env, ...fill(options.env ?? {}, one) }, encoding: "utf8", input: options.input ?? "", timeout: options.timeout ?? TIMEOUT_MS });
  return { code: done.status, out: parsed(done.stdout), err: parsed(done.stderr) };
}

function run(one, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(options.command ?? one.command, fill(args, one), { cwd: fill(options.cwd ?? "{work}", one), env: { ...one.env, ...fill(options.env ?? {}, one) }, stdio: ["pipe", "pipe", "pipe"] });
    const out = [];
    const err = [];
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.stdin.on("error", () => undefined);
    child.stdin.end(options.input ?? "");
    const started = Date.now();
    const timer = setTimeout(() => child.kill("SIGKILL"), options.timeout ?? TIMEOUT_MS);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (signal) console.log(`CUT  ${one.name} ${fill(args, one).join(" ").slice(0, 120)}: ${signal}, ${Date.now() - started}ms`);
      resolve({ code, out: parsed(Buffer.concat(out).toString("utf8")), err: parsed(Buffer.concat(err).toString("utf8")) });
    });
  });
}

function send(one, text, lines = 1, timeout = TIMEOUT_MS) {
  return new Promise((resolve) => {
    const socket = connect(one.socket);
    const got = [];
    let rest = "";
    const finish = () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(got);
    };
    const timer = setTimeout(finish, timeout);
    socket.on("connect", () => socket.write(text));
    socket.on("data", (chunk) => {
      rest += chunk.toString("utf8");
      for (let at = rest.indexOf("\n"); at >= 0; at = rest.indexOf("\n")) {
        got.push(JSON.parse(rest.slice(0, at)));
        rest = rest.slice(at + 1);
      }
      if (got.length >= lines) finish();
    });
    socket.on("error", finish);
    socket.on("close", finish);
  });
}

function judge(id, title, left, right, options = {}) {
  for (const [name, at] of Object.entries(options.save ?? {})) {
    herdr.saved[name] = dig(left, at);
    handler.saved[name] = dig(right, at);
  }
  const pick = options.pick ?? ((value) => value);
  const a = shape(pick(left), herdr);
  const b = shape(pick(right), handler);
  for (const key of extras(a, b)) added.add(key.replace(/^\.(out|result)/, ""));
  record(id, title, compare(a, b), verbose ? `        herdr ${JSON.stringify(a)?.slice(0, 60_000)}\n        Handler ${JSON.stringify(b)?.slice(0, 60_000)}` : null);
}

async function cli(title, args, options = {}) {
  const [left, right] = await Promise.all(sides.map((one) => run(one, args, options)));
  judge("CLI", title, left, right, options);
}

async function api(title, method, params = {}, options = {}) {
  const [left, right] = await Promise.all(sides.map((one) => send(one, `${JSON.stringify({ id: "t", method, params: fill(params, one) })}\n`).then((got) => got[0])));
  judge("socket", title, left, right, options);
}

async function both(id, title, act, options = {}) {
  const until = Date.now() + (options.late ?? 0);
  let [left, right] = await Promise.all(sides.map((one) => act(one)));
  while (Date.now() < until && compare(shape(left, herdr), shape(right, handler)).length > 0) {
    await sleep(500);
    [left, right] = await Promise.all(sides.map((one) => act(one)));
  }
  judge(id, title, left, right, options);
}

async function until(act, wanted, timeout = 10_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const found = await act();
    if (wanted(found) || Date.now() > end) return found;
    await sleep(100);
  }
}

function inFront(name) {
  return Promise.all(sides.map((one) => until(async () => (await run(one, ["pane", "process-info", "--pane", "{pane}"])).out?.result?.process_info?.foreground_processes?.some((each) => each.name === name) ?? false, Boolean, LATE_MS)));
}

async function start(one) {
  const log = openSync(join(one.dir, "server.log"), "a");
  one.server = spawn(one.command, ["server"], { cwd: one.work, env: one.env, stdio: ["ignore", log, log], detached: true });
  closeSync(log);
  await until(() => existsSync(one.socket), Boolean);
  await until(async () => (await send(one, '{"id":"p","method":"ping","params":{}}\n', 1, 1000)).length, Boolean);
}

async function stop(one) {
  runSync(one, ["server", "stop"]);
  await until(() => one.server === null || one.server.exitCode !== null, Boolean, 30_000);
  if (one.server && one.server.exitCode === null) {
    try {
      process.kill(-one.server.pid, "SIGTERM");
    } catch {}
  }
  one.server = null;
}

const schema = JSON.parse(spawnSync(herdrCopy, ["api", "schema", "--json"], { env: herdr.env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).stdout);


const OWN_COMMANDS = ["app", "browser", "import", ...(process.argv.find((arg) => arg.startsWith("--own="))?.slice("--own=".length).split(",") ?? [])];
const methods = schema.schemas.request.oneOf.map((entry) => entry.properties.method.const);
const defs = schema.schemas.request.$defs;
const kinds = defs.Subscription.oneOf.map((entry) => entry).filter((entry) => entry.required.length === 1).map((entry) => entry.properties.type.const);

function listen(one) {
  const socket = connect(one.socket);
  let rest = "";
  socket.on("connect", () => socket.write(`${JSON.stringify({ id: "events", method: "events.subscribe", params: { subscriptions: kinds.map((type) => ({ type })) } })}\n`));
  socket.on("data", (chunk) => {
    rest += chunk.toString("utf8");
    for (let at = rest.indexOf("\n"); at >= 0; at = rest.indexOf("\n")) {
      one.events.push(JSON.parse(rest.slice(0, at)));
      rest = rest.slice(at + 1);
    }
  });
  socket.on("error", () => undefined);
  one.listener = socket;
}

const parts = {
  async before() {
    for (const args of [["status", "--json"], ["status", "server", "--json"], ["pane", "list"], ["api", "snapshot"], ["server", "stop"], ["session", "list", "--json"], ["machine", "list"], ["channel", "show"], ["config", "check"], ["integration", "status"], ["integration", "status", "--outdated-only"]]) await cli(`${args.join(" ")} (without a server)`, args);
  },

  async usage() {
    const help = JSON.parse(readFileSync(join(root, "packages", "cli", "assets", "help.json"), "utf8"));
    const optionsOf = (text) => [...text.matchAll(/^\s+(?:-\w, )?(--[a-z][a-z-]*)/gm)].map((match) => match[1]).sort();
    const commandsOf = (text) => /\nCommands:\n([\s\S]*?)(\n\n|$)/.exec(text)?.[1].split("\n").map((line) => /^  (\S+)/.exec(line)?.[1]).filter(Boolean).sort() ?? [];
    const skipped = ["update", "channel set", "session attach", "plugin update", "terminal attach", "agent attach"];
    const visit = async (at) => {
      const args = [...at, "--help"];
      const [left, right] = await Promise.all(sides.map((one) => run(one, args)));
      const text = String(left.out) + String(left.err);
      const other = String(right.out) + String(right.err);
      const missing = [...optionsOf(text).filter((name) => !optionsOf(other).includes(name)), ...commandsOf(text).filter((name) => !commandsOf(other).includes(name))];
      record("help", args.join(" "), [...(left.code === right.code ? [] : [`exit code ${left.code} ↔ ${right.code}`]), ...missing.map((name) => `${name} missing`)]);
      const below = at.length === 0 ? [...new Set([...Object.keys(help).map((name) => name.split(" ")[0]), "terminal", "plugin"])].filter((name) => !OWN_COMMANDS.includes(name)) : commandsOf(text);
      if (at.length > 0 && below.length === 0 && !skipped.includes(at.join(" "))) await cli(`${at.join(" ")} --no-such-option`, [...at, "--no-such-option"], { pick: (got) => ({ code: got.code }) });
      return below.map((name) => [...at, name]);
    };
    let level = [[]];
    while (level.length > 0) {
      const next = [];
      for (let i = 0; i < level.length; i += 6) next.push(...(await Promise.all(level.slice(i, i + 6).map(visit))).flat());
      level = next;
    }
    for (const args of [["channel", "show"], ["channel", "set", "nope"], ["update", "--nope"], ["--version"], ["-V"], ["no-such-command"], ["--no-such-option"], ["pane"], ["pane", "no-such"], ["--session"], ["--session", "a/b", "status"], ["--machine", "nope", "pane", "list"], ["--remote"]]) await cli(args.join(" "), args, { pick: (got) => ({ code: got.code, out: args[0].toLowerCase().startsWith("--v") || args[0] === "-V" ? got.out : null }) });
    for (const shell of ["bash", "elvish", "fish", "powershell", "zsh"]) await cli(`completion ${shell}`, ["completion", shell], { pick: (got) => ({ code: got.code, some: String(got.out).length > 1000 }) });
  },

  async layout() {
    sides.forEach(listen);
    await sleep(300);
    await cli("status --json", ["status", "--json"]);
    await api("ping", "ping");
    await cli("workspace list (empty)", ["workspace", "list"]);
    await cli("workspace create", ["workspace", "create", "--label", "one", "--cwd", "{work}"], { save: { ws: "out.result.workspace.workspace_id", tab: "out.result.tab.tab_id", pane: "out.result.root_pane.pane_id" } });
    await cli("workspace create --env --no-focus", ["workspace", "create", "--label", "two", "--cwd", "{work}/repo", "--env", "A=1", "--no-focus"], { save: { ws2: "out.result.workspace.workspace_id", pane2: "out.result.root_pane.pane_id" } });
    await cli("workspace create without name and folder", ["workspace", "create", "--focus"], { save: { ws3: "out.result.workspace.workspace_id" } });
    await cli("workspace list", ["workspace", "list"]);
    await cli("workspace get", ["workspace", "get", "{ws}"]);
    await cli("workspace get missing", ["workspace", "get", "w99"]);
    await cli("workspace focus", ["workspace", "focus", "{ws}"]);
    await cli("workspace rename", ["workspace", "rename", "{ws3}", "three", "words"]);
    await cli("workspace report-metadata", ["workspace", "report-metadata", "{ws}", "--source", "test:a", "--token", "k=v", "--seq", "1"]);
    await cli("workspace report-metadata old sequence", ["workspace", "report-metadata", "{ws}", "--source", "test:a", "--token", "k=old", "--seq", "1"]);
    await cli("workspace report-metadata wrong ttl", ["workspace", "report-metadata", "{ws}", "--source", "test:a", "--token", "k=v", "--ttl-ms", "0"]);
    await cli("workspace get (token)", ["workspace", "get", "{ws}"]);
    await api("workspace.move", "workspace.move", { workspace_id: "{ws3}", insert_index: 0 });
    await api("workspace.move_block", "workspace.move_block", { workspace_ids: ["{ws3}"], before_workspace_id: null });
    await cli("tab create", ["tab", "create", "--workspace", "{ws}", "--label", "second", "--cwd", "{work}"], { save: { tab2: "out.result.tab.tab_id", tabPane: "out.result.root_pane.pane_id" } });
    await cli("tab create without name", ["tab", "create", "--workspace", "{ws}", "--focus"], { save: { tab3: "out.result.tab.tab_id" } });
    await cli("tab list", ["tab", "list"]);
    await cli("tab list --workspace", ["tab", "list", "--workspace", "{ws}"]);
    await cli("tab get", ["tab", "get", "{tab2}"]);
    await cli("tab rename", ["tab", "rename", "{tab2}", "new", "name"]);
    await cli("tab focus", ["tab", "focus", "{tab}"]);
    await api("tab.move", "tab.move", { tab_id: "{tab2}", insert_index: 0 });
    await cli("tab close", ["tab", "close", "{tab3}"]);
    await cli("tab close missing", ["tab", "close", "{tab3}"]);
    await cli("pane split right", ["pane", "split", "{pane}", "--direction", "right", "--ratio", "0.4", "--cwd", "{work}/repo", "--env", "B=2", "--no-focus"], { save: { right: "out.result.pane.pane_id" } });
    await cli("pane split down --focus", ["pane", "split", "--pane", "{right}", "--direction", "down", "--focus", "--right-click", "pane"], { save: { down: "out.result.pane.pane_id" } });
    await cli("pane split --current", ["pane", "split", "--current", "--direction", "right"], { env: { HERDR_PANE_ID: "{pane2}", HANDLER_PANE_ID: "{pane2}" }, save: { cur: "out.result.pane.pane_id" } });
    await cli("pane split without target", ["pane", "split", "--direction", "right"], { save: { plain: "out.result.pane.pane_id" } });
    await cli("pane close", ["pane", "close", "{plain}"]);
    await cli("pane list", ["pane", "list"]);
    await cli("pane list --workspace", ["pane", "list", "--workspace", "{ws}"]);
    await cli("pane current", ["pane", "current"]);
    await cli("pane current --pane", ["pane", "current", "--pane", "{pane}"]);
    await cli("pane get", ["pane", "get", "{down}"]);
    await cli("pane layout", ["pane", "layout", "--pane", "{pane}"]);
    for (const direction of ["left", "right", "up", "down"]) await cli(`pane neighbor ${direction}`, ["pane", "neighbor", "--direction", direction, "--pane", "{right}"]);
    await cli("pane edges", ["pane", "edges", "--pane", "{right}"]);
    await cli("pane focus --direction", ["pane", "focus", "--direction", "left", "--pane", "{down}"]);
    await cli("pane focus no neighbor", ["pane", "focus", "--direction", "left", "--pane", "{pane}"]);
    await cli("pane resize", ["pane", "resize", "--direction", "right", "--amount", "0.1", "--pane", "{pane}"]);
    await cli("pane resize no border", ["pane", "resize", "--direction", "up", "--pane", "{pane}"]);
    await cli("pane swap --direction", ["pane", "swap", "--direction", "right", "--pane", "{pane}"]);
    await cli("pane swap two panes", ["pane", "swap", "--source-pane", "{pane}", "--target-pane", "{down}"]);
    await cli("pane swap same pane", ["pane", "swap", "--source-pane", "{pane}", "--target-pane", "{pane}"]);
    await cli("pane swap other tab", ["pane", "swap", "--source-pane", "{pane}", "--target-pane", "{tabPane}"]);
    await cli("pane zoom --on", ["pane", "zoom", "{pane}", "--on"]);
    await cli("pane zoom --on again", ["pane", "zoom", "{pane}", "--on"]);
    await cli("pane zoom --off", ["pane", "zoom", "{pane}", "--off"]);
    await cli("pane zoom --toggle", ["pane", "zoom", "--pane", "{pane}", "--toggle"]);
    await cli("pane zoom --toggle back", ["pane", "zoom", "--pane", "{pane}"]);
    await cli("pane rename", ["pane", "rename", "{pane}", "my", "pane"]);
    await cli("pane rename --clear", ["pane", "rename", "{pane}", "--clear"]);
    await cli("pane input", ["pane", "input", "{pane}", "--right-click", "pane"]);
    await cli("pane input herdr", ["pane", "input", "{pane}", "--right-click", "herdr"]);
    await cli("pane move other tab", ["pane", "move", "{down}", "--tab", "{tab2}", "--split", "right", "--ratio", "0.3"], { save: { moved: "out.result.move_result.pane.pane_id" } });
    await cli("pane move new tab", ["pane", "move", "{right}", "--new-tab", "--workspace", "{ws}", "--label", "made"]);
    await cli("pane move new workspace", ["pane", "move", "{down}", "--new-workspace", "--label", "made ws", "--tab-label", "made tab"]);
    await cli("pane get old ID", ["pane", "get", "{down}"]);
    await api("layout.export", "layout.export", { tab_id: "{tab}" });
    await api("layout.apply", "layout.apply", { workspace_id: "{ws}", tab_label: "applied", root: { type: "split", direction: "right", ratio: 0.3, first: { type: "pane", label: "l", cwd: "{work}" }, second: { type: "pane", command: ["sleep", "100"] } } }, { save: { applied: "result.layout.tab_id" } });
    await api("layout.export of the new one", "layout.export", { tab_id: "{applied}" });
    await api("layout.set_split_ratio", "layout.set_split_ratio", { tab_id: "{applied}", path: [], ratio: 0.6 });
    await cli("api snapshot", ["api", "snapshot"]);
    await cli("workspace close", ["workspace", "close", "{ws3}"]);
    await sleep(800);
    await both("events", "kinds seen so far", async (one) => Object.fromEntries([...new Set(one.events.map((event) => event.event).filter(Boolean))].map((name) => [name, true])));
    for (const kind of new Set(herdr.events.map((event) => event.event).filter(Boolean))) {
      if (!handler.events.some((event) => event.event === kind)) continue;
      await both("events", `first content of ${kind}`, async (one) => one.events.find((event) => event.event === kind));
    }
    if (verbose) for (const one of sides) writeFileSync(join(one.dir, "events.json"), one.events.map((event) => JSON.stringify(event)).join("\n"));
    const count = (one) => {
      const counts = {};
      for (const { event } of one.events) if (event && !["pane_updated", "pane_output_changed", "layout_updated", "workspace_updated"].includes(event)) counts[event] = (counts[event] ?? 0) + 1;
      return counts;
    };
    await both("events", "times each kind came", async (one) => count(one));
  },

  async terminal() {
    await cli("workspace create", ["workspace", "create", "--label", "term", "--cwd", "{work}"], { save: { ws: "out.result.workspace.workspace_id", tab: "out.result.tab.tab_id", pane: "out.result.root_pane.pane_id" } });
    await cli("pane wait-output prompt", ["pane", "wait-output", "{pane}", "--match", "$", "--timeout", "8000"]);
    await cli("pane run", ["pane", "run", "{pane}", "printf", "'one\\ntwo\\n'"]);
    await cli("pane wait-output --regex", ["pane", "wait-output", "{pane}", "--regex", "^tw[o]$", "--timeout", "8000"]);
    await cli("pane wait-output timeout", ["pane", "wait-output", "{pane}", "--match", "never-there", "--timeout", "300"]);
    await sleep(300);
    for (const source of ["visible", "recent", "recent-unwrapped", "detection"]) await cli(`pane read --source ${source}`, ["pane", "read", "{pane}", "--source", source]);
    await cli("pane read --lines", ["pane", "read", "{pane}", "--lines", "2"]);
    await cli("pane read --format ansi", ["pane", "read", "{pane}", "--format", "ansi"], { pick: (got) => ({ code: got.code, text: String(got.out).replace(/\x1b\[[0-9;]*m/g, "").replace(/\r/g, "").trimEnd() }) });
    await api("pane.read", "pane.read", { pane_id: "{pane}", source: "recent" });
    await cli("pane send-text", ["pane", "send-text", "{pane}", "echo typed"]);
    await cli("pane send-keys", ["pane", "send-keys", "{pane}", "enter"]);
    await cli("pane send-keys wrong key", ["pane", "send-keys", "{pane}", "nokey"]);
    await cli("pane wait-output typed text", ["pane", "wait-output", "{pane}", "--regex", "^typed", "--timeout", "8000"]);
    await cli("pane run long output", ["pane", "run", "{pane}", "clear; i=0; while [ $i -lt 300 ]; do echo line$i; i=$((i+1)); done; echo fin"]);
    await cli("pane wait-output fin", ["pane", "wait-output", "{pane}", "--regex", "^fin", "--timeout", "8000"], { pick: (got) => ({ code: got.code }) });
    await sleep(300);
    await cli("pane read default lines", ["pane", "read", "{pane}"]);
    await cli("pane read --source recent --lines 200", ["pane", "read", "{pane}", "--source", "recent", "--lines", "200"]);
    await api("pane.scroll", "pane.scroll", { pane_id: "{pane}", offset_from_bottom: 50 }, { save: { revision: "result.pane.revision" } });
    await cli("pane read visible (scrolled up)", ["pane", "read", "{pane}", "--source", "visible"]);
    await api("pane.scroll bottom", "pane.scroll", { pane_id: "{pane}", offset_from_bottom: 0 });
    await api("pane.selection.read", "pane.selection.read", { pane_id: "{pane}", anchor: { row: 0, col: 0 }, cursor: { row: 1, col: 3 } });
    const withoutArgs = (got) => ({ code: got.code, id: got.out.id, info: { ...got.out.result.process_info, foreground_processes: got.out.result.process_info.foreground_processes?.map(({ argv, cmdline, ...rest }) => rest) } });
    await cli("pane process-info", ["pane", "process-info", "--pane", "{pane}"], { pick: withoutArgs });
    await cli("shell arguments of pane process-info", ["pane", "process-info", "--pane", "{pane}"], { pick: (got) => got.out.result.process_info.foreground_processes?.[0].argv });
    await cli("pane run sleep", ["pane", "run", "{pane}", "sleep 30"]);
    await inFront("sleep");
    await sleep(700);
    await cli("pane process-info while running", ["pane", "process-info", "--pane", "{pane}"]);
    await cli("pane send-keys ctrl+c", ["pane", "send-keys", "{pane}", "ctrl+c"]);
    await api("pane.clear", "pane.clear", { pane_id: "{pane}" });
    await sleep(300);
    await cli("pane read after clearing", ["pane", "read", "{pane}"]);
    await cli("title change", ["pane", "run", "{pane}", "clear; printf '\\033]0;⠋ my title\\007'; sleep 1"]);
    await sleep(500);
    await cli("pane get title", ["pane", "get", "{pane}"]);
    await sleep(900);
    await cli("folder after cd", ["pane", "run", "{pane}", "cd repo; echo moved"]);
    await cli("pane wait-output moved", ["pane", "wait-output", "{pane}", "--regex", "^moved", "--timeout", "5000"], { pick: (got) => ({ code: got.code }) });
    await sleep(500);
    await cli("pane get folder", ["pane", "get", "{pane}"]);
    await cli("pane split follows the folder", ["pane", "split", "{pane}", "--direction", "right"], { save: { right: "out.result.pane.pane_id" } });
    await cli("environment variable", ["pane", "run", "{right}", "clear; env | grep -E '^(HERDR|HANDLER)_' | sort; \"${HERDR_BIN_PATH:-$HANDLER_BIN_PATH}\" pane current --current | head -c 400; echo; echo envend"]);
    await cli("wait for the environment variable", ["pane", "wait-output", "{right}", "--regex", "^envend", "--timeout", "9000"], { pick: (got) => ({ code: got.code }) });
    const inPane = async (one) => String((await run(one, ["pane", "read", "{right}", "--source", "recent-unwrapped"])).out).split("\n");
    await both("environment", "environment variables in a pane (same names in HERDR_ and HANDLER_)", async (one) => {
      const names = ["ENV", "SOCKET_PATH", "BIN_PATH", "WORKSPACE_ID", "TAB_ID", "PANE_ID"].map((name) => `${one === herdr ? "HERDR" : "HANDLER"}_${name}`);
      return Object.fromEntries((await inPane(one)).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]).filter(([name]) => names.includes(name)).map(([name, value]) => [plain(name, one), plain(value, one).replace(/\{config\}\/\w+\.sock/, "{socket}")]));
    });
    await both("environment", "a pane has no HERDR_ of another program", async (one) => one === herdr || !(await inPane(one)).some((line) => line.startsWith("HERDR_")));
    await both("environment", "typing herdr in a pane runs the one the user installed", async (one) => {
      const own = join(one.work, "own");
      mkdirSync(own, { recursive: true });
      writeFileSync(join(own, "herdr"), "#!/bin/sh\necho users-own-herdr\n", { mode: 0o755 });
      const pane = (await run(one, ["tab", "create", "--workspace", "{ws}", "--label", "own", "--env", `PATH=${own}:/usr/bin:/bin`])).out.result.root_pane.pane_id;
      await sleep(1000);
      await run(one, ["pane", "run", pane, "herdr --version"]);
      return (await run(one, ["pane", "wait-output", pane, "--regex", "^users-own-herdr", "--timeout", "5000"])).code;
    });
    await both("environment", "a command called in a pane knows that pane", async (one) => {
      const got = await run(one, ["pane", "read", "{right}", "--source", "recent-unwrapped"]);
      const line = String(got.out).split("\n").find((text) => text.startsWith('{"id"'));
      return line ? /"pane_id":"([^"]+)"/.exec(line)?.[1] : null;
    });
    await both("input", "printed text doesn't come back as input and run", async (one) => {
      const order = "\recho RAN-$((40+2))\r";
      const bodies = [
        `\x1b_Ga=q,i=1${order},s=1,v=1,f=99;AAAA\x1b\\`,
        `\x1b_Ga=q,i=1,I=2${order},s=1,v=1,f=24;AAAA\x1b\\`,
        `\x1b_Ga=q,i=1,p=3${order},s=1,v=1,f=24;AAAA\x1b\\`,
        `\x1b_Ga=q,i=1,s=1,v=1,f=24,t=f;${Buffer.from(`/tmp/${order}`).toString("base64")}\x1b\\`,
        `\x1b]0;${order.replaceAll("\r", "\n")}\x07\x1b[21t\x1b[20t`,
        `\x1b]2;echo RAN-$((40+2))\x07\x1b[21t`,
        `\x1bP$q${order}\x1b\\`,
        `\x1bP+q${order}\x1b\\`,
        `\x1b]52;c;${Buffer.from(order).toString("base64")}\x07\x1b]52;c;?\x07`,
        `\x1b]7501;?${order}\x07`,
        `\x1b]4;1;${order}\x07\x1b]10;${order}\x07\x1b]10;?\x07`,
        `\x1b[>q\x1b[c\x1b[6n\x05`,
      ];
      writeFileSync(join(one.work, "evil.txt"), `${bodies.join("\n")}\nshown\n`);
      await run(one, ["pane", "run", "{pane}", "cat ../evil.txt; sleep 1"]);
      await sleep(2500);
      await run(one, ["pane", "send-keys", "{pane}", "enter"]);
      await sleep(500);
      const text = String((await run(one, ["pane", "read", "{pane}", "--source", "recent"])).out);
      return { shown: text.includes("shown"), ran: text.includes("RAN-42") };
    });
    await cli("clear the prompt", ["pane", "send-keys", "{pane}", "ctrl+u"]);
    await cli("end the pane's program", ["pane", "run", "{right}", "exit"]);
    await until(async () => (await run(handler, ["pane", "list", "--workspace", "{ws}"])).out.result.panes.length, (count) => count === 1, 5000);
    await cli("pane list after the end", ["pane", "list", "--workspace", "{ws}"]);
    await cli("workspace close", ["workspace", "close", "{ws}"]);
  },

  async graphics() {
    for (const one of [herdr, handler]) {
      const file = join(one.config, "config.toml");
      writeFileSync(file, `${existsSync(file) ? readFileSync(file, "utf8") : ""}\n[terminal]\nkitty_graphics = true\n`);
    }
    await both("picture", "read the settings again", async (one) => (await run(one, ["server", "reload-config"])).code);
    await cli("workspace create", ["workspace", "create", "--label", "graphics", "--cwd", "{work}"], { save: { pane: "out.result.root_pane.pane_id" } });
    const pixels = (count) => Buffer.alloc(count * 3, 9).toString("base64");
    const sent = (control, count = 0) => `\x1b_G${control}${count ? `;${pixels(count)}` : ""}\x1b\\`;
    const asks = {
      "save a picture": sent("a=t,i=1,f=24,s=2,v=2", 4),
      "add a frame": sent("a=f,i=1,f=24,s=2,v=2,z=50", 4),
      "draw on from the previous frame": sent("a=f,i=1,f=24,s=1,v=1,c=2", 1),
      "draw on from a missing frame": sent("a=f,i=1,f=24,s=1,v=1,c=9", 1),
      "change an existing frame": sent("a=f,i=1,f=24,s=1,v=1,r=2,x=1", 1),
      "a frame larger than the picture": sent("a=f,i=1,f=24,s=3,v=2", 6),
      "a frame of a missing picture": sent("a=f,i=5,f=24,s=1,v=1", 1),
      "play": sent("a=a,i=1,s=3,v=1"),
      "play a missing picture": sent("a=a,i=5,s=3"),
      "join frames": sent("a=c,i=1,r=2,c=1,w=1,h=1"),
      "join a missing frame": sent("a=c,i=1,r=9,c=1"),
      "join past the edge": sent("a=c,i=1,r=2,c=1,x=1,w=2,h=1"),
      "join onto itself": sent("a=c,i=1,r=1,c=1"),
      "missing shared memory": `\x1b_Ga=q,i=1,t=s,f=24,s=1,v=1;${Buffer.from("/handler-compat-none").toString("base64")}\x1b\\`,
      ...Object.fromEntries([[1, 5, 2], [70, 5, 1], [75, 5, 2], [76, 5, 2], [79, 9, 1]].map(([column, columns, rows]) => [`cursor column ${column} ${columns}x${rows}`, `\x1b[2J\x1b[3;${column}H${sent(`a=T,i=9,f=24,s=2,v=2,c=${columns},r=${rows},q=2`, 4)}\x1b[6n`])),
    };
    const ask = `import json, os, select, sys, termios, tty
kept = termios.tcgetattr(0)
tty.setraw(0)
said = {}
os.write(1, b"\\x1b[8;24;80t")
for name, text in json.load(open("asks.json")).items():
    os.write(1, text.encode())
    said[name] = ""
    while select.select([0], [], [], 0.2 if said[name] else 1.5)[0]:
        said[name] += os.read(0, 4096).decode()
said["columns"] = os.get_terminal_size(1).columns
termios.tcsetattr(0, termios.TCSADRAIN, kept)
json.dump(said, open("said.part", "w"))
os.rename("said.part", "said.json")
`;
    const answers = new Map();
    for (const one of [herdr, handler]) {
      writeFileSync(join(one.work, "asks.json"), JSON.stringify(asks));
      writeFileSync(join(one.work, "ask.py"), ask);
      await run(one, ["pane", "run", "{pane}", "python3 -I ask.py"]);
      await until(async () => existsSync(join(one.work, "said.json")), (made) => made, 20_000);
      answers.set(one, existsSync(join(one.work, "said.json")) ? JSON.parse(readFileSync(join(one.work, "said.json"), "utf8")) : {});
    }
    for (const name of [...Object.keys(asks), "columns"]) await both("picture", name, async (one) => answers.get(one)[name] ?? "no answer");
  },

  async keys() {
    await cli("workspace create", ["workspace", "create", "--label", "keys", "--cwd", "{work}"], { save: { pane: "out.result.root_pane.pane_id" } });
    writeFileSync(join(herdr.work, "keys.sh"), "stty raw -echo; dd bs=1 count=$1 2>/dev/null | od -An -tx1 | tr -s ' \\n' ' '; stty sane\n");
    writeFileSync(join(handler.work, "keys.sh"), readFileSync(join(herdr.work, "keys.sh")));
    const keys = [["esc", 1], ["tab", 1], ["shift+tab", 3], ["up", 3], ["down", 3], ["left", 3], ["right", 3], ["home", 3], ["end", 3], ["pageup", 4], ["pagedown", 4], ["delete", 4], ["insert", 4], ["backspace", 1], ["space", 1], ["ctrl+c", 1], ["C-c", 1], ["alt+x", 2], ["ctrl+left", 6], ["shift+up", 6], ["f1", 3], ["f5", 5], ["f12", 5], ["minus", 1], ["comma", 1], ["plus", 1], ["backtick", 1], ["shift+a", 1], ["ctrl+space", 1], ["ctrl+alt+a", 2], ["enter", 1], ["shift+enter", 1], ["ctrl+enter", 1]];
    for (const [key, size] of keys) {
      await both("key", `send-keys ${key}`, async (one) => {
        const mark = `K${keys.findIndex(([name]) => name === key)}E`;
        await run(one, ["pane", "run", "{pane}", `clear; echo ready; sh keys.sh ${size}; echo ${mark}`]);
        await run(one, ["pane", "wait-output", "{pane}", "--regex", "^ready", "--timeout", "5000"]);
        await sleep(250);
        const sent = await run(one, ["pane", "send-keys", "{pane}", key]);
        if (sent.code !== 0) await run(one, ["pane", "send-text", "{pane}", "z".repeat(size)]);
        const seen = await run(one, ["pane", "wait-output", "{pane}", "--regex", `^[^e]*${mark}`, "--timeout", "2500"]);
        if (seen.code !== 0) {
          await run(one, ["pane", "send-text", "{pane}", "z".repeat(size)]);
          await sleep(300);
          await run(one, ["pane", "send-keys", "{pane}", "ctrl+u"]);
        }
        const read = await run(one, ["pane", "read", "{pane}"]);
        return { sent: sent.code, err: sent.err, bytes: /ready\s*\n([^\n]*)/.exec(String(read.out).replace(/^-?sh: .*\n/gm, ""))?.[1].trim() };
      });
    }
  },

  async agents() {
    await cli("workspace create", ["workspace", "create", "--label", "agents", "--cwd", "{work}"], { save: { ws: "out.result.workspace.workspace_id", pane: "out.result.root_pane.pane_id" } });
    await cli("agent list none", ["agent", "list"]);
    await cli("put a program in front", ["pane", "run", "{pane}", "cat > /dev/null"], { pick: (got) => got.code });
    await inFront("cat");
    await sleep(800);
    await cli("pane report-agent", ["pane", "report-agent", "{pane}", "--source", "custom:x", "--agent", "myagent", "--state", "working", "--message", "busy", "--seq", "5"]);
    await cli("agent list", ["agent", "list"]);
    await cli("agent get", ["agent", "get", "{pane}"]);
    await cli("agent rename", ["agent", "rename", "{pane}", "worker"]);
    await cli("agent get by name", ["agent", "get", "worker"]);
    await cli("agent wait timeout", ["agent", "wait", "worker", "--until", "blocked", "--timeout", "300"]);
    await cli("pane report-agent old sequence", ["pane", "report-agent", "{pane}", "--source", "custom:x", "--agent", "myagent", "--state", "blocked", "--seq", "4"]);
    await cli("agent get after the sequence", ["agent", "get", "worker"]);
    await cli("pane report-agent blocked", ["pane", "report-agent", "{pane}", "--source", "custom:x", "--agent", "myagent", "--state", "blocked", "--seq", "6"]);
    await cli("agent wait", ["agent", "wait", "worker", "--until", "blocked", "--timeout", "3000"]);
    await cli("agent prompt blocked", ["agent", "prompt", "worker", "hello"]);
    await cli("pane report-agent idle", ["pane", "report-agent", "{pane}", "--source", "custom:x", "--agent", "myagent", "--state", "idle", "--seq", "7"]);
    await cli("agent get idle", ["agent", "get", "worker"]);
    await cli("pane report-agent-session", ["pane", "report-agent-session", "{pane}", "--source", "custom:x", "--agent", "myagent", "--seq", "8", "--agent-session-id", "abc-123", "--", "myagent", "--resume", "abc-123"]);
    await cli("agent get session", ["agent", "get", "worker"]);
    await cli("pane report-metadata", ["pane", "report-metadata", "{pane}", "--source", "custom:x", "--title", "title", "--display-agent", "My Agent", "--state-label", "idle=resting", "--token", "a=1", "--seq", "9"]);
    await cli("agent get shown values", ["agent", "get", "worker"]);
    await cli("pane report-metadata clear", ["pane", "report-metadata", "{pane}", "--source", "custom:x", "--clear-title", "--clear-display-agent", "--clear-state-labels", "--clear-token", "a", "--seq", "10"]);
    await cli("agent get after clearing", ["agent", "get", "worker"]);
    await cli("agent read", ["agent", "read", "worker", "--source", "visible"]);
    await cli("agent send-keys", ["agent", "send-keys", "worker", "ctrl+u"]);
    await cli("agent focus", ["agent", "focus", "worker"]);
    await cli("agent explain", ["agent", "explain", "worker", "--json"]);
    await api("agent.view.set", "agent.view.set", { source: "custom:x", label: "mine", sort: [{ field: "attention", order: "desc" }] });
    await api("agent.view.clear", "agent.view.clear", { source: "custom:x" });
    await cli("agent rename wrong name", ["agent", "rename", "{pane}", "Bad Name"]);
    await cli("agent rename --clear", ["agent", "rename", "{pane}", "--clear"]);
    await cli("pane release-agent", ["pane", "release-agent", "{pane}", "--source", "custom:x", "--agent", "myagent", "--seq", "11"]);
    await sleep(500);
    await cli("agent list after release", ["agent", "list"]);
    await cli("agent start unknown kind", ["agent", "start", "a1", "--kind", "nokind", "--pane", "{pane}"]);
    await cli("agent start wrong name", ["agent", "start", "A 1", "--kind", "codex", "--pane", "{pane}"]);
    await cli("agent explain --file", ["agent", "explain", "--file", "{work}/screen.txt", "--agent", "codex", "--json"]);
    await cli("workspace close", ["workspace", "close", "{ws}"]);
  },

  async kinds() {
    const names = ["pi", "codex", "gemini", "cursor-agent", "devin", "agy", "cline", "omp", "mastracode", "opencode", "copilot", "kimi", "kiro-cli", "droid", "amp", "grok", "hermes", "kilo", "qodercli", "qwen", "letta", "maki", "muse", "muse-bin-1.2", "plainprog"];
    const source = join(base, "agent.c");
    writeFileSync(source, '#include <stdio.h>\n#include <unistd.h>\nint main(void){char c;printf("ready> ");fflush(stdout);while(read(0,&c,1)>0)if(c==4||c==3)break;return 0;}\n');
    if (spawnSync("cc", ["-o", join(base, "agent"), source]).status !== 0) {
      console.log("No C compiler, so the comparison of agent kinds is skipped");
      return;
    }
    const script = "#!/usr/bin/env node\nprocess.stdout.write('ready> '); process.stdin.on('data', () => undefined);\n";
    for (const one of sides) {
      const bin = join(one.work, "agents");
      mkdirSync(bin);
      for (const name of names) copyFileSync(join(base, "agent"), join(bin, name));
      writeFileSync(join(bin, "gemini"), script, { mode: 0o755 });
      writeFileSync(join(bin, "wrapped"), "sleep 1000\n");
    }
    await cli("workspace create", ["workspace", "create", "--label", "kinds", "--cwd", "{work}", "--env", "PATH={work}/agents:/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin"], { save: { ws: "out.result.workspace.workspace_id", tab: "out.result.tab.tab_id" } });
    await Promise.all(sides.map(async (one) => {
      const panes = [];
      for (const name of names) panes.push([name, (await run(one, ["tab", "create", "--workspace", "{ws}", "--label", name, "--env", `PATH=${one.work}/agents:${path}`])).out.result.root_pane.pane_id]);
      const wrapped = (await run(one, ["tab", "create", "--workspace", "{ws}", "--label", "wrapped", "--env", "HERDR_AGENT=codex"])).out.result.root_pane.pane_id;
      await sleep(1500);
      await Promise.all(panes.map(([name, pane]) => run(one, ["pane", "run", pane, `${one.work}/agents/${name}`])));
      await run(one, ["pane", "run", wrapped, `sh ${one.work}/agents/wrapped`]);
      one.saved.byName = Object.fromEntries([...panes, ["wrapped", wrapped]]);
    }));
    await sleep(6000);
    await both("agents", "kind and state recognized for each program name", async (one) => {
      const listed = (await run(one, ["pane", "list", "--workspace", "{ws}"])).out.result.panes;
      return Object.fromEntries(Object.entries(one.saved.byName).map(([name, pane]) => {
        const info = listed.find((each) => each.pane_id === pane);
        return [name, [info?.agent ?? null, info?.agent_status, info?.display_agent ?? null]];
      }));
    }, { late: LATE_MS });
    await both("agents", "start each kind with agent start", async (one) => {
      const kinds = ["codex", "opencode", "kiro", "cursor", "grok"];
      return Object.fromEntries(await Promise.all(kinds.map(async (kind) => {
        const pane = (await run(one, ["tab", "create", "--workspace", "{ws}", "--label", `start-${kind}`, "--env", `PATH=${one.work}/agents:${path}`])).out.result.root_pane.pane_id;
        await sleep(1500);
        const got = await run(one, ["agent", "start", `my-${kind}`, "--kind", kind, "--pane", pane, "--timeout", "12000", "--", "--flag", "two words"]);
        const info = await run(one, ["agent", "get", `my-${kind}`]);
        const text = String((await run(one, ["agent", "read", `my-${kind}`, "--source", "recent-unwrapped"])).out).split("\n").find((line) => line.includes("--flag"));
        return [kind, { code: got.code, err: got.err, argv: got.out?.result?.argv?.slice(1), status: info.out?.result?.agent?.agent_status, agent: info.out?.result?.agent?.agent, typed: text?.replace(/.*agents\//, "").replace(/^\$ /, "") }];
      })));
    });
    await cli("agent prompt --wait", ["agent", "prompt", "my-codex", "hello", "--wait", "--timeout", "7000"], { pick: (got) => ({ code: got.code, err: got.err }) });
    await cli("agent explain codex", ["agent", "explain", "my-codex", "--json"]);
    await cli("agent explain text", ["agent", "explain", "my-codex"]);
    await cli("agent list", ["agent", "list"], { pick: (got) => got.out.result.agents.map((each) => [each.name ?? null, each.agent, each.agent_status]).sort() });
  },

  async attach() {
    const { default: headless } = await import("@xterm/headless");
    const pty = await import("node-pty");
    const shown = async (chunks, cols, rows) => {
      const screen = new headless.Terminal({ cols, rows, allowProposedApi: true });
      for (const chunk of chunks) await new Promise((resolve) => screen.write(chunk, resolve));
      const buffer = screen.buffer.active;
      return Array.from({ length: rows }, (_, y) => buffer.getLine(buffer.baseY + y)?.translateToString(true).trimEnd() ?? "").join("\n").trimEnd();
    };
    const session = (one, args, act) =>
      new Promise((resolve) => {
        const child = spawn(one.command, fill(args, one), { cwd: one.work, env: one.env, stdio: ["pipe", "pipe", "pipe"] });
        const lines = [];
        const errors = [];
        let rest = "";
        child.stdout.on("data", (chunk) => {
          rest += chunk.toString("utf8");
          for (let at = rest.indexOf("\n"); at >= 0; at = rest.indexOf("\n")) {
            lines.push(JSON.parse(rest.slice(0, at)));
            rest = rest.slice(at + 1);
          }
        });
        child.stderr.on("data", (chunk) => errors.push(chunk));
        const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
        child.on("close", async (code) => {
          clearTimeout(timer);
          const frames = lines.filter((line) => line.type === "terminal.frame");
          const last = frames.at(-1);
          resolve({ code, first: frames[0] ? { ...frames[0], bytes: frames[0].bytes.length > 0 } : null, screen: last ? await shown(frames.map((each) => Buffer.from(each.bytes, "base64")), last.width, last.height) : null, closed: lines.filter((line) => line.type !== "terminal.frame"), err: Buffer.concat(errors).toString("utf8").trim() });
        });
        const frames = () => lines.filter((line) => line.type === "terminal.frame");
        const open = (test) => until(async () => child.exitCode !== null || (await test()), Boolean, LATE_MS);
        void act({
          send: (message) => child.stdin.write(`${JSON.stringify(message)}\n`),
          end: () => child.stdin.end(),
          kill: () => child.kill("SIGTERM"),
          answered: () => open(() => lines.length > 0 || errors.length > 0),
          drawn: (count = 1) => open(() => frames().length >= count),
          count: () => frames().length,
          complained: (count) => open(() => Buffer.concat(errors).toString("utf8").trim().split("\n").length >= count),
          sees: (pattern) => open(async () => frames().length > 0 && pattern.test(await shown(frames().map((each) => Buffer.from(each.bytes, "base64")), frames().at(-1).width, frames().at(-1).height))),
        });
      });
    await cli("workspace create", ["workspace", "create", "--label", "attach", "--cwd", "{work}"], { save: { pane: "out.result.root_pane.pane_id", terminal: "out.result.root_pane.terminal_id", ws: "out.result.workspace.workspace_id" } });
    await cli("pane wait-output", ["pane", "wait-output", "{pane}", "--match", "$", "--timeout", "8000"], { pick: (got) => ({ code: got.code }) });
    await cli("pane run", ["pane", "run", "{pane}", "clear; i=0; while [ $i -lt 100 ]; do echo row$i; i=$((i+1)); done; printf '\\033[31mred\\033[0m\\n'"], { pick: (got) => ({ code: got.code }) });
    await cli("pane wait-output red", ["pane", "wait-output", "{pane}", "--regex", "^red", "--timeout", "8000"], { pick: (got) => ({ code: got.code }) });
    await sleep(500);
    await both("attach", "observe first screen", (one) => session(one, ["terminal", "session", "observe", "{pane}", "--cols", "60", "--rows", "10"], async ({ kill, drawn }) => {
      await drawn();
      await sleep(900);
      kill();
    }));
    await both("attach", "control: type, resize, release", (one) => session(one, ["terminal", "session", "control", "{terminal}", "--cols", "70", "--rows", "12"], async ({ send: say, drawn, count, sees }) => {
      await drawn();
      await sleep(600);
      say({ type: "terminal.input", text: "stty size; echo from-control\r" });
      await sees(/^from-control/m);
      await sleep(600);
      const before = count();
      say({ type: "terminal.resize", cols: 50, rows: 9 });
      await drawn(before + 1);
      await sleep(300);
      say({ type: "terminal.input", bytes: Buffer.from("stty size\r").toString("base64") });
      await sees(/^9 50/m);
      await sleep(600);
      say({ type: "terminal.release" });
    }));
    await both("attach", "control: scroll up", (one) => session(one, ["terminal", "session", "control", "{pane}", "--cols", "50", "--rows", "9"], async ({ send: say, drawn, count }) => {
      await drawn();
      await sleep(600);
      const before = count();
      say({ type: "terminal.scroll", direction: "up", lines: 20 });
      await drawn(before + 1);
      await sleep(500);
      say({ type: "terminal.release" });
    }));
    await both("attach", "control: wrong command", (one) => session(one, ["terminal", "session", "control", "{pane}"], async ({ send: say, drawn, complained }) => {
      await drawn();
      await sleep(400);
      say({ type: "terminal.scroll", direction: "up", lines: 0 });
      say({ type: "terminal.input", text: "a", bytes: "YQ==" });
      say({ type: "terminal.resize", cols: 0, rows: 3 });
      await complained(3);
      await sleep(300);
      say({ type: "terminal.release" });
    }), { pick: (got) => ({ code: got.code, closed: got.closed, err: got.err.replaceAll("handler:", "herdr:") }) });
    await both("attach", "observe a missing terminal", (one) => session(one, ["terminal", "session", "observe", "nope"], async () => undefined));
    await both("attach", "second control and takeover", async (one) => {
      let first;
      await new Promise((attached) => {
        first = session(one, ["terminal", "session", "control", "{pane}"], ({ drawn }) => drawn().then(attached));
      });
      const second = await session(one, ["terminal", "session", "control", "{pane}"], async ({ end, answered }) => {
        await answered();
        await sleep(500);
        end();
      });
      const third = await session(one, ["terminal", "session", "control", "{pane}", "--takeover"], async ({ end, answered }) => {
        await answered();
        await sleep(500);
        end();
      });
      return { first: (await first).closed, second: second.closed, third: third.closed };
    });
    await both("attach", "clicks and wheel on a program that takes the mouse", async (one) => {
      await run(one, ["pane", "run", "{pane}", "clear; stty -echo raw; printf '\\033[?1000h\\033[?1006hready'; dd bs=1 count=27 2>/dev/null | od -An -c | tr -d ' \\n'; stty sane; printf '\\033[?1000lEND\\n'"]);
      await run(one, ["pane", "wait-output", "{pane}", "--regex", "^ready", "--timeout", "8000"]);
      await sleep(500);
      const got = await session(one, ["terminal", "session", "control", "{pane}", "--cols", "80", "--rows", "24"], async ({ send: say, drawn, sees }) => {
        await drawn();
        await sleep(500);
        say({ type: "terminal.mouse", action: "down", button: "left", column: 3, row: 4 });
        say({ type: "terminal.mouse", action: "up", button: "left", column: 3, row: 4 });
        say({ type: "terminal.scroll", direction: "up", lines: 1, column: 2, row: 2 });
        await sees(/END/);
        await sleep(700);
        say({ type: "terminal.release" });
      });
      return got.screen;
    });
    await cli("pane run undo", ["pane", "send-text", "{pane}", "zzzzzzzzzzzzzzzzzzzzzzzzzzz"]);
    await cli("pane send-keys ctrl+u", ["pane", "send-keys", "{pane}", "ctrl+u"]);
    await both("attach", "terminal attach: type and leave with ctrl+b q", (one) => new Promise((resolve) => {
      const term = pty.spawn(one.command, fill(["terminal", "attach", "{terminal}"], one), { cols: 66, rows: 14, cwd: one.work, env: one.env });
      const chunks = [];
      term.onData((data) => chunks.push(data));
      let screen = null;
      term.onExit(({ exitCode }) => void Promise.resolve(screen).then((text) => resolve({ exitCode, screen: text })));
      void (async () => {
        await until(() => chunks.length, Boolean, LATE_MS);
        await sleep(700);
        term.write("clear\r");
        await sleep(400);
        term.write("stty size; echo typed-here\r");
        await until(async () => /^typed-here/m.test(await shown(chunks, 66, 14)), Boolean, LATE_MS);
        await sleep(700);
        screen = shown(chunks, 66, 14);
        await screen;
        term.write("\x02q");
        await sleep(2000);
        term.kill();
      })();
    }));
    await both("attach", "terminal attach missing", (one) => new Promise((resolve) => {
      const term = pty.spawn(one.command, ["terminal", "attach", "nope"], { cols: 80, rows: 24, cwd: one.work, env: one.env });
      let said = "";
      term.onData((data) => (said += data));
      term.onExit(({ exitCode }) => resolve({ exitCode, said: said.replace(/\x1b\[[0-9;?<>=]*[ $]?[a-zA-Z]/g, "").trim() }));
    }));
    await cli("pane size after leaving", ["pane", "layout", "--pane", "{pane}"]);
    await both("attach", "close the pane while watching", async (one) => {
      let watching;
      await new Promise((attached) => {
        watching = session(one, ["terminal", "session", "observe", "{pane}"], ({ drawn }) => drawn().then(attached));
      });
      await run(one, ["pane", "close", "{pane}"]);
      const got = await watching;
      return { code: got.code, closed: got.closed };
    });
  },

  async copy() {
    await cli("workspace create", ["workspace", "create", "--label", "copy", "--cwd", "{work}"], { save: { pane: "out.result.root_pane.pane_id", ws: "out.result.workspace.workspace_id" } });
    await cli("pane wait-output", ["pane", "wait-output", "{pane}", "--match", "$", "--timeout", "8000"], { pick: (got) => ({ code: got.code }) });
    for (const one of sides) writeFileSync(join(one.work, "text.txt"), "alpha beta-gamma  delta.eps\n\n  indented line here\nFoo foo FOO\n한글 낱말 섞기 end\nsee https://example.com/a?b=1 now\n\nlast words\n");
    await cli("pane run", ["pane", "run", "{pane}", "clear; cat text.txt; echo tail"], { pick: (got) => ({ code: got.code }) });
    await cli("pane wait-output tail", ["pane", "wait-output", "{pane}", "--regex", "^tail", "--timeout", "8000"], { pick: (got) => ({ code: got.code }) });
    const first = await until(
      () => Promise.all(sides.map((one) => send(one, `${JSON.stringify({ id: "t", method: "pane.read", params: { pane_id: one.saved.pane, source: "visible" } })}\n`))),
      ([one, other]) => one[0].result.read.text === other[0].result.read.text && /^tail\n.*\$ *$/m.test(one[0].result.read.text),
      5000,
    );
    const rows = first.map((got) => got[0].result.read.text.split("\n"));
    record("copy", "screen row", rows[0].join("\n") === rows[1].join("\n") ? [] : ["the screens differ"]);
    const at = rows[0].findIndex((row) => row.startsWith("alpha"));
    const points = [[at, 0], [at, 3], [at, 7], [at, 26], [at + 1, 0], [at + 2, 5], [at + 3, 10], [at + 4, 0], [at + 4, 6], [at + 7, 0]];
    for (const motion of defs.PaneCopyMotion.enum) await both("copy", `pane.copy_motion ${motion}`, async (one) => Promise.all(points.map(async ([row, col]) => {
      const got = (await send(one, `${JSON.stringify({ id: "t", method: "pane.copy_motion", params: { pane_id: one.saved.pane, cursor: { row, col }, motion } })}\n`))[0];
      one.saved.revision = got.result?.content_revision ?? got.result?.motion?.content_revision ?? one.saved.revision;
      return got;
    })));
    for (const [query, direction] of [["foo", "forward"], ["foo", "backward"], ["Foo", "forward"], ["words", "forward"], ["none", "forward"], ["", "forward"]]) await both("copy", `pane.copy_search ${query || "empty text"} ${direction}`, async (one) => (await send(one, `${JSON.stringify({ id: "t", method: "pane.copy_search", params: { pane_id: one.saved.pane, content_revision: one.saved.revision ?? 0, cursor: { row: at + 2, col: 0 }, direction, query } })}\n`))[0]);
    await both("copy", "pane.copy_search old revision", async (one) => (await send(one, `${JSON.stringify({ id: "t", method: "pane.copy_search", params: { pane_id: one.saved.pane, content_revision: 999999, cursor: { row: at, col: 0 }, direction: "forward", query: "a" } })}\n`))[0]);
    for (const [name, anchor, cursor] of [["one line", [at, 6], [at, 9]], ["several lines", [at, 6], [at + 3, 2]], ["backwards", [at + 3, 2], [at, 6]], ["Hangul", [at + 4, 0], [at + 4, 8]]]) await api(`pane.selection.read ${name}`, "pane.selection.read", { pane_id: "{pane}", anchor: { row: anchor[0], col: anchor[1] }, cursor: { row: cursor[0], col: cursor[1] } });
    for (const col of [0, 5, 12, 26, 29]) await api(`pane.link.resolve column ${col}`, "pane.link.resolve", { pane_id: "{pane}", viewport_row: at + 5, col });
    const QUIET_MS = 1500;
    const waiting = (one, subscriptions, act, ms = 8000) => new Promise((resolve) => {
      const socket = connect(one.socket);
      const got = [];
      let rest = "";
      let acted = Infinity;
      let heard = 0;
      const started = Date.now();
      socket.on("connect", () => {
        socket.write(`${JSON.stringify({ id: "s", method: "events.subscribe", params: { subscriptions: fill(subscriptions, one) } })}\n`);
        setTimeout(async () => {
          await act(one);
          acted = Date.now();
        }, 500);
      });
      socket.on("data", (chunk) => {
        rest += chunk.toString("utf8");
        for (let i = rest.indexOf("\n"); i >= 0; i = rest.indexOf("\n")) {
          got.push(JSON.parse(rest.slice(0, i)));
          heard = Date.now();
          rest = rest.slice(i + 1);
        }
      });
      const timer = setInterval(() => {
        const now = Date.now();
        const settled = got.length > 1 && now - acted > QUIET_MS && now - heard > QUIET_MS;
        if (!settled && now - started < ms) return;
        clearInterval(timer);
        socket.destroy();
        resolve(got);
      }, 100);
    });
    await both("subscription", "pane.output_matched", (one) => waiting(one, [{ type: "pane.output_matched", pane_id: "{pane}", source: "recent", lines: 5, match: { type: "regex", value: "(?i)^MARK-\\d+" } }], (each) => run(each, ["pane", "run", "{pane}", "clear; echo mark-7"])));
    await cli("put a program in front", ["pane", "run", "{pane}", "cat > /dev/null"], { pick: (got) => got.code });
    await inFront("cat");
    await sleep(800);
    await both("subscription", "pane.agent_status_changed", (one) => waiting(one, [{ type: "pane.agent_status_changed", pane_id: "{pane}" }], async (each) => {
      for (const [state, seq] of [["working", "1"], ["blocked", "2"], ["idle", "3"]]) {
        await run(each, ["pane", "report-agent", "{pane}", "--source", "c:x", "--agent", "mine", "--state", state, "--seq", seq]);
        await sleep(200);
      }
    }));
    await both("subscription", "pane.agent_status_changed one state only", (one) => waiting(one, [{ type: "pane.agent_status_changed", pane_id: "{pane}", agent_status: "working" }], async (each) => {
      await run(each, ["pane", "report-agent", "{pane}", "--source", "c:x", "--agent", "mine", "--state", "working", "--seq", "4"]);
      await sleep(200);
      await run(each, ["pane", "report-agent", "{pane}", "--source", "c:x", "--agent", "mine", "--state", "idle", "--seq", "5"]);
    }));
    for (const one of sides) await run(one, ["pane", "send-keys", "{pane}", "ctrl+c"]);
    await sleep(500);
    await cli("pane run long output", ["pane", "run", "{pane}", "clear; seq 1 100"], { pick: (got) => ({ code: got.code }) });
    await sleep(700);
    await both("subscription", "pane.scroll_changed", (one) => waiting(one, [{ type: "pane.scroll_changed", pane_id: "{pane}" }], (each) => send(each, `${JSON.stringify({ id: "t", method: "pane.scroll", params: { pane_id: each.saved.pane, offset_from_bottom: 7 } })}\n`)));
    await both("subscription", "wrong subscription", async (one) => (await waiting(one, [{ type: "no.such" }], async () => undefined, 900)).map((got) => ({ id: got.id, code: got.error?.code })));
    await both("subscription", "events.wait", async (one) => {
      const got = send(one, `${JSON.stringify({ id: "w", method: "events.wait", params: { match_event: { event: "pane_agent_status_changed", pane_id: one.saved.pane, agent_status: "blocked" }, timeout_ms: 4000 } })}\n`, 1, 6000);
      await sleep(400);
      await run(one, ["pane", "report-agent", "{pane}", "--source", "c:x", "--agent", "mine", "--state", "blocked", "--seq", "6"]);
      return (await got)[0];
    });
    await api("events.wait timeout", "events.wait", { match_event: { event: "pane_agent_status_changed", pane_id: "{pane}", agent_status: "working" }, timeout_ms: 300 });
    await cli("pane wait-output case-insensitive regular expression", ["pane", "wait-output", "{pane}", "--regex", "(?i)^1\\d0$", "--timeout", "2000"], { pick: (got) => ({ code: got.code, line: got.out?.result?.matched_line }) });
    await cli("pane wait-output wrong regular expression", ["pane", "wait-output", "{pane}", "--regex", "(", "--timeout", "500"], { pick: (got) => ({ code: got.code, error: got.err?.error?.code }) });
    await api("pane.edit_scrollback", "pane.edit_scrollback", { pane_id: "{pane}" });
    await sleep(800);
    await cli("pane list editor", ["pane", "list", "--workspace", "{ws}"], { pick: (got) => got.out.result.panes.length });
    await api("popup.close missing", "popup.close");
    await both("socket", "server.ssh_agent.register wrong path", async (one) => (await send(one, `${JSON.stringify({ id: "a", method: "server.ssh_agent.register", params: { socket_path: "/nope" } })}\n`))[0], { pick: (got) => ({ id: got.id, code: got.error?.code }) });
  },

  async errors() {
    await both("socket", "broken JSON", async (one) => (await send(one, "not json\n"))[0], { pick: (got) => ({ id: got.id, code: got.error.code, start: got.error.message.split(":")[0] }) });
    await both("socket", "unknown method", async (one) => (await send(one, '{"id":"x","method":"no.such","params":{}}\n'))[0], { pick: (got) => ({ id: got.id, code: got.error.code, start: got.error.message.split(",")[0] }) });
    await both("socket", "two requests on one connection", async (one) => (await send(one, '{"id":"1","method":"ping","params":{}}\n{"id":"2","method":"ping","params":{}}\n', 2, 1500)).length);
    for (const method of methods) {
      if (["server.stop", "server.live_handoff", "events.subscribe", "integration.install", "integration.uninstall"].includes(method)) continue;
      const params = defs[schema.schemas.request.oneOf.find((entry) => entry.properties.method.const === method).properties.params.$ref.split("/").at(-1)];
      const required = params.required ?? [];
      if (required.length > 0) await api(`${method} empty value`, method, {}, { pick: (got) => ({ code: got?.error?.code, message: got?.error?.message }) });
      const sample = {};
      for (const [name, rule] of Object.entries(params.properties ?? {})) {
        if (!/(_id|target)$/.test(name) || !JSON.stringify(rule).includes('"string"')) continue;
        sample[name] = name.includes("tab") ? "w99:t99" : name.includes("workspace") ? "w99" : name.includes("plugin") ? "no.plugin" : "w99:p99";
      }
      const rest = { source: ["agent.read", "pane.read", "pane.wait_for_output"].includes(method) ? "recent" : "custom:x", agent: "a", state: "idle", label: "x", text: "x", keys: ["a"], direction: ["pane.split"].includes(method) ? "right" : method === "pane.copy_search" ? "forward" : "left", right_click: "herdr", offset_from_bottom: 0, viewport_row: 0, col: 0, anchor: { row: 0, col: 0 }, cursor: { row: 0, col: 0 }, content_revision: 0, motion: "left", query: "x", insert_index: 0, tokens: { a: "1" }, ratio: 0.5, path: [], kind: "codex", name: "abc", entrypoint: "x", action_id: "x", match: { type: "substring", value: "x" }, destination: { type: "new_tab" } };
      for (const name of required) if (!(name in sample) && name in rest) sample[name] = rest[name];
      if (Object.keys(sample).length > 0) await api(`${method} missing target`, method, sample, { pick: (got) => ({ code: got?.error?.code, message: got?.error?.message, type: got?.result?.type }) });
    }
  },

  async worktrees() {
    await cli("workspace create repo", ["workspace", "create", "--label", "repo", "--cwd", "{work}/repo"], { save: { ws: "out.result.workspace.workspace_id" } });
    await cli("worktree list", ["worktree", "list", "--workspace", "{ws}", "--json"]);
    await cli("worktree list --cwd", ["worktree", "list", "--cwd", "{work}/repo"]);
    await cli("worktree list outside a repository", ["worktree", "list", "--cwd", "{home}"]);
    await cli("worktree create", ["worktree", "create", "--workspace", "{ws}", "--branch", "feat/a", "--label", "fa"], { save: { wt: "out.result.workspace.workspace_id" } });
    await cli("worktree create existing branch", ["worktree", "create", "--workspace", "{ws}", "--branch", "feat/a"]);
    await cli("worktree create --path --base", ["worktree", "create", "--cwd", "{work}/repo", "--branch", "b2", "--base", "topic", "--path", "{work}/wt-b2", "--no-focus"], { save: { wt2: "out.result.workspace.workspace_id" } });
    await cli("worktree open already open", ["worktree", "open", "--workspace", "{ws}", "--branch", "feat/a"]);
    await cli("workspace close with children", ["workspace", "close", "{ws}"]);
    await cli("worktree remove", ["worktree", "remove", "--workspace", "{wt2}"]);
    for (const one of sides) writeFileSync(join(one.home, ".herdr-dirty"), "");
    await cli("worktree remove the original", ["worktree", "remove", "--workspace", "{ws}"]);
    await cli("worktree list afterwards", ["worktree", "list", "--workspace", "{ws}"]);
    await cli("workspace get worktree", ["workspace", "get", "{wt}"]);
    await cli("workspace close --group", ["workspace", "close", "{ws}", "--group"]);
    await cli("workspace list afterwards", ["workspace", "list"]);
  },

  async machines() {
    const ssh = `#!${process.execPath}
import { spawn } from "node:child_process";
const args = process.argv.slice(2);
const taken = new Set(["-o", "-F", "-S", "-L", "-p", "-l", "-i", "-O", "-E", "-J", "-W"]);
let control = false;
let at = 0;
for (; at < args.length && args[at].startsWith("-"); at++) {
  if (args[at] === "-O") control = true;
  if (taken.has(args[at])) at++;
}
const host = args[at++];
if (control) process.exit(0);
if (host === "badhost") {
  console.error("ssh: Could not resolve hostname badhost");
  process.exit(255);
}
if (host === "locked") {
  console.error("t@locked: Permission denied (publickey).");
  process.exit(255);
}
if (args[at] === "--") at++;
const child = spawn("/bin/sh", ["-c", args.slice(at).join(" ")], { stdio: "inherit", cwd: process.env.HOME });
child.on("exit", (code) => process.exit(code ?? 1));
`;
    writeFileSync(join(herdr.dir, "bin", "ssh"), ssh, { mode: 0o755 });
    const stand = join(handler.dir, "far-shell.mjs");
    const swap = join(handler.dir, "use-far-shell.mjs");
    const started = join(handler.dir, "far-handler");
    writeFileSync(stand, ssh, { mode: 0o755 });
    writeFileSync(swap, `import child from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { ownHome } from "./own-home.mjs";
for (const name of ["spawn", "spawnSync"]) {
  const real = child[name];
  child[name] = (program, ...rest) => real(program === "ssh" ? ${JSON.stringify(stand)} : program, ...rest);
}
syncBuiltinESMExports();
`);
    writeFileSync(started, `#!/bin/sh\nHANDLER_AS=herdr exec '${process.execPath}' --import '${swap}' '${join(root, "packages", "cli", "dist", "main.js")}' "$@"\n`, { mode: 0o755 });
    handler.command = started;
    const ids = (text, one) => String(text).replace(/\b[0-9a-f]{32}\b/g, (id) => ((one.ids ??= []).includes(id) ? `{id${one.ids.indexOf(id)}}` : `{id${one.ids.push(id) - 1}}`));
    const machine = (title, args, options = {}) =>
      both("machines", title, async (one) => {
        const got = await run(one, args.map((arg) => arg.replace(/\{id(\d)\}/g, (_, n) => one.ids?.[n] ?? "none")), options);
        const text = (value) => ids(typeof value === "string" ? value : JSON.stringify(value), one);
        return { code: got.code, out: parsed(text(got.out)), err: options.said ? options.said(String(got.err)) : parsed(text(got.err).split("\n").filter((line) => args[1] !== "add" || /^(error|usage)/.test(line)).join("\n")) };
      });
    await cli("workspace create", ["workspace", "create", "--label", "first", "--cwd", "{work}"]);
    await machine("list empty", ["machine", "list"]);
    await machine("status empty", ["machine", "status"]);
    await machine("add", ["machine", "add", "t@work", "--label", "Work"]);
    await machine("add without a name", ["machine", "add", "ssh://t@box:2222"]);
    await machine("add the same name", ["machine", "add", "box"]);
    await machine("add a missing address", ["machine", "add", "badhost"], { said: (text) => text.includes("Could not resolve hostname badhost; machine was not saved") });
    await machine("add an address with a password", ["machine", "add", "ssh://t:pw@h"]);
    await machine("add without an address", ["machine", "add"]);
    await machine("list", ["machine", "list"]);
    await machine("list --json", ["machine", "list", "--json"]);
    await machine("status --json", ["machine", "status", "--json"]);
    await machine("rename", ["machine", "rename", "{id0}", "--label", "New name"]);
    await machine("disable", ["machine", "disable", "{id1}"]);
    await machine("a command to a machine that is off", ["--machine", "box", "pane", "list"]);
    await machine("status including those that are off", ["machine", "status"]);
    await machine("enable", ["machine", "enable", "{id1}"]);
    await machine("make with --machine", ["--machine", "New name", "workspace", "create", "--label", "far away", "--cwd", "/tmp"]);
    await machine("view with --machine", ["--machine={id0}", "workspace", "list"]);
    await machine("--machine passes errors on", ["--machine", "box", "pane", "get", "w9:p9"]);
    await machine("--machine with an unsupported command", ["--machine", "box", "config", "check"]);
    await machine("--machine with an unknown name", ["--machine", "who", "pane", "list"]);
    await machine("reconnect without a terminal", ["machine", "reconnect", "box"]);
    await machine("remove", ["machine", "remove", "{id0}"]);
    await machine("remove again", ["machine", "remove", "{id0}"]);
    await machine("remove a wrong ID", ["machine", "remove", "xyz"]);
    await machine("list what is left", ["machine", "list"]);
  },

  async config() {
    const full = spawnSync(herdrCopy, ["--default-config"], { env: herdr.env, encoding: "utf8" }).stdout;
    const enabled = full.split("\n").map((line) => line.replace(/^# (?=(\[|"?[a-z_0-9]+"? = ))/, "")).join("\n");
    const cases = {
      "herdr --default-config unchanged": full,
      "default settings with every key on": enabled,
      "missing key": "no_such = 1\n[ui]\nnope = true\n",
      "wrong value": "[ui]\nsidebar_width = \"wide\"\n",
      "wrong enum": "[ui.toast]\ndelivery = \"nowhere\"\n",
      "broken TOML": "[ui\nx",
      "herdr values": "[update]\nversion_check = false\nmanifest_check = false\n[ui.toast]\ndelivery = \"herdr\"\n[ui.toast.herdr]\nposition = \"top-left\"\n",
      "shortcut conflict": "[keys]\nzoom = \"prefix+a\"\nhelp = \"prefix+a\"\n",
      "shortcut that can't be used": "[keys]\nzoom = \"a\"\nhelp = \"nokey+x\"\n",
      "user command": "[[keys.command]]\nkey = \"prefix+y\"\ntype = \"popup\"\ncommand = \"ls\"\nwidth = \"80%\"\n[[keys.command]]\nkey = \"prefix+shift+y\"\ntype = \"nope\"\ncommand = \"ls\"\n",
    };
    for (const [name, text] of Object.entries(cases)) {
      for (const one of sides) writeFileSync(join(one.config, "config.toml"), text);
      const written = name.startsWith("wrong") || name.startsWith("broken") || name === "user command" || name.startsWith("default settings with");
      await cli(`config check: ${name}`, ["config", "check"], written ? { pick: (got) => ({ code: got.code, start: String(got.out).split("\n")[0] }) } : {});
      await cli(`server reload-config: ${name}`, ["server", "reload-config"], written ? { pick: (got) => ({ code: got.code, status: got.out?.result?.status, count: got.out?.result?.diagnostics.length, start: got.out?.result?.diagnostics[0]?.split(":")[0], end: got.out?.result?.diagnostics[0]?.split("; ").at(-1) }) } : {});
    }
    for (const one of sides) writeFileSync(join(one.config, "config.toml"), "onboarding = false\n[keys]\nzoom = \"prefix+a\"\n\n[[keys.command]]\nkey = \"prefix+y\"\ncommand = \"ls\"\n\n[ui]\nsidebar_width = 30\n");
    await cli("config reset-keys", ["config", "reset-keys"], { pick: (got) => ({ code: got.code }) });
    await both("settings", "file after reset-keys", async (one) => readFileSync(join(one.config, "config.toml"), "utf8"));
    await cli("channel show", ["channel", "show"]);
    await cli("server agent-manifests --json", ["server", "agent-manifests", "--json"], { pick: (got) => ({ code: got.code, agents: got.out.result.manifests.map((entry) => entry.agent), first: got.out.result.manifests[0] }) });
    await cli("server reload-agent-manifests", ["server", "reload-agent-manifests"]);
    await cli("notification show", ["notification", "show", "hello", "--body", "b", "--sound", "done"]);
    await cli("terminal title set", ["terminal", "title", "set", "x"]);
    await cli("terminal title clear", ["terminal", "title", "clear"]);
    for (const one of sides) writeFileSync(join(one.config, "config.toml"), CONFIG);
  },

  async integrations() {
    const targets = [...(defs.IntegrationTarget?.enum ?? []), "letta"];
    await cli("integration status", ["integration", "status"]);
    await api("integration.list", "integration.list");
    for (const target of targets) await cli(`integration install ${target} without a folder`, ["integration", "install", target]);
    const seeds = {
      ".codex/config.toml": 'model = "x"\n[features]\ncodex_hooks = true\nother = 1\n\n[tui]\nhooks = 3\n',
      ".codex/hooks.json": '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"echo keep"}]}]}}',
      ".claude/settings.json": '{\n  "model": "x",\n  "hooks": {\n    "Stop": [{"hooks": [{"type": "command", "command": "echo keep"}]}]\n  }\n}\n',
      ".copilot/settings.json": '{"hooks":{"SessionStart":[{"type":"command","bash":"echo keep"}]}}',
      ".factory/hooks.json": '{"hooks":{}}',
      ".kimi-code/config.toml": 'model = "x"\n',
      ".hermes/config.yaml": "model: x # note\nplugins:\n  enabled:\n    - other\n  disabled: []\ntools: 1\n",
      ".config/opencode/tui.jsonc": '{\n  // keep this\n  "theme": "x",\n  "plugin": ["./a.js"]\n}\n',
      ".cursor/hooks.json": '{"version":1,"hooks":{"stop":[{"command":"echo keep"}]}}',
      ".gemini/config/hooks.json": '{"mine":{"PreInvocation":[]}}',
      ".pi/agent/x": "",
      ".omp/agent/x": "",
      ".config/kilo/x": "",
      ".qoder/x": "",
      ".qwen/x": "",
      ".letta/x": "",
      ".grok/x": "",
    };
    const ownClaudeHook = (one) => join(one.home, ".claude", "hooks", one === herdr ? "herdr-agent-state.sh" : "handler-agent-state.sh");
    const files = (one) => {
      const listed = execFileSync("find", [one.home, one.env.XDG_CONFIG_HOME, "-type", "f", "-not", "-path", `${one.config}/*`, "-not", "-name", ".profile"], { encoding: "utf8" });
      const read = (path) => {
        const text = readFileSync(path, "utf8");
        try {
          return JSON.parse(text);
        } catch {
          return text;
        }
      };
      return Object.fromEntries([...new Set(listed.trim().split("\n").filter(Boolean))].sort().map((path) => [path, path === ownClaudeHook(one) ? "hook" : read(path)]));
    };
    for (const one of sides) {
      for (const [path, text] of Object.entries(seeds)) {
        mkdirSync(join(one.home, path, ".."), { recursive: true });
        writeFileSync(join(one.home, path), text);
      }
      mkdirSync(join(one.env.XDG_CONFIG_HOME, "devin"), { recursive: true });
    }
    for (const target of targets) {
      await cli(`integration install ${target}`, ["integration", "install", target]);
      await both("integrations", `files after installing ${target}`, async (one) => files(one));
      await cli(`integration install ${target} again`, ["integration", "install", target]);
    }
    await cli("integration status after installing all", ["integration", "status"]);
    const inputs = [
      { hook_event_name: "SessionStart", source: "startup", session_id: "s-1", transcript_path: "/t/a.jsonl" },
      { hook_event_name: "SessionStart", source: "resume", session_id: "s-1" },
      { hook_event_name: "SessionStart", source: "startup", session_id: "s-1", agent_id: "sub" },
      { hook_event_name: "SessionStart", source: "startup" },
      { hook_event_name: "Stop", session_id: "s-1" },
      { hook_event_name: "SessionStart", session_id: "s-1", cursor_version: "1" },
    ];
    await both("hooks", "report sent by the Claude hook", async (one) => {
      const said = [];
      const at = join("/tmp", `compat-hook-${process.pid}-${one.name}.sock`);
      rmSync(at, { force: true });
      const server = createServer((socket) => socket.on("data", (chunk) => {
        const got = JSON.parse(chunk.toString("utf8"));
        said.at(-1).push([got.method, { ...got.params, seq: typeof got.params.seq }]);
        socket.end("{}\n");
      }));
      await new Promise((resolve) => server.listen(at, resolve));
      const prefix = one === herdr ? "HERDR" : "HANDLER";
      for (const input of inputs) {
        said.push([]);
        await run(one, [ownClaudeHook(one), "session"], { command: "/bin/bash", env: { [`${prefix}_ENV`]: "1", [`${prefix}_SOCKET_PATH`]: at, [`${prefix}_PANE_ID`]: "w1:p1" }, input: JSON.stringify(input) });
      }
      server.close();
      return said;
    });
    await both("hooks", "the Claude hook doesn't report in another program's pane", async (one) => {
      const prefix = one === herdr ? "HANDLER" : "HERDR";
      const got = await run(one, ["-x", ownClaudeHook(one), "session"], { command: "/bin/bash", env: { [`${prefix}_ENV`]: "1", [`${prefix}_SOCKET_PATH`]: "/tmp/none.sock", [`${prefix}_PANE_ID`]: "w1:p1" }, input: JSON.stringify(inputs[0]) });
      return [got.code, /python3 -/.test(String(got.err))];
    });
    for (const target of targets) await cli(`integration uninstall ${target}`, ["integration", "uninstall", target]);
    await both("integrations", "files after uninstalling all", async (one) => files(one));
    for (const target of targets) await cli(`integration uninstall ${target} again`, ["integration", "uninstall", target]);
  },

  async sessions() {
    await cli("state in --session", ["--session", "o", "status", "server", "--json"]);
    await both("sessions", "start a named session", async (one) => {
      const log = openSync(join(one.dir, "other.log"), "a");
      const child = spawn(one.command, ["--session", "o", "server"], { cwd: one.work, env: one.env, stdio: ["ignore", log, log], detached: true });
      closeSync(log);
      one.other = child;
      return await until(async () => (await run(one, ["--session", "o", "status", "server", "--json"])).out.running, Boolean);
    });
    await cli("session list --json", ["session", "list", "--json"]);
    await cli("session list", ["session", "list"], { pick: (got) => ({ code: got.code, names: String(got.out).split("\n").map((line) => line.trim().split(/\s+/).slice(0, 2)) }) });
    await cli("make things in a named session", ["--session", "o", "workspace", "create", "--label", "in-other", "--cwd", "{work}"]);
    await cli("view with HERDR_SESSION", ["workspace", "list"], { env: { HERDR_SESSION: "o" } });
    await cli("session delete a running one", ["session", "delete", "o"]);
    await cli("session stop --json", ["session", "stop", "o", "--json"]);
    await cli("session stop a stopped one", ["session", "stop", "o"]);
    await cli("session delete --json", ["session", "delete", "o", "--json"]);
    await cli("session delete a missing one", ["session", "delete", "o"]);
    await cli("session stop default wrong name", ["session", "stop", "a/b"]);
  },

  async resume() {
    const agents = { claude: "claude", codex: "codex", copilot: "copilot", devin: "devin", droid: "droid", kimi: "kimi", omp: "omp", mastracode: "mastracode", pi: "pi", hermes: "hermes", opencode: "opencode", qodercli: "qodercli", qwen: "qwen", kilo: "kilo", cursor: "cursor-agent", antigravity_cli: "agy", grok: "grok", letta: "letta" };
    const source = join(base, "agent.c");
    writeFileSync(source, '#include <stdio.h>\n#include <string.h>\n#include <unistd.h>\nint main(int n,char**v){char c;char*name=strrchr(v[0],47);printf("RAN %s",name?name+1:v[0]);for(int i=1;i<n;i++)printf(" [%s]",v[i]);printf("\\n");fflush(stdout);while(read(0,&c,1)>0)if(c==4||c==3)break;return 0;}\n');
    if (spawnSync("cc", ["-o", join(base, "agent"), source]).status !== 0) {
      console.log("No C compiler, so the comparison of continued conversations is skipped");
      return;
    }
    for (const one of sides) for (const name of Object.values(agents)) copyFileSync(join(base, "agent"), join(one.dir, "bin", name));
    await cli("workspace create", ["workspace", "create", "--label", "agents", "--cwd", "{work}"], { save: { ws: "out.result.workspace.workspace_id" } });
    for (const one of sides) {
      one.panes = [];
      for (const name of [...Object.keys(agents), "again"]) one.panes.push([name, (await run(one, ["tab", "create", "--workspace", "{ws}", "--label", name])).out.result.root_pane.pane_id]);
    }
    await sleep(1500);
    const kindOf = (name) => (name === "again" ? "codex" : name);
    const reported = [{}, {}];
    const resumed = [{}, {}];
    await Promise.all(sides.map(async (one, side) => {
      await Promise.all(one.panes.map(([name, pane]) => run(one, ["pane", "run", pane, agents[kindOf(name)]])));
      await sleep(3000);
      await Promise.all(one.panes.map(async ([name, pane]) => {
        const kind = kindOf(name);
        const label = kind === "antigravity_cli" ? "agy" : kind;
        const got = await run(one, ["pane", "report-agent-session", pane, "--source", `herdr:${kind}`, "--agent", label, "--seq", "5", "--agent-session-id", kind === "letta" ? "default:agent-7" : `id-${kind}`, "--session-start-source", "startup"]);
        const info = (await run(one, ["pane", "get", pane])).out.result.pane;
        reported[side][name] = [got.code, info.agent, info.agent_session];
      }));
    }));
    for (const one of sides) await stop(one);
    for (const one of sides) await start(one);
    await Promise.all(sides.map(async (one, side) => {
      const seen = async () => Object.fromEntries(await Promise.all(one.panes.map(async ([name, pane]) => [name, String((await run(one, ["pane", "read", pane, "--source", "recent-unwrapped"])).out).split("\n").filter((line) => line.startsWith("RAN")).at(-1) ?? null])));
      const open = one === herdr ? [] : ["claude"];
      resumed[side] = await until(seen, (got) => Object.entries(got).every(([name, line]) => name === "again" || open.includes(name) || line?.includes("[")), 20_000);
    }));
    const talk = handler.panes.find(([name]) => name === "claude")[1];
    const again = (await run(handler, ["pane", "get", talk])).out.result.pane;
    judge("continuing", "Handler's claude pane has the same conversation after a restart", true, again.agent_session?.value === reported[1].claude[2].value);
    for (const [name] of herdr.panes) {
      const title = name === "again" ? "second pane with the same codex conversation" : name;
      judge("continuing", `${title} conversation ID report`, reported[0][name], reported[1][name]);
      judge("continuing", `${title} command after a restart`, resumed[0][name], resumed[1][name]);
    }
  },

  async lifecycle() {
    const agents = { pi: "pi", omp: "omp", mastracode: "mastracode", opencode: "opencode", kilo: "kilo", kimi: "kimi", codex: "codex", qwen: "qwen", hermes: "hermes", grok: "grok" };
    const source = join(base, "agent.c");
    writeFileSync(source, '#include <unistd.h>\nint main(void){char c;while(read(0,&c,1)>0)if(c==4||c==3)break;return 0;}\n');
    if (spawnSync("cc", ["-o", join(base, "agent"), source]).status !== 0) {
      console.log("No C compiler, so the comparison of status reports is skipped");
      return;
    }
    let seed = Number(process.env.COMPAT_SEED ?? 7);
    const random = (count) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * count);
    };
    const pick = (list) => list[random(list.length)];
    const PANES = 40;
    const STEPS = 14;
    const plans = Array.from({ length: PANES }, (_, index) => {
      const kind = Object.keys(agents)[index % Object.keys(agents).length];
      let seq = 10;
      const steps = Array.from({ length: STEPS }, (_, at) => {
        const what = at === 0 ? pick(["run", "session"]) : pick(["run", "exit", "session", "session", "state", "state", "state", "release", "clear"]);
        seq += pick([1, 1, 1, 0, -2]);
        const asked = pick([true, true, true, true, false]) ? { seq } : {};
        const id = pick(["s1", "s1", "s2", "s3"]);
        const from = { source: `herdr:${kind}`, agent: kind };
        if (what === "run" || what === "exit") return { what };
        if (what === "session") return { what, method: "pane.report_agent_session", params: { ...from, ...asked, agent_session_id: id, ...(pick([true, true, false]) ? { session_start_source: pick(["startup", "resume", "new", "select", "clear"]) } : {}) } };
        if (what === "state") return { what, method: "pane.report_agent", params: { ...from, ...asked, state: pick(["working", "idle", "blocked"]), ...(pick([true, true, false]) ? { agent_session_id: id } : {}) } };
        if (what === "release") return { what, method: "pane.release_agent", params: { ...from, ...asked } };
        return { what, method: "pane.clear_agent_authority", params: { ...(pick([true, false]) ? { source: from.source } : {}), ...asked } };
      });
      return { kind, steps };
    });
    for (const one of sides) for (const name of Object.values(agents)) copyFileSync(join(base, "agent"), join(one.dir, "bin", name));
    await cli("workspace create", ["workspace", "create", "--label", "lifecycle", "--cwd", "{work}"], { save: { ws: "out.result.workspace.workspace_id" } });
    const call = async (one, method, params) => {
      const got = (await send(one, `${JSON.stringify({ id: "x", method, params })}\n`, 1, 8000))[0];
      return typeof got === "string" ? JSON.parse(got) : got;
    };
    const runs = await Promise.all(sides.map(async (one) => {
      const panes = [];
      for (let index = 0; index < PANES; index++) panes.push((await call(one, "tab.create", { workspace_id: one.saved.ws, focus: false })).result.root_pane.pane_id);
      return { one, panes, running: panes.map(() => false), states: panes.map(() => []) };
    }));
    await sleep(1500);
    const act = ({ one, panes, running }, step) => Promise.all(plans.map(async ({ kind, steps }, index) => {
      const { what, method, params } = steps[step];
      if (method) return call(one, method, { pane_id: panes[index], ...params });
      if (running[index] === (what === "run")) return;
      running[index] = what === "run";
      await call(one, "pane.send_input", { pane_id: panes[index], ...(what === "run" ? { text: agents[kind], keys: ["enter"] } : { keys: ["ctrl+c"] }) });
    }));
    const look = ({ one, panes }) => Promise.all(panes.map(async (pane) => {
      const info = (await call(one, "pane.get", { pane_id: pane })).result.pane;
      return [info.agent ?? null, info.agent_status, info.agent_session?.value ?? null].join(" ");
    }));
    let late = 0;
    for (let step = 0; step < STEPS; step++) {
      await Promise.all(runs.map((side) => act(side, step)));
      await sleep(2500);
      const until = Date.now() + LATE_MS;
      let shown = await Promise.all(runs.map(look));
      const same = () => shown[0].every((state, index) => state === shown[1][index]);
      if (!same()) late += 1;
      while (!same() && Date.now() < until) {
        await sleep(300);
        shown = await Promise.all(runs.map(look));
      }
      runs.forEach(({ states }, side) => states.forEach((list, index) => list.push(shown[side][index])));
    }
    if (late > 0) console.log(`Steps that still differed after 2.5 seconds and waited longer: ${late}/${STEPS}`);
    const seen = runs.map(({ states }) => states);
    plans.forEach(({ kind, steps }, index) => {
      const at = seen[0][index].findIndex((state, step) => state !== seen[1][index][step]);
      const upTo = at < 0 ? [] : steps.slice(0, at + 1).map((step, turn) => `${step.what} ${JSON.stringify({ ...step.params, source: undefined, agent: undefined })} => ${seen[0][index][turn]} | ${seen[1][index][turn]}`);
      judge("status reports", `${kind} order ${index + 1}`, at < 0 ? "same" : `step ${at + 1}`, "same");
      for (const line of upTo) console.log(`          ${line}`);
    });
  },

  async restart() {
    await cli("workspace create", ["workspace", "create", "--label", "stay", "--cwd", "{work}/repo"], { save: { ws: "out.result.workspace.workspace_id", pane: "out.result.root_pane.pane_id" } });
    await cli("pane split", ["pane", "split", "{pane}", "--direction", "down", "--ratio", "0.3"], { save: { down: "out.result.pane.pane_id" } });
    await cli("pane rename", ["pane", "rename", "{down}", "kept name"]);
    await cli("tab create", ["tab", "create", "--workspace", "{ws}", "--label", "kept tab"]);
    await sleep(1200);
    for (const one of sides) await stop(one);
    await cli("status after stopping", ["status", "server", "--json"]);
    for (const one of sides) await start(one);
    await sleep(500);
    await cli("api snapshot after a restart", ["api", "snapshot"]);
  },
};

let failure = null;
try {
  if (section !== "before") await Promise.all(sides.map(start));
  await parts[section]();
} catch (error) {
  failure = error;
} finally {
  for (const one of sides) {
    one.listener?.destroy();
    await stop(one);
    if (one.other?.exitCode === null) one.other.kill("SIGTERM");
  }
  await test.stop();
}
if (report) writeFileSync(report, JSON.stringify({ results, added: [...added].sort() }, null, 1));
if (failure) {
  console.error(failure);
  process.exit(1);
}
const wrong = results.filter((entry) => !entry.ok && !entry.reason);
const known = results.filter((entry) => entry.reason);
console.log(`\n${results.length} comparisons: ${results.length - wrong.length - known.length} the same, ${known.length} different for a known reason, ${wrong.length} different`);
process.exit(wrong.length > 0 ? 1 : 0);
