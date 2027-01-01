import { test } from "node:test";
import assert from "node:assert/strict";
import { ClaudeArgsError, isClaudeSubcommand, parseClaudeArgs, parseClaudeCommandLine } from "./claude-args.js";
import { renderScreen } from "./render.js";

test("agent start arguments become a launch", () => {
  const launch = parseClaudeArgs(["--model", "opus", "--session-id", "0d5c1f9e-1111-4222-8333-444455556666", "--permission-mode", "auto", "할 일 목록을 읽고 시작해"]);
  assert.equal(launch.model, "opus");
  assert.equal(launch.sessionId, "0d5c1f9e-1111-4222-8333-444455556666");
  assert.equal(launch.permissionMode, "auto");
  assert.equal(launch.prompt, "할 일 목록을 읽고 시작해");
});

test("clone.sh pane run command becomes a fork launch", () => {
  const command = parseClaudeCommandLine("claude --resume 7c0a3f42-aaaa-4bbb-8ccc-dddddddddddd --fork-session");
  assert.ok(command);
  const launch = parseClaudeArgs(command.args);
  assert.equal(launch.resume, "7c0a3f42-aaaa-4bbb-8ccc-dddddddddddd");
  assert.equal(launch.forkSession, true);
});

test("command lines keep quoted prompts and leading assignments", () => {
  const command = parseClaudeCommandLine(`FOO=1 /Users/x/.local/bin/claude --effort high 'it''s "quoted"' --dangerously-skip-permissions`);
  assert.ok(command);
  assert.deepEqual(command.env, { FOO: "1" });
  const launch = parseClaudeArgs(command.args);
  assert.equal(launch.effort, "high");
  assert.equal(launch.prompt, `its "quoted"`);
  assert.equal(launch.permissionMode, "bypassPermissions");
  assert.equal(launch.allowDangerouslySkipPermissions, true);
});

test("a login command stays a terminal command", () => {
  const command = parseClaudeCommandLine("CLAUDE_CONFIG_DIR='/tmp/a b' claude auth login");
  assert.ok(command);
  assert.deepEqual(command.env, { CLAUDE_CONFIG_DIR: "/tmp/a b" });
  assert.equal(isClaudeSubcommand(command.args), true);
  assert.equal(isClaudeSubcommand(["auth 고쳐줘"]), false);
});

test("a profile name is kept and a bad one is refused", () => {
  assert.equal(parseClaudeArgs(["--handler-profile", "work"]).profile, "work");
  assert.equal(parseClaudeArgs(["--handler-profile", "default"]).profile, null);
  assert.equal(parseClaudeArgs(["--handler-profile", "default"]).profileFixed, true);
  assert.equal(parseClaudeArgs(["--handler-profile", "work", "--handler-profile-auto"]).profileFixed, false);
  assert.equal(parseClaudeArgs([]).profileFixed, false);
  assert.throws(() => parseClaudeArgs(["--handler-profile", "../work"]), ClaudeArgsError);
});

test("other commands are not claude", () => {
  assert.equal(parseClaudeCommandLine("codex resume abc"), null);
  assert.equal(parseClaudeCommandLine("claudette --x"), null);
});

test("unknown options and bare --resume are refused", () => {
  assert.throws(() => parseClaudeArgs(["--print", "hi"]), ClaudeArgsError);
  assert.throws(() => parseClaudeArgs(["--resume"]), ClaudeArgsError);
  assert.throws(() => parseClaudeArgs(["--permission-mode", "yolo"]), ClaudeArgsError);
});

test("a pending permission renders the Claude Code choice list", () => {
  const lines = renderScreen({
    messages: [],
    prompt: {
      request: {
        id: "r1",
        kind: "permission",
        payload: null,
        tool_name: "Bash",
        tool_use_id: "t1",
        input: { command: "touch a.txt", description: "Create a.txt" },
        title: null,
        display_name: null,
        description: null,
        decision_reason: null,
        blocked_path: null,
        suggestions: [],
        default_to_no: false,
        no_always: false,
        agent_id: null,
      },
      choices: ["Yes", "Yes, and don't ask again", "No, and tell Claude what to do differently (esc)"],
      selected: 0,
      questionIndex: 0,
    },
    status: "blocked",
    draft: "",
    queued: [],
    error: null,
  });
  assert.ok(lines.includes(" Do you want to proceed?"));
  assert.ok(lines.includes(" ❯ 1. Yes"));
  assert.ok(lines.includes("   3. No, and tell Claude what to do differently (esc)"));
});
