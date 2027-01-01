import assert from "node:assert/strict";
import { test } from "node:test";
import type { ShellLookup } from "@handler/shared";
import { ps } from "../linux/ps.js";
import type { ProcessTable, ProcRow } from "../os.js";
import { onlyMe } from "./pipe.js";
import { arrange, environmentWords, splitCommandLine, spokenCommand, type Started } from "./processes.js";
import { commandIn, folderReport, reportedFolder, windowsShell } from "./shell.js";

const SYSTEM = "C:\\Windows\\System32";
const started = (pid: number, ppid: number, name: string, startedAt: number): Started => ({ pid, ppid, name, startedAt });

test("the job in front of a shell is the program it started last", () => {
  const rows = arrange(
    [started(10, 1, "node.exe", 1), started(20, 10, "pwsh.exe", 2), started(21, 20, "conhost.exe", 3), started(30, 20, "git.exe", 4), started(40, 20, "claude.exe", 5), started(41, 40, "node.exe", 6)],
    new Set([10]),
    9_000,
  );
  assert.deepEqual([20, 21, 30, 40, 41].map((pid) => [rows.get(pid)!.pgid, rows.get(pid)!.tpgid]), [[20, 40], [20, 40], [30, 40], [40, 40], [40, 40]]);
  assert.equal(rows.get(40)!.comm, "claude");
});

test("an idle shell is in front of itself, and a pane that runs one program is one job", () => {
  const rows = arrange([started(10, 1, "node.exe", 1), started(20, 10, "cmd.exe", 2), started(50, 10, "claude.exe", 3), started(51, 50, "node.exe", 4)], new Set([10]), 9_000);
  assert.deepEqual([rows.get(20)!.pgid, rows.get(20)!.tpgid], [20, 20]);
  assert.deepEqual([rows.get(50)!.tpgid, rows.get(51)!.pgid], [50, 50]);
});

test("the launcher that Git Bash leaves behind is not a job", () => {
  const before = [started(10, 1, "node.exe", 1), started(20, 10, "bash.exe", 2), started(21, 20, "bash.exe", 3)];
  assert.deepEqual([arrange(before, new Set([10]), 9).get(20)!.tpgid, arrange(before, new Set([10]), 9).has(21)], [20, false]);
  assert.equal(arrange([...before, started(30, 21, "codex.exe", 4)], new Set([10]), 9).get(20)!.tpgid, 30);
});

test("a reused process number does not make a stranger a child", () => {
  const rows = arrange([started(10, 1, "node.exe", 100), started(20, 10, "pwsh.exe", 50)], new Set([10]), 9_000);
  assert.deepEqual([rows.get(20)!.pgid, rows.get(20)!.tpgid], [20, 0]);
});

test("command lines split the way Windows programs read them", () => {
  assert.deepEqual(splitCommandLine('"C:\\Program Files\\node.exe" a\\\\b "c d" "e\\"f" ""'), ["C:\\Program Files\\node.exe", "a\\\\b", "c d", 'e"f', ""]);
  assert.deepEqual(splitCommandLine('"C:\\dir\\\\" next'), ["C:\\dir\\", "next"]);
  assert.equal(spokenCommand('"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\내 이름\\npm\\claude\\cli.js" --resume'), "nodejs\\node.exe npm\\claude\\cli.js --resume");
});

test("environment blocks leave out the drive entries", () => {
  assert.deepEqual(environmentWords(Buffer.from("=C:=C:\\x\0HOME=C:\\한글\0A=1\0\0garbage", "utf16le")), ["HOME=C:\\한글", "A=1"]);
});

test("ps answers from a Windows process table", () => {
  const rows = arrange([started(10, 1, "node.exe", 1), started(20, 10, "pwsh.exe", 2), started(30, 20, "codex.exe", 4)], new Set([10]), 9_000);
  const table: ProcessTable = { pids: () => [...rows.keys()], row: (pid): ProcRow | null => rows.get(pid) ?? null, rows: () => rows, commandLine: () => "codex resume", environment: () => [], cwds: () => new Map(), listeners: () => [] };
  assert.equal(ps(["-g", "30", "-o", "pid=,pgid=,stat=,ucomm="], table), "30 30 S codex\n");
  assert.equal(ps(["-A", "-o", "pid=,tpgid="], table), "10 0\n20 30\n30 30\n");
});

test("pipes open only for this account, and only for administrators when elevated", () => {
  assert.equal(onlyMe({ sid: "S-1-5-21-1", elevated: false }), "D:P(A;;GA;;;SY)(A;;GA;;;S-1-5-21-1)S:(ML;;NRNW;;;ME)");
  assert.match(onlyMe({ sid: "S-1-5-21-1", elevated: true }), /;;;HI\)$/);
});

function lookup(files: string[], found: Record<string, string> = {}): ShellLookup {
  return { find: (name) => found[name] ?? (files.includes(name) ? name : null), exists: (path) => files.includes(path), env: { SystemRoot: "C:\\Windows", ProgramFiles: "C:\\Program Files" } };
}

test("shells are chosen in order: the configured one, PowerShell 7, Windows PowerShell, cmd", () => {
  const old = `${SYSTEM}\\WindowsPowerShell\\v1.0\\powershell.exe`;
  const cmd = `${SYSTEM}\\cmd.exe`;
  const git = "C:\\Program Files\\Git\\bin\\bash.exe";
  assert.equal(windowsShell("", "auto", lookup([old, cmd], { pwsh: "C:\\pwsh\\pwsh.exe" })).file, "C:\\pwsh\\pwsh.exe");
  assert.equal(windowsShell("", "auto", lookup([old, cmd])).file, old);
  assert.deepEqual(windowsShell("", "auto", lookup([cmd])), { file: cmd, args: [] });
  assert.deepEqual(windowsShell("git-bash", "auto", lookup([git])), { file: git, args: ["--login", "-i"] });
  assert.deepEqual(windowsShell("wsl", "auto", lookup([], { wsl: `${SYSTEM}\\wsl.exe` })), { file: `${SYSTEM}\\wsl.exe`, args: [] });
  assert.throws(() => windowsShell("nope", "auto", lookup([])), /was not found/);
});

test("one line of text runs the way the chosen shell takes it", () => {
  assert.match(commandIn("C:\\pwsh.exe", "git status", {}).args.at(-1)!, /\ngit status\nif \(-not \$\?\) .*exit \$LASTEXITCODE/);
  assert.deepEqual(commandIn("C:\\Git\\bin\\bash.exe", "ls | wc", {}).args, ["-lc", "ls | wc"]);
});

test("the folder PowerShell reports is taken, and other OSC 9 messages are not", () => {
  assert.equal(reportedFolder("9;C:\\Users\\me\\한글 폴더"), "C:\\Users\\me\\한글 폴더");
  assert.equal(reportedFolder("build finished"), null);
  assert.equal(reportedFolder("4;1;50"), null);
});

test("printed text cannot point a pane at another computer", () => {
  assert.equal(reportedFolder("9;\\\\wsl.localhost\\Ubuntu\\home\\me"), "\\\\wsl.localhost\\Ubuntu\\home\\me");
  for (const folder of ["\\\\evil.example\\share", "//evil.example/share", "\\\\?\\UNC\\evil\\share", "\\\\.\\pipe\\x", "\\\\wsl.localhost.evil\\x", "C:relative"]) assert.equal(reportedFolder(`9;${folder}`), null);
});

test("Git Bash and WSL tell their folder at each prompt and keep what the user already runs there", () => {
  assert.match(folderReport("C:\\Git\\bin\\bash.exe", { PROMPT_COMMAND: "mine" }).PROMPT_COMMAND!, /pwd -W.*; mine$/);
  assert.deepEqual(Object.keys(folderReport("C:\\Windows\\System32\\wsl.exe", {})), ["PROMPT_COMMAND", "WSLENV"]);
  assert.equal(folderReport("wsl.exe", { WSLENV: "A/p" }).WSLENV, "A/p:PROMPT_COMMAND/u");
  assert.deepEqual(folderReport("C:\\pwsh.exe", {}), {});
  assert.equal(reportedFolder("9;C:/Users/me/한글 폴더"), "C:\\Users\\me\\한글 폴더");
});
