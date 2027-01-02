import { execFile, spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { root, testEnv } from "../scripts/test-env.mjs";
import { FakeTerminal } from "../scripts/tui-screen.mjs";
import { firstSteps, guideOf, blocksOf, pluginsOf, writePlugin } from "./guide.mjs";
import { checks, demoProject, here, pluginsFolder, TODOS, until } from "./kit.mjs";

const run = promisify(execFile);
const LANGUAGES = ["en", "ko"];
const { check, results } = checks();
const env = await testEnv("examples", { language: "en" });
const { requestOnce: call } = env;
process.env.HANDLER_BUNDLED_PLUGINS_DIR = "";
process.env.PATH = [dirname(env.bin), process.env.PATH].join(delimiter);
writeFileSync(join(env.home, ".zshrc"), `PS1='$ '\nexport PATH='${dirname(env.bin)}':"$PATH"\n`);
writeFileSync(join(env.home, ".bashrc"), `PS1='$ '\nexport PATH='${dirname(env.bin)}':"$PATH"\n`);
const project = join(env.home, "orbit");
const git = demoProject(project);
const cli = (...args) => run(env.bin, args, { cwd: env.home }).then(({ stdout, stderr }) => ({ code: 0, text: stdout + stderr }), ({ code, stdout, stderr }) => ({ code, text: stdout + stderr }));
const examples = readdirSync(pluginsFolder).sort();
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

const LOOSE = ["plugin-api.ts", "plugin-daemon.ts", "protocol.ts", "talk.ts"];

async function checkTypes(folders) {
  const typed = env.work("typed");
  const shared = join(typed, "shared");
  cpSync(join(root, "packages", "shared", "src"), shared, { recursive: true, filter: (path) => !path.endsWith(".test.ts") });
  for (const file of LOOSE) writeFileSync(join(shared, file), readFileSync(join(shared, file), "utf8").replace(/\bunknown\b/g, "any").replace(/tone: "plain".*;/, "tone: string;"));
  writeFileSync(join(typed, "parts.d.ts"), 'declare module "handler-plugin://local/app.js" {\n  export const safeMarkdown: (text: string) => DocumentFragment;\n}\n');
  for (const [name, folder] of folders) {
    cpSync(folder, join(typed, name), { recursive: true });
    for (const [file, source, type] of [["app.js", "plugin-api.js", "PluginApi"], ["daemon.js", "plugin-daemon.js", "DaemonApi"]]) {
      const path = join(typed, name, file);
      if (!existsSync(path)) continue;
      writeFileSync(path, readFileSync(path, "utf8").replace(/^export (async )?function activate(?=\(api)/m, `/** @param {import("${relative(dirname(path), join(shared, source))}").${type}} api */\nexport $1function activate`));
    }
  }
  writeFileSync(join(typed, "package.json"), '{ "type": "module" }\n');
  writeFileSync(join(typed, "tsconfig.json"), JSON.stringify({ compilerOptions: { allowJs: true, checkJs: true, noEmit: true, strict: false, skipLibCheck: true, target: "ES2024", module: "NodeNext", lib: ["ESNext", "DOM", "DOM.Iterable"], typeRoots: [join(root, "node_modules/@types")], types: ["node"] }, include: ["parts.d.ts", "**/app.js", "**/daemon.js"] }));
  const answer = await run(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "-p", typed]).then(() => "", ({ stdout }) => stdout.split("\n").filter((line) => line.includes("error") && !/(^|\/)shared\//.test(line.split("(")[0])).join("\n"));
  check("window and daemon code matches the plugin types", answer === "", answer);
}

function checkTexts(name) {
  const folder = join(pluginsFolder, name);
  const [en, ko] = LANGUAGES.map((language) => readJson(join(folder, "locales", `${language}.json`)));
  const own = (texts) => Object.keys(texts).filter((key) => !key.startsWith("manifest.")).sort().join();
  const code = readdirSync(folder).filter((file) => file.endsWith(".js")).map((file) => readFileSync(join(folder, file), "utf8")).join("\n");
  const used = [...code.matchAll(/api\.t\("([^"]+)"/g)].map(([, key]) => key);
  check(`${name}: texts exist in both languages`, own(en) === own(ko) && used.every((key) => key in en), { en: own(en), ko: own(ko), missing: used.filter((key) => !(key in en)) });
}

function checkLinks(path) {
  const text = readFileSync(path, "utf8");
  const slugs = (file) => {
    const seen = new Map();
    return new Set([...readFileSync(file, "utf8").replace(/^```[\s\S]*?^```$/gm, "").matchAll(/^#+ (.+)$/gm)].map(([, title]) => {
      const slug = title.toLowerCase().replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replaceAll(" ", "-");
      seen.set(slug, (seen.get(slug) ?? -1) + 1);
      return seen.get(slug) ? `${slug}-${seen.get(slug)}` : slug;
    }));
  };
  const broken = [...text.replace(/^```[\s\S]*?^```$/gm, "").matchAll(/(?:\]\(|(?:src|href)=")([^)"\s]+)/g)].map(([, link]) => link).filter((link) => {
    if (/^(https?|mailto):/.test(link)) return false;
    const [file, anchor] = link.split("#");
    const target = file ? resolve(dirname(path), file) : path;
    return !existsSync(target) || (anchor && !slugs(target).has(decodeURIComponent(anchor)));
  });
  check(`${relative(root, path)}: no broken links or pictures`, broken.length === 0, broken);
}

function checkGuides() {
  const shape = (language) => blocksOf(language).map(({ kind, file, plugin, run: step, code }) => [kind, file?.replace(/^app-locales.*/, "app-locales"), plugin, step, ["text", "console"].includes(kind) || file?.includes("locales/") ? "" : code.replace(/"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`|'[^'\n]*'/g, '""').replace(/^  Press.*$/gm, "").replace(/^\[texts\.\w+\]$/gm, "").replace(/<[^<>\n]+>/g, "<>")].join("|"));
  const [en, ko] = LANGUAGES.map(shape);
  const at = en.findIndex((block, index) => block !== ko[index]);
  check("both guides have the same code", at < 0 && en.length === ko.length, { at, en: en[at], ko: ko[at] });
}

async function useExamples() {
  for (const name of examples) await call("plugin.link", { path: join(pluginsFolder, name) });
  const ask = async (plugin, method, params) => (await call(`ext.example.${plugin}.${method}`, params)).result;

  const found = await ask("todo-comments", "find", { folder: join(project, "src") });
  check("todo-comments finds every comment", found.total === TODOS.length && found.rows.some(({ file, word, line }) => file === "src/draw.js" && word === "FIXME" && line === 3), found);
  check("todo-comments filters by text", (await ask("todo-comments", "find", { folder: project, query: "jupiter" })).total === 1);
  writeFileSync(join(project, "src", "plain.js"), 'export const label = "TODO later";\n');
  check("todo-comments leaves out words that aren't in a comment", (await ask("todo-comments", "find", { folder: project })).rows.every(({ file }) => file !== "src/plain.js"));
  writeFileSync(join(project, "src", "plain.js"), "// TODO one more\n".repeat(600));
  const many = await ask("todo-comments", "find", { folder: project });
  check("todo-comments counts more than it lists", many.rows.length === 500 && many.total === 600 + TODOS.length && many.counts.TODO === 600 + TODOS.filter(({ word }) => word === "TODO").length, { total: many.total, counts: many.counts });
  await run("rm", [join(project, "src", "plain.js")]);
  await call("plugin.settings.set", { plugin_id: "example.todo-comments", key: "words", value: " " });
  check("todo-comments finds nothing without words", (await ask("todo-comments", "find", { folder: project })).total === 0);
  check("todo-comments says when it isn't a repository", (await ask("todo-comments", "find", { folder: "/" })).repository === false);

  const { base, branches } = await ask("branch-sweeper", "list", { folder: project });
  check("branch-sweeper tells merged branches apart", base === "main" && branches.length === 4 && branches.filter(({ merged }) => merged).length === 3, branches);
  check("branch-sweeper says when it isn't a repository", (await ask("branch-sweeper", "list", { folder: "/" })).repository === false);
  const names = branches.filter(({ merged }) => merged).map(({ name }) => name);
  const deleted = await ask("branch-sweeper", "delete", { folder: project, names: [...names, "main", "--all"] });
  check("branch-sweeper deletes only branches it listed", deleted.length === 3 && git("branch", "--format=%(refname:short)").trim() === "main\ntry-webgl", deleted);
  await ask("branch-sweeper", "restore", { folder: project, branches: deleted });
  check("branch-sweeper brings them back", git("branch", "--format=%(refname:short)").trim().split("\n").length === 5);

  const lock = join(project, ".git", "refs", "heads", "fix-leap-years.lock");
  writeFileSync(lock, "");
  const refused = await ask("branch-sweeper", "delete", { folder: project, names }).then(() => "", ({ message }) => message);
  check("branch-sweeper says what it couldn't delete and deletes the rest", refused.includes("fix-leap-years") && git("branch", "--format=%(refname:short)").trim() === "fix-leap-years\nmain\ntry-webgl", refused);
  await run("rm", [lock]);
  await ask("branch-sweeper", "restore", { folder: project, branches: branches.filter(({ name }) => ["moon-phases", "bigger-labels"].includes(name)) });

  const tests = async () => (await call("testonsave.list")).result[0];
  const state = (wanted) => until(async () => (await tests())?.state === wanted, 15_000);
  await call("testonsave.start", { folder: project, command: "npm test" });
  check("test-on-save has no result during the first run", (await tests()).state === "running" && (await tests()).settled === null, await tests());
  check("test-on-save runs right away", await state("passed"), await tests());
  const file = join(project, "src", "planets.js");
  const source = readFileSync(file, "utf8");
  writeFileSync(file, source.replace("* 360", "* 180"));
  check("test-on-save runs again after a change", (await state("failed")) && (await tests()).output.includes("expected 180 degrees, got 90"), await tests());
  writeFileSync(file, source);
  await state("passed");
  const notices = async () => (await call("notification.log")).records.filter(({ title }) => title.startsWith("orbit: "));
  check("test-on-save sends one notice for each change", await until(async () => (await notices()).length === 2), await notices());
  const at = (await tests()).at;
  mkdirSync(join(project, "node_modules"), { recursive: true });
  writeFileSync(join(project, "node_modules", "x.js"), "1\n");
  await new Promise((done) => setTimeout(done, 1200));
  check("test-on-save ignores what git ignores", (await tests()).at === at);
  await call("testonsave.stop", { folder: project });
  check("test-on-save stops", (await tests()) === undefined);

  writeFileSync(join(project, "talk.md"), "# One\n\n---\n\n# Two\n");
  const slides = await cli("slides", join(project, "talk.md"));
  const { snapshot } = await call("session.snapshot");
  check("handler slides opens a tab", slides.code === 0 && snapshot.panes.some(({ plugin }) => plugin?.entrypoint_id === "deck" && plugin.params.path.endsWith("talk.md")), slides);
  check("handler slides explains a wrong path", (await cli("slides", "nothing.md")).code === 1);

  const game = (await call("plugin.pane.open", { plugin_id: "example.snake", entrypoint: "game", placement: "tab" })).plugin_pane.pane.pane_id;
  const screen = async () => (await call("pane.read", { pane_id: game, source: "visible" })).read.text;
  check("snake draws its board", await until(async () => /Score 0[\s\S]*┌─+┐/.test(await screen())), await screen());
  check("snake ends at the wall", await until(async () => (await screen()).includes("Game over"), 8000), await screen());
  await call("pane.close", { pane_id: game });

  const terminal = new FakeTerminal(env.bin, [], { cols: 90, rows: 30, cwd: env.home, env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", SSH_CONNECTION: "1" } });
  try {
    await call("tab.create", { cwd: project, focus: true });
    await terminal.wait(/orbit[^\n]*[$%]/);
    await terminal.type("handler plugin action invoke example.snake.play\r");
    check("snake opens in the terminal interface", /┌─+┐/.test(await terminal.wait(/Score 0/)));
    await terminal.key("q");
    check("and Q closes it there", !/Score/.test(await terminal.wait((text) => !text.includes("Score"))));
  } finally {
    await terminal.kill();
  }

  const palette = await import(join(pluginsFolder, "color-lab", "color.js"));
  check("color-lab measures contrast", Math.round(palette.contrast("#000000", "#ffffff")) === 21 && palette.toHex(palette.toOklch("#3b82f6")) === "#3b82f6" && palette.paletteOf("#3b82f6").length === 10);
  for (const name of examples) await call("plugin.unlink", { plugin_id: `example.${name}` });
}

async function useGuide(language) {
  const steps = firstSteps(language);
  const home = { ...process.env, HANDLER_UI_LANGUAGE: language };
  let said = "";
  for (const step of steps) said += await run("sh", ["-ec", step], { env: home }).then(({ stdout }) => stdout, ({ stdout, stderr }) => `FAILED ${stdout}${stderr}`);
  const listed = (await call("plugin.list")).plugins.find(({ plugin_id: id }) => id === "my.dice");
  check(`${language}: the first plugin works as typed`, !said.includes("FAILED") && said.includes("no problems") && listed?.enabled && listed.warnings.length === 0, said);
  check(`${language}: and passes the check at the end`, (await cli("plugin", "check", join(env.home, "dice"))).text.includes("no problems"));
  await call("plugin.unlink", { plugin_id: "my.dice" });
  await run("rm", ["-r", join(env.home, "dice")]);

  const tested = join(env.configDir, `guide-${language}-test`);
  mkdirSync(tested, { recursive: true });
  cpSync(join(pluginsFolder, "color-lab", "color.js"), join(tested, "color.js"));
  writeFileSync(join(tested, "color.test.js"), blocksOf(language).find(({ run: step }) => step === "test").code);
  const ran = await run(process.execPath, ["--test", "--test-reporter=tap"], { cwd: tested }).then(({ stdout }) => stdout, ({ stdout }) => stdout);
  check(`${language}: the test in the guide passes`, ran.includes("# pass 1") && ran.includes("# fail 0"), ran);

  const folders = [];
  for (const [name, files] of pluginsOf(language)) {
    const folder = writePlugin(join(env.configDir, `guide-${language}`, name), name, files);
    if (name === "manifest") for (const file of ["app.js", "daemon.js", "command.js", "style.css"]) writeFileSync(join(folder, file), file.endsWith("css") ? "" : "export function activate() {}\nexport const run = () => 0;\n");
    if (name === "agent") {
      const program = join(folder, "gardener");
      writeFileSync(program, `#!/bin/sh\nexec '${process.execPath}' '${join(root, "packages/daemon/dist/agent/providers/fake/acp.js")}'\n`);
      chmodSync(program, 0o755);
    }
    const { code, text } = await cli("plugin", "check", folder);
    check(`${language}: ${name} passes the check`, code === 0 && text.includes("no problems"), text);
    folders.push([`${language}-${name}`, folder]);
  }
  const link = (name) => call("plugin.link", { path: join(env.configDir, `guide-${language}`, name) });
  await link("method");
  const size = (await call("ext.my.dice.size", { folder: join(project, "src") })).result;
  check(`${language}: the method answers`, size.files === 3 && size.bytes > 0, size);
  await link("events");
  const log = join(env.configDir, "state", "plugins", "my.dice", "tabs.jsonl");
  await call("tab.create", {});
  check(`${language}: the event command runs`, await until(() => readFileSync(log, "utf8").includes('"tab_created"')), log);
  await link("command");
  check(`${language}: the command answers`, (await cli("greet", "Ada")).text.includes("Ada"));
  check(`${language}: and explains itself`, (await cli("greet")).code === 2);
  await link("daemon");
  const before = (await until(() => call("guide.leaves"))).leaves;
  await call("tab.create", {});
  check(`${language}: daemon code counts tabs`, await until(async () => (await call("guide.leaves")).leaves === before + 1));
  await link("keeper");
  const height = (await until(() => call("guide.grow"))).result.height;
  check(`${language}: storage keeps the value`, (await call("guide.grow")).result.height === height + 1);
  check(`${language}: a request is changed on its way`, (await call("tab.create", {})).tab.label === "🌱");
  await link("workspace-setting");
  const workspace = (await call("session.snapshot")).snapshot.workspaces[0].workspace_id;
  check(`${language}: the workspace setting can be read`, await until(async () => (await call("guide.plant", { workspace_id: workspace })).result === null));
  await link("terminal");
  const pane = (await call("plugin.pane.open", { plugin_id: "my.dice", entrypoint: "hello", placement: "tab" })).plugin_pane.pane.pane_id;
  check(`${language}: the terminal program runs`, await until(async () => (await call("pane.read", { pane_id: pane, source: "visible" })).read.text.includes("●")));
  await link("agent");
  const { snapshot } = await call("session.snapshot");
  await call("agent.ui.open", { agent: "gardener", placement: "tab", cwd: project, focus: true });
  check(`${language}: the agent opens`, await until(async () => (await call("session.snapshot")).snapshot.panes.some(({ pane_id: id, agent }) => agent === "gardener" && !snapshot.panes.some((old) => old.pane_id === id))), (await call("session.snapshot")).snapshot.panes);
  const [opened, closed] = language === "en" ? ["a banner opened in", "and closed"] : ["배너가 열린 탭:", "배너가 닫힘"];
  const banner = (await call("plugin.pane.open", { plugin_id: "my.dice", entrypoint: "banner", placement: "tab" })).plugin_pane.pane;
  check(`${language}: the daemon follows the tab`, await until(() => logged.includes(`${opened} ${banner.tab_id}`)), logged.slice(-400));
  await call("pane.close", { pane_id: banner.pane_id });
  check(`${language}: until it closes`, await until(() => logged.includes(closed)), logged.slice(-400));
  await link("manifest");
  const whole = (await call("plugin.list")).plugins.find(({ plugin_id: id }) => id === "my.garden" || id === "my.dice");
  check(`${language}: the whole manifest turns on`, whole?.enabled && whole.warnings.length === 0, whole);
  await call("plugin.unlink", { plugin_id: whole.plugin_id });
  return folders;
}

const daemon = spawn(process.execPath, [join(root, "packages", "daemon", "dist", "main.js")], { stdio: ["ignore", "pipe", "pipe"] });
let trouble = "";
let logged = "";
daemon.stdout.on("data", (chunk) => (logged += chunk));
daemon.stderr.on("data", (chunk) => (trouble += chunk));
try {
  if (!(await until(() => call("ping"), 15_000))) throw new Error(`the daemon didn't start: ${trouble.slice(-800)}`);
  await call("workspace.create", { cwd: project, label: "orbit", focus: true });
  for (const name of examples) {
    const { code, text } = await cli("plugin", "check", join(pluginsFolder, name));
    check(`${name} passes the check`, code === 0 && text.includes("no problems"), text);
    checkTexts(name);
  }
  checkGuides();
  for (const path of [join(root, "README.md"), join(root, "README.ko.md"), join(here, "README.md"), join(here, "README.ko.md"), ...LANGUAGES.map(guideOf)]) checkLinks(path);
  await useExamples();
  const folders = examples.map((name) => [name, join(pluginsFolder, name)]);
  for (const language of LANGUAGES) folders.push(...(await useGuide(language)));
  await checkTypes(folders);
} catch (error) {
  check("runs to the end", false, `${error.stack}\n${trouble.slice(-800)}`);
} finally {
  await env.stop();
}
console.log(`\n${results.count - results.failed}/${results.count}`);
process.exit(results.failed ? 1 : 0);
