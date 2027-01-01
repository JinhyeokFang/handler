import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { identifyAgentProcessInJob, parseAgentLabel, SCREEN_MANIFEST_AGENTS } from "./agents.js";
import { bundledManifestContent, detectWithOsc, explainWithInput, parseManifest, reloadManifests } from "./manifest.js";
import { compileRustRegex } from "./regex.js";
import { AgentTerminalState, canonicalReportSource } from "./terminal-state.js";
import { paneAgentStatus } from "./tracker.js";
import { integrationInstall, integrationList, integrationUninstall } from "./integration.js";

const RULE = "─".repeat(60);

const IDLE_SCREEN = [
  "⏺ 날씨를 읽었습니다.",
  "",
  "✻ Sautéed for 7s · done 3:58 PM",
  RULE,
  "❯",
  RULE,
  "",
  "  ⏵⏵ auto mode on (shift+tab to cycle) · ← 2 agents",
].join("\n");

const WORKING_SCREEN = [
  "⏺ Running 2 shell commands…",
  "",
  "✻ Deliberating… (8m 5s · ↓ 55.3k tokens · thought for 1s)",
  "",
  RULE,
  "❯",
  RULE,
  "",
  "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt · ← 2 agents",
].join("\n");

const BLOCKED_SCREEN = [
  "⏺ Bash(rm -rf build)",
  RULE,
  " Bash command",
  "",
  "   rm -rf build",
  "   Remove build output",
  "",
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. Yes, and don't ask again for rm commands in /tmp/x",
  "   3. No, and tell Claude what to do differently (esc)",
  "",
  " Esc to cancel · Tab to amend · ctrl+e to explain",
].join("\n");

test("every bundled manifest parses and its regexes compile", () => {
  for (const agent of SCREEN_MANIFEST_AGENTS) {
    const content = bundledManifestContent(agent);
    assert.ok(content, agent);
    assert.ok(parseManifest(content).rules.length > 0, agent);
  }
});

test("rust regex syntax is translated to javascript", () => {
  assert.ok(compileRustRegex("^[\\x{2800}-\\x{28FF}\\x{25D0}-\\x{25D3}] ").test("◑ task"));
  assert.ok(compileRustRegex("(?i)esc to close\\s*$").test("ESC TO CLOSE"));
  assert.ok(compileRustRegex("\\A> You").test("> You are"));
  assert.ok(!compileRustRegex("\\A> You").test("x\n> You are"));
  assert.ok(compileRustRegex("done\\z").test("all done"));
  assert.ok(!compileRustRegex("done\\z").test("done\n"));
  assert.ok(compileRustRegex("\\bkimi\\b").test("run kimi now"));
  assert.ok(compileRustRegex("^\\s*[\\u2800-\\u28FF]+\\s+\\p{Alphabetic}+\\w*ing\\b").test(" ⠋ Thinking"));
});

test("claude screens are classified like herdr", () => {
  assert.equal(detectWithOsc("claude", { screen: IDLE_SCREEN, oscTitle: "✳ CLAUDE.md", oscProgress: "" }).state, "idle");
  assert.equal(explainWithInput("claude", { screen: IDLE_SCREEN, oscTitle: "", oscProgress: "" }).matchedRule?.id, "live_prompt_box");
  assert.equal(detectWithOsc("claude", { screen: WORKING_SCREEN, oscTitle: "", oscProgress: "" }).state, "working");
  assert.equal(detectWithOsc("claude", { screen: IDLE_SCREEN, oscTitle: "◐ d4 작업", oscProgress: "" }).state, "working");
  const blocked = detectWithOsc("claude", { screen: BLOCKED_SCREEN, oscTitle: "", oscProgress: "" });
  assert.equal(blocked.state, "blocked");
  assert.equal(blocked.visibleBlocker, true);
  assert.equal(detectWithOsc("claude", { screen: "some unrelated output", oscTitle: "", oscProgress: "" }).state, "idle");
  assert.equal(detectWithOsc(null, { screen: IDLE_SCREEN, oscTitle: "", oscProgress: "" }).state, "unknown");
});

test("local override manifest wins over the bundled one", () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-agent-"));
  const previous = process.env.HANDLER_CONFIG_DIR;
  process.env.HANDLER_CONFIG_DIR = dir;
  try {
    mkdirSync(join(dir, "agent-detection"), { recursive: true });
    writeFileSync(join(dir, "agent-detection", "claude.toml"), 'id = "claude"\nversion = "1"\n[[rules]]\nid = "always"\nstate = "blocked"\ncontains = ["unique-marker"]\n');
    const summary = reloadManifests().find((s) => s.agent === "claude");
    assert.equal(summary?.activeSource.kind, "override");
    assert.equal(detectWithOsc("claude", { screen: "unique-marker", oscTitle: "", oscProgress: "" }).state, "blocked");
  } finally {
    if (previous === undefined) delete process.env.HANDLER_CONFIG_DIR;
    else process.env.HANDLER_CONFIG_DIR = previous;
    reloadManifests();
  }
});

test("claude is identified by argv0 even when the process name is its version", () => {
  const job = { processGroupId: 10, processes: [{ pid: 10, name: "2.1.346", argv0: "claude", argv: ["claude", "--resume", "x"], cmdline: "claude --resume x" }] };
  assert.equal(identifyAgentProcessInJob(job)?.agent, "claude");
  const wrapped = { processGroupId: 11, processes: [{ pid: 11, name: "node", argv0: "node", argv: ["node", "/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js"], cmdline: null }] };
  assert.equal(identifyAgentProcessInJob(wrapped), null);
  assert.equal(identifyAgentProcessInJob({ processGroupId: 12, processes: [{ pid: 12, name: "zsh", argv0: "-zsh", argv: ["-zsh"], cmdline: "-zsh" }] }), null);
  assert.equal(parseAgentLabel("claude-code"), "claude");
  assert.equal(parseAgentLabel("/opt/bin/kiro-cli"), "kiro");
});

test("done is idle that nobody has seen", () => {
  assert.equal(paneAgentStatus("idle", false), "done");
  assert.equal(paneAgentStatus("idle", true), "idle");
  assert.equal(paneAgentStatus("working", false), "working");
});

test("screen detection, session reports and process exit follow herdr arbitration", () => {
  const state = new AgentTerminalState();
  state.setDetectedAgentProcess("claude", 1);
  assert.equal(state.effectiveAgentLabel(), "claude");
  state.setDetected("claude", "working", false, false, 2);
  assert.equal(state.state, "working");
  const session = state.setSessionRefForSessionStart("herdr:claude", "claude", { kind: "id", value: "s1" }, 10, "startup", 2);
  assert.ok(session?.sessionChanged);
  assert.equal(state.sessionIdentity()?.ref.value, "s1");
  assert.equal(state.setSessionRefForSessionStart("herdr:claude", "claude", { kind: "id", value: "s2" }, 11, "startup", 2), null);
  assert.equal(state.sessionIdentity()?.ref.value, "s1");
  state.setSessionRefForSessionStart("herdr:claude", "claude", { kind: "id", value: "s3" }, 12, "clear", 2);
  assert.equal(state.sessionIdentity()?.ref.value, "s3");
  state.setAgentName("worker");
  const exit = state.setDetected("claude", "idle", false, true, 3);
  assert.ok(exit.agentReleased);
  assert.equal(state.effectiveAgentLabel(), null);
  assert.equal(state.sessionIdentity(), null);
  state.setDetected(null, "unknown", false, false, 4);
  assert.equal(state.agentName, null);
});

test("custom hook authority beats screen detection until a visible blocker", () => {
  const state = new AgentTerminalState();
  const reported = state.setHookAuthority("custom:t", "t", "working", null, null, null, 1);
  assert.equal(reported?.change?.state, "working");
  assert.equal(state.effectiveAgentLabel(), "t");
  assert.ok(state.selfReportedAgentActive());
  state.setDetected(null, "unknown", false, false, 2);
  assert.equal(state.state, "working");
  assert.ok(state.clearSelfReportedAgent(3));
  assert.equal(state.effectiveAgentLabel(), null);
});

test("claude integration installs into an isolated claude dir", () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-claude-"));
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  try {
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo keep" }] }] } }));
    integrationInstall("claude");
    const settings = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
    assert.equal(settings.hooks.SessionStart.length, 2);
    assert.equal(settings.hooks.SessionStart[1].matcher, "^(startup|resume|clear|compact|fork)$");
    assert.match(settings.hooks.SessionStart[1].hooks[0].command, /handler-agent-state\.sh' session$/);
    assert.equal(integrationList().find((i) => i.target === "claude")?.state, "current");
    integrationInstall("claude");
    assert.equal(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).hooks.SessionStart.length, 2);
    integrationUninstall("claude");
    const after = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
    assert.equal(after.hooks.SessionStart.length, 1);
    assert.equal(existsSync(join(dir, "hooks", "handler-agent-state.sh")), false);
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previous;
  }
});

test("handler: sources count as the matching official herdr: source", () => {
  assert.equal(canonicalReportSource("handler:antigravity_cli", "agy"), "herdr:antigravity_cli");
  assert.equal(canonicalReportSource("handler:claude", "claude"), "herdr:claude");
  assert.equal(canonicalReportSource("handler:custom", "t"), "handler:custom");
  assert.equal(canonicalReportSource("herdr:claude", "claude"), "herdr:claude");
});
