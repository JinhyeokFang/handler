import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { os } from "@handler/shared";
import { isOfficialAgentSource } from "../agent/terminal-state.js";
import { listenAt } from "../listen.js";
import { windowsHook } from "./agent-hook.js";
import { native } from "./native.js";

const skip = os.name === "windows" ? false : "runs PowerShell and named pipes";
const START = { hook_event_name: "SessionStart", session_id: "s-1" };
const TARGETS = ["claude", "codex", "copilot", "devin", "droid", "kimi", "qodercli", "qwen", "cursor", "mastracode", "antigravity_cli", "grok", "letta"];

interface Said {
  out: string;
  method: string | null;
  params: Record<string, unknown>;
}

async function runHook(target: string, payload: unknown, action = "session", extra: Record<string, string> = {}): Promise<Said> {
  const dir = mkdtempSync(join(tmpdir(), "handler-hook-"));
  const script = join(dir, "hook.ps1");
  const pipe = `\\\\.\\pipe\\${dir.split("\\").at(-1)}`;
  writeFileSync(script, windowsHook(target));
  let asked = "";
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    socket.on("data", (data) => {
      asked += data;
      if (asked.includes("\n")) socket.end("{}\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(pipe, resolve));
  const env = { ...process.env, HANDLER_ENV: "1", HANDLER_PANE_ID: "w1:p1", HANDLER_PIPE: pipe, ...extra };
  const child = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, action], { env, stdio: ["pipe", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (data) => (out += data));
  child.stdin.end(JSON.stringify(payload));
  await new Promise((resolve) => child.once("close", resolve));
  server.close();
  const request = asked ? (JSON.parse(asked) as { method: string; params: Record<string, unknown> }) : null;
  return { out: out.trim(), method: request?.method ?? null, params: request?.params ?? {} };
}

test("every hook reports under the name the daemon knows its agent by", () => {
  for (const target of TARGETS) {
    const [, source, agent] = /source = '([^']+)'; agent = '([^']+)'/.exec(windowsHook(target))!;
    assert.ok(isOfficialAgentSource(source!, agent!), `${source} ${agent}`);
  }
});

test("hooks tell the daemon which session started", { skip }, async () => {
  const [claude, without, antigravity, silent, letta, nobody, named, qwen, kimi] = await Promise.all([
    runHook("claude", { ...START, source: "resume", transcript_path: "C:\\한글\\a.jsonl" }),
    runHook("claude", { session_id: "s-1" }),
    runHook("antigravity_cli", { conversationId: "c-1", transcriptPath: "C:\\t" }),
    runHook("antigravity_cli", {}, "other"),
    runHook("letta", { conversation_id: "default", agent_id: "agent-7" }),
    runHook("letta", { conversation_id: "default" }),
    runHook("letta", { conversation_id: "conv-1", is_new_session: true }),
    runHook("qwen", { ...START, source: "elsewhere" }),
    runHook("kimi", { session_id: "s-1" }, "working"),
  ]);
  assert.deepEqual([claude.params.agent_session_id, claude.params.agent_session_path, claude.params.session_start_source], ["s-1", "C:\\한글\\a.jsonl", "resume"]);
  assert.equal(without.method, null);
  assert.deepEqual([antigravity.out, antigravity.params.agent, antigravity.params.agent_session_id, antigravity.params.agent_session_path], ["{}", "agy", "c-1", "C:\\t"]);
  assert.deepEqual([silent.out, silent.method], ["{}", null]);
  assert.deepEqual([letta.params.agent_session_id, letta.params.session_start_source], ["default:agent-7", "resume"]);
  assert.equal(nobody.method, null);
  assert.deepEqual([named.params.agent_session_id, named.params.session_start_source], ["conv-1", "new"]);
  assert.deepEqual([qwen.params.agent_session_id, qwen.params.session_start_source], ["s-1", undefined]);
  assert.deepEqual([kimi.method, kimi.params.state, kimi.params.agent_session_id], ["pane.report_agent", "working", "s-1"]);
});

test("Devin's hook finds the session of its folder when none is given, but not for a new one", { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-devin-"));
  writeFileSync(join(dir, "list.json"), JSON.stringify([{ id: "other", working_directory: "C:\\other" }, { id: "mine", working_directory: dir.replaceAll("\\", "/") }]));
  writeFileSync(join(dir, "devin.cmd"), '@type "%~dp0list.json"\r\n');
  const extra = { PATH: `${dir};${process.env.PATH}`, DEVIN_PROJECT_DIR: dir };
  const [found, fresh, given] = await Promise.all([
    runHook("devin", { hook_event_name: "Stop" }, "session", extra),
    runHook("devin", { hook_event_name: "SessionStart", source: "startup" }, "session", extra),
    runHook("devin", { hook_event_name: "Stop", session_id: "told" }, "session", extra),
  ]);
  assert.deepEqual([found.params.agent_session_id, fresh.method, given.params.agent_session_id], ["mine", null, "told"]);
});

test("a pipe that could not open more places opens them again", { skip }, async () => {
  const path = join(mkdtempSync(join(tmpdir(), "handler-refill-")), "a.sock");
  const server = createServer((socket) => socket.on("error", () => undefined).end("hi"));
  await listenAt(server, path);
  const api = native();
  const { createPipe } = api;
  const reach = () =>
    new Promise<string>((resolve, reject) => {
      const socket: Socket = connect(os.socketAddress(path));
      let text = "";
      socket.on("data", (data) => (text += data)).on("error", reject).on("close", () => resolve(text));
    });
  api.createPipe = () => -1;
  try {
    for (let time = 0; time < 4; time += 1) assert.equal(await reach(), "hi");
  } finally {
    api.createPipe = createPipe;
  }
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  for (let time = 0; time < 6; time += 1) assert.equal(await reach(), "hi");
  server.close();
});
