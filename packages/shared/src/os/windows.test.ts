import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { osFor } from "./index.js";
import { onePath, pipeName } from "./windows.js";
import { claudeCommand, gitBash } from "./windows-shell.js";
import { findWindowsProgram, quoteWindowsWord, shimTarget, windowsProgram, type Files } from "./windows-program.js";

const NPM = "C:\\Users\\me\\AppData\\Roaming\\npm";
const CLI = `${NPM}\\node_modules\\@openai\\codex\\bin\\codex.js`;
const SHIM = '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n';
const NODE = "C:\\Program Files\\nodejs\\node.exe";

function disk(files: Record<string, string>): Files {
  return { exists: (path) => path in files, read: (path) => files[path]! };
}

const env = { Path: `${NPM};"C:\\Program Files\\nodejs";relative`, PATHEXT: ".EXE;.CMD" };

test("the pipe is named after the path the way herdr names it, and a long path is shortened", () => {
  assert.equal(pipeName("C:\\Users\\me\\.config\\handler\\handler.sock"), "\\\\.\\pipe\\C:\\Users\\me\\.config\\handler\\handler.sock");
  const long = pipeName(`C:\\${"a".repeat(300)}\\handler.sock`);
  assert.match(long, /^\\\\\.\\pipe\\handler-[0-9a-f]{40}$/);
});

test("programs are found with the endings Windows runs", () => {
  const files = disk({ [`${NPM}\\codex.cmd`]: SHIM, [`${NPM}\\codex`]: "", [NODE]: "" });
  assert.equal(findWindowsProgram("codex", env, files), `${NPM}\\codex.cmd`);
  assert.equal(findWindowsProgram("node", env, files), NODE);
  assert.equal(findWindowsProgram("relative", env, files), null);
});

test("an npm command runs its own program without cmd in between", () => {
  const files = disk({ [`${NPM}\\codex.cmd`]: SHIM, [CLI]: "", [NODE]: "" });
  assert.equal(shimTarget(`${NPM}\\codex.cmd`, files), CLI);
  assert.deepEqual(windowsProgram("codex", ["say", "a & b"], env, files), { file: NODE, args: [CLI, "say", "a & b"], options: { windowsHide: true } });
});

const MEANT_FOR_CMD = ['a" & echo HACKED & "', "a & echo HACKED", "%PATH%", "^caret", "a|b", "a>b", "a<b", "!bang!", "a\necho HACKED"];

test("other batch files take plain arguments and refuse the ones cmd would read as a command", () => {
  const files = disk({ "C:\\tools\\R&D (x86)\\run me.cmd": "@node print.mjs %*" });
  const run = (...given: string[]) => windowsProgram("C:\\tools\\R&D (x86)\\run me.cmd", given, { ComSpec: "C:\\Windows\\System32\\cmd.exe" }, files);
  const { file, args, options } = run("plain", "a b (c)", "C:\\한글 폴더\\");
  assert.equal(file, "C:\\Windows\\System32\\cmd.exe");
  assert.equal(args.at(-1), '""C:\\tools\\R&D (x86)\\run me.cmd" plain "a b (c)" "C:\\한글 폴더\\\\""');
  assert.equal(options.windowsVerbatimArguments, true);
  for (const word of MEANT_FOR_CMD) assert.throws(() => run(word), /read it as a command/);
});

test("a batch file that passes its arguments on with %* gets them unchanged", { skip: process.platform === "win32" ? false : "runs cmd.exe" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-batch-"));
  const script = join(dir, "print.cjs");
  const again = join(dir, "again.cmd");
  const batch = join(dir, "pass on.cmd");
  writeFileSync(script, "console.log(JSON.stringify(process.argv.slice(2)))");
  writeFileSync(again, `@echo off\r\nset "T=${script}"\r\n"${process.execPath}" "%T%" %*\r\n`);
  writeFileSync(batch, `@echo off\r\nset "NEXT=${again}"\r\ncall "%NEXT%" %*\r\n`);
  const given = ["plain", "a b (c)", "한글 글", "tail\\", "two words\\", "--flag=x y", "", "semi;colon,comma", "it's"];
  const { file, args, options } = windowsProgram(batch, given, process.env);
  const { stdout } = spawnSync(file, args, { ...options, encoding: "utf8" });
  rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(JSON.parse(stdout), given);
});

test("an npm command gets every character, because cmd is not in between", { skip: process.platform === "win32" ? false : "runs Windows programs" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-shim-"));
  writeFileSync(join(dir, "print.js"), "console.log(JSON.stringify(process.argv.slice(2)))");
  writeFileSync(join(dir, "tool.cmd"), '@ECHO off\r\nSET dp0=%~dp0\r\n"%_prog%"  "%dp0%\\print.js" %*\r\n');
  const { file, args, options } = windowsProgram(join(dir, "tool.cmd"), MEANT_FOR_CMD, process.env);
  const { stdout } = spawnSync(file, args, { ...options, encoding: "utf8" });
  rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(JSON.parse(stdout), MEANT_FOR_CMD);
});

test("words are quoted the way Windows programs read them back", () => {
  assert.deepEqual(["plain", "", "a b", 'say "hi"', "C:\\한글 폴더\\"].map(quoteWindowsWord), ["plain", '""', '"a b"', '"say \\"hi\\""', '"C:\\한글 폴더\\\\"']);
});

test("the path variable has one name", () => {
  const given: NodeJS.ProcessEnv = { Path: "C:\\x" };
  onePath(given);
  assert.deepEqual(given, { PATH: "C:\\x" });
});

test("macOS and Linux keep their own commands", () => {
  assert.deepEqual(osFor("darwin").commandLine("ls", { login: true }), { file: "/bin/sh", args: ["-lc", "ls"], options: {} });
  assert.deepEqual(osFor("linux").opener("https://a.b", {}), null);
  assert.deepEqual(osFor("win32").opener("https://a.b/?x=1&y=2", { SystemRoot: "C:\\Windows" })!.args, ["url.dll,FileProtocolHandler", "https://a.b/?x=1&y=2"]);
});

test("a line given to cmd keeps its own quotes", () => {
  const files = disk({ "C:\\Windows\\System32\\cmd.exe": "" });
  const argv = osFor("win32").commandArgv('echo "a b" & dir');
  assert.deepEqual(windowsProgram("C:\\Windows\\System32\\cmd.exe", argv.slice(1), {}, files).args, ["/d", "/s", "/c", '"echo "a b" & dir"']);
  assert.deepEqual(windowsProgram("C:\\Windows\\System32\\cmd.exe", ["/c", "npm", "run", "my task"], {}, files).args, ["/s", "/c", '"npm run "my task""']);
});

test("a program that is not on the path ends with ENOENT instead of being looked for in the working folder", () => {
  assert.throws(() => windowsProgram("git", [], env, disk({ git: "", "git.exe": "" })), { code: "ENOENT" });
  assert.throws(() => windowsProgram("C:\\gone\\tool.exe", [], env, disk({})), { code: "ENOENT" });
});

test("a program lying in the working folder is not run by its bare name", { skip: process.platform === "win32" ? false : "runs Windows programs" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-planted-"));
  copyFileSync(process.execPath, join(dir, "git.exe"));
  copyFileSync(process.execPath, join(dir, "only-here.exe"));
  assert.match(spawnSync("git", ["--version"], { cwd: dir, encoding: "utf8" }).stdout, /^git version/);
  assert.equal((spawnSync("only-here", ["--version"], { cwd: dir }).error as NodeJS.ErrnoException).code, "ENOENT");
  const line = osFor("win32").commandLine("only-here --version");
  assert.notEqual(spawnSync(line.file, line.args, { ...line.options, cwd: dir, env: { ...process.env } }).status, 0);
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
});

test("a command from Claude's settings runs in Git Bash, or in PowerShell without it", () => {
  const bash = "D:\\Git\\bin\\bash.exe";
  const lookup = (files: string[], git: string | null = null) => ({ find: (name: string) => (name === "git" ? git : null), exists: (path: string) => files.includes(path), env: { SystemRoot: "C:\\Windows" } });
  assert.equal(gitBash(lookup([bash], "D:\\Git\\cmd\\git.exe")), bash);
  assert.deepEqual(claudeCommand("~/.claude/statusline.sh", {}, lookup([bash], "D:\\Git\\cmd\\git.exe")), { file: bash, args: ["-lc", "~/.claude/statusline.sh"], options: { windowsHide: true } });
  const shell = claudeCommand("node line.js", { SystemRoot: "C:\\Windows" }, lookup([]));
  assert.equal(shell.file, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert.match(shell.args.at(-1)!, /UTF8Encoding.*\nnode line\.js$/);
});

const PWSH = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";

test("without Git Bash the command still gets its input and prints Korean", { skip: process.platform === "win32" ? false : "runs PowerShell" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-line-"));
  const home = join(dir, "한글 폴더");
  mkdirSync(home);
  const script = join(home, "line.ps1");
  writeFileSync(script, '$given = $input | Out-String | ConvertFrom-Json\r\nWrite-Output "first"\r\nWrite-Output "model=$($given.model)"\r\n');
  const system = join(process.env.SystemRoot!, "System32");
  const places = [join(system, "WindowsPowerShell", "v1.0"), ...(existsSync(PWSH) ? [dirname(PWSH)] : [])];
  for (const place of places) {
    const env = { ...process.env, PATH: [system, join(system, "WindowsPowerShell", "v1.0"), place].join(delimiter), ProgramFiles: dir, LOCALAPPDATA: dir };
    const { file, args, options } = claudeCommand(`powershell -NoProfile -ExecutionPolicy Bypass -File "${script}"`, env);
    assert.equal(dirname(file).toLowerCase(), place.toLowerCase());
    const { stdout } = spawnSync(file, args, { ...options, env, input: JSON.stringify({ model: "한글모델" }), encoding: "utf8", timeout: 30_000 });
    assert.deepEqual(stdout.trim().split(/\r?\n/), ["first", "model=한글모델"]);
  }
  rmSync(dir, { recursive: true, force: true });
});
