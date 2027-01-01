import assert from "node:assert/strict";
import { test } from "node:test";
import { runningProcesses, startedFrom, type ProcessRow } from "./process.js";

const SHELL = 500;
const table = (...rows: [pid: number, ppid: number, pgid: number, comm: string][]) =>
  new Map<number, ProcessRow>(rows.map(([pid, ppid, pgid, comm]) => [pid, { ppid, pgid, tpgid: 700, comm }]));

test("a server is named by the command that was typed, not by the helper it started last", () => {
  const rows = table([SHELL, 1, SHELL, "-zsh"], [700, SHELL, 700, "npm"], [710, 700, 700, "node"], [720, 710, 700, "/repo/bin/esbuild"]);
  assert.equal(startedFrom(rows, SHELL), 700);
});

test("a server started by a shell script is named by the program, not by the shell", () => {
  const rows = table([SHELL, 1, SHELL, "-zsh"], [700, SHELL, 700, "/bin/bash"], [20, 710, 700, "esbuild"], [710, 700, 700, "node"]);
  assert.equal(startedFrom(rows, SHELL), 710);
});

test("a shell that waits for a command has nothing started", () => {
  const rows = new Map<number, ProcessRow>([[SHELL, { ppid: 1, pgid: SHELL, tpgid: SHELL, comm: "-zsh" }]]);
  assert.equal(startedFrom(rows, SHELL), null);
  assert.equal(startedFrom(rows, 999), null);
});

test("a program shown in brackets because its arguments can't be read stays, and an ended one is left out", () => {
  const rows = runningProcesses(["  700     1   700   700 Ss+  (bash)", "  701   700   701   700 S    /bin/sleep", "  702   700   702   700 Z    (node)", "  703   700   703   700 ?Es  (node)"].join("\n"));
  assert.deepEqual([...rows].map(([pid, { tpgid, comm }]) => [pid, tpgid, comm]), [[700, 700, "bash"], [701, 700, "/bin/sleep"]]);
});
