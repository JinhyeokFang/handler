import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadClaudeSdk } from "../claude-sdk.js";
import { emptyLaunch } from "./claude-args.js";
import { setAgentProfiles } from "./profiles.js";
import { AgentPaneSession, type AgentSessionConfig, holdsConversation, recentDownloads } from "./session.js";

function session(team = false, given: Partial<AgentSessionConfig> = {}): AgentPaneSession {
  return new AgentPaneSession("w1:p1", { cwd: tmpdir(), env: {}, launch: emptyLaunch(), chooseProfile: null, teamRules: () => ({ prompt: null, rules: null, covered: true }), claudeExecutable: () => null, forkOrigin: () => null, interrupted: null, limit: null, continueInterrupted: true, continuesAfterLimit: () => team, noticesLimit: () => team, pluginsReady: async () => undefined, keepAlive: false, holder: null, held: false, remoteName: () => "team / tab", remoteByDefault: () => false, workspaceId: () => "w1", pace: async () => undefined, ...given });
}

function askRefusal(s: AgentPaneSession): Promise<unknown> {
  const dialog = (s as unknown as { onUserDialog: (r: unknown, o: unknown) => Promise<unknown> }).onUserDialog;
  return dialog(
    { dialogKind: "refusal_fallback_prompt", payload: { originalModel: "claude-opus-5-5", fallbackModel: "claude-opus-4-8", apiRefusalCategory: "cyber" } },
    { signal: new AbortController().signal, requestId: "d1" },
  );
}

test("without the Agent SDK it gives the reason and waits to start again after the download", async () => {
  const s = session();
  await s.start();
  assert.equal(s.state().status, "exited");
  assert.equal(s.state().needs_sdk, true);
  assert.match(s.state().error ?? "", /Agent SDK/);
  assert.equal(s.needsSdk, true);
});

test("without the claude command it says what to do and ends", async () => {
  await loadClaudeSdk();
  const s = session();
  await assert.rejects(s.start(), /claude 명령이 없습니다/);
  assert.equal(s.state().status, "exited");
  assert.match(s.state().error ?? "", /claude 명령이 없습니다/);
});

const work = { ...emptyLaunch(), profile: "work", profileFixed: true };
const folders = { has: (name: string) => name === "work", environment: (name: string, env: Record<string, string>) => ({ ...env, CLAUDE_CONFIG_DIR: name }), prepare: () => undefined };

test("a pane whose config folder is not there says so, keeps its folder, and can start once the folder comes", async () => {
  await loadClaudeSdk();
  const s = session(false, { launch: work });
  await s.start();
  assert.equal(s.state().status, "exited");
  assert.match(s.state().error ?? "", /「work」/);
  assert.equal(s.state().profile, "work");
  assert.equal(s.profileArrived, false);
  assert.throws(() => s.send("hello", []), /「work」/);
  const forget = setAgentProfiles("claude", folders);
  assert.equal(s.profileArrived, true);
  await assert.rejects(s.start(), /claude 명령이 없습니다/);
  assert.equal(s.profileArrived, false);
  forget();
});

test("a message sent while the config folder is being looked for goes back to the input box", async () => {
  await loadClaudeSdk();
  const s = session(false, { launch: work });
  const started = s.start();
  s.send("hello", []);
  await started;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(s.draft, "hello");
});

test("a pane opened before the plugins are up takes the folder they choose, not the default one", async () => {
  await loadClaudeSdk();
  let up = () => undefined as void;
  const ready = new Promise<void>((resolve) => (up = resolve));
  const s = session(false, { pluginsReady: () => ready, chooseProfile: () => ({ profile: "work", fixed: false, note: null }) });
  const started = s.start();
  const forget = setAgentProfiles("claude", folders);
  up();
  await assert.rejects(started, /claude 명령이 없습니다/);
  assert.equal(s.launch.profile, "work");
  assert.equal(s.env.CLAUDE_CONFIG_DIR, "work");
  forget();
});

test("refusal fallback dialog: enter switches to the fallback model", async () => {
  const s = session();
  const answer = askRefusal(s);
  const read = s.read("visible", null, "text").text;
  assert.ok(read.includes("refusal_fallback_prompt"));
  assert.ok(read.includes(" ❯ 1. Switch to claude-opus-4-8"));
  assert.ok(read.includes("   2. Stop"));
  s.pressKeys(["enter"]);
  assert.deepEqual(await answer, { behavior: "completed", result: "retry_fallback" });
});

test("refusal fallback dialog: esc and Stop cancel", async () => {
  const s = session();
  const first = askRefusal(s);
  s.pressKeys(["esc"]);
  assert.deepEqual(await first, { behavior: "cancelled" });
  const second = askRefusal(s);
  s.pressKeys(["2"]);
  assert.deepEqual(await second, { behavior: "cancelled" });
});

test("terminal bytes: backspace edits the draft and bracketed paste keeps Enter as text", () => {
  const s = session();
  s.typeText("ab\u007fc");
  assert.equal(s.draft, "ac");
  s.typeText("\u001b[200~x\ry\u001b[201~");
  assert.equal(s.draft, "acx\ry");
});

test("terminal bytes: arrow down and Enter pick the second choice of a card", async () => {
  const s = session();
  const answer = askRefusal(s);
  s.typeText("\u001b[B\r");
  assert.deepEqual(await answer, { behavior: "cancelled" });
});

test("a transcript that only has metadata lines holds no conversation", () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-transcript-"));
  try {
    const path = join(dir, "s.jsonl");
    assert.equal(holdsConversation(path), false);
    writeFileSync(path, '{"type":"history-suppression","sessionId":"s","cause":"fork_inherit"}\n');
    assert.equal(holdsConversation(path), false);
    writeFileSync(path, `${JSON.stringify({ type: "attachment", pad: "가".repeat(43_677) })}\n${JSON.stringify({ type: "user", uuid: "u" })}\n`);
    assert.equal(holdsConversation(path), true);
    rmSync(path);
    assert.equal(holdsConversation(path), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("downloads in the @ list come newest first, without folders and unfinished downloads", async () => {
  const folder = mkdtempSync(join(tmpdir(), "handler-downloads-"));
  try {
    const later = Date.now() / 1000 + 60;
    for (const [index, name] of ["날씨 비교.xlsx", "녹음.m4a".normalize("NFD"), "큰파일.zip.crdownload", ".DS_Store"].entries()) {
      writeFileSync(join(folder, name), "x");
      utimesSync(join(folder, name), later + index, later + index);
    }
    mkdirSync(join(folder, "모음"));
    const names = async (query: string) => (await recentDownloads(folder, query)).map(({ path }) => path.slice(folder.length + 1));
    assert.deepEqual(await names(""), ["녹음.m4a", "날씨 비교.xlsx"]);
    assert.deepEqual(await names("녹"), ["녹음.m4a"]);
    assert.deepEqual(await recentDownloads(join(folder, "없음"), ""), []);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

interface Inside {
  handle(message: unknown): void;
  q: object | null;
  input: { push(message: unknown): void };
  initialized: boolean;
}

function limitedSession(team = false): { s: AgentPaneSession; inside: Inside; sent: string[]; hit: (kind: string, resetsAt: number) => void; end: (rest: object) => void } {
  const s = session(team);
  const inside = s as unknown as Inside;
  const sent: string[] = [];
  inside.q = {};
  inside.input = { push: (message) => sent.push(JSON.stringify((message as { message: { content: string } }).message.content)) };
  inside.initialized = true;
  const end = (rest: object) => inside.handle({ type: "result", subtype: "success", total_cost_usd: 0, modelUsage: {}, ...rest });
  const hit = (rateLimitType: string, resetsAt: number) => {
    inside.handle({ type: "assistant", uuid: "limit", parent_tool_use_id: null, error: "rate_limit", api_error: "usage_limit_reached", api_error_params: { rate_limit_info: { status: "rejected", rateLimitType, resetsAt } }, message: { model: "<synthetic>", content: [{ type: "text", text: "limit" }] } });
    end({ is_error: true, api_error: "usage_limit_reached" });
  };
  return { s, inside, sent, hit, end };
}

test("only a turn that ended with the usage limit counts as stopped by a limit", () => {
  const { s, inside, hit, end } = limitedSession();
  inside.handle({ type: "rate_limit_event", rate_limit_info: { status: "rejected", isUsingOverage: false } });
  inside.handle({ type: "assistant", uuid: "a", parent_tool_use_id: null, error: "rate_limit", message: { model: "<synthetic>", content: [{ type: "text", text: "You've hit your 5-hour limit" }] } });
  end({ is_error: true, api_error_status: 429 });
  assert.equal(s.state().limit, null);
  hit("seven_day", 1000);
  assert.deepEqual(s.state().limit, { kind: "seven_day", resets_at: 1000, resume: false });
  end({ is_error: true, subtype: "error_during_execution" });
  assert.equal(s.state().limit?.kind, "seven_day");
  end({ is_error: false });
  assert.equal(s.state().limit, null);
});

test("only the chosen session continues once after the reset, and it stops without a plan if it is limited again", async () => {
  const { s, sent, hit } = limitedSession();
  hit("five_hour", 1000);
  assert.equal(s.limitDue(2_000_000), false);
  s.setLimitResume(true);
  assert.equal(s.limitDue(1_000_000), false);
  assert.equal(s.limitDue(1_030_000), true);
  let saved: unknown = "저장 전";
  await s.continueAfterLimit(async () => {
    saved = s.savedLimit;
    return true;
  });
  assert.equal(saved, null);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /Handler 자동 메시지/);
  assert.equal(s.limitDue(2_000_000), false);
  hit("five_hour", 1000);
  assert.equal(s.state().limit?.resume, false);
  assert.equal(s.limitDue(2_000_000), false);
});

test("nothing is sent while the daemon is being handed over, and the plan stays", async () => {
  const { s, sent, hit } = limitedSession();
  hit("five_hour", 1000);
  s.setLimitResume(true);
  await s.continueAfterLimit(async () => false);
  assert.deepEqual([sent.length, s.savedLimit?.resume], [0, true]);
});

test("a message from a person cancels the plan, and an automatic one keeps it", () => {
  const { s, hit } = limitedSession();
  hit("five_hour", 1000);
  s.setLimitResume(true);
  s.send("옆 대화", []);
  assert.equal(s.savedLimit?.resume, true);
  hit("five_hour", 1000);
  assert.equal(s.state().limit?.resume, true);
  s.setLimitResume(false);
  assert.equal(s.limitDue(2_000_000), false);
  s.setLimitResume(true);
  s.send("내가 친 말", [], null, "todo", true);
  assert.equal(s.savedLimit, null);
});

const LATER = Math.floor(Date.now() / 1000) + 3600;
const said = (text: string, kind: string) => ({ type: "user", uuid: `u-${text}`, parent_tool_use_id: null, origin: { kind }, message: { role: "user", content: text } });
const answer = (text: string) => ({ type: "assistant", uuid: `a-${text}`, parent_tool_use_id: null, message: { content: [{ type: "text", text }] } });

test("the lead and members of a workspace continue by themselves after the 5-hour limit, but not after a weekly limit or a time already past", () => {
  const resumed = (team: boolean, kind: string, at: number) => {
    const { s, hit } = limitedSession(team);
    hit(kind, at);
    return s.savedLimit?.resume;
  };
  assert.equal(resumed(true, "five_hour", LATER), true);
  assert.equal(resumed(false, "five_hour", LATER), false);
  assert.equal(resumed(true, "seven_day", LATER), false);
  assert.equal(resumed(true, "five_hour", 1000), false);
  const { s, hit } = limitedSession(true);
  hit("five_hour", LATER);
  s.setLimitResume(false);
  hit("five_hour", LATER);
  assert.equal(s.savedLimit?.resume, false);
  s.setLimitResume(true);
  hit("seven_day", LATER + 9);
  assert.equal(s.savedLimit?.resume, false);
});

test("a conversation that waits for an answer or was stopped by a person doesn't continue, even if an automatic message hits the limit", () => {
  const after = (...messages: object[]) => {
    const { s, inside, hit, end } = limitedSession(true);
    for (const message of messages) inside.handle(message);
    end({ is_error: false });
    inside.handle(said("<task-notification>새 소식</task-notification>", "task-notification"));
    hit("five_hour", LATER);
    return s.savedLimit?.resume;
  };
  assert.equal(after(said("고쳐 줘", "human"), answer("고쳤습니다.")), true);
  assert.equal(after(said("고쳐 줘", "human"), answer("어느 쪽으로 고칠까요?")), false);
  assert.equal(after(said("고쳐 줘", "human"), said("[Request interrupted by user]", "human")), false);
  assert.equal(after(said("고쳐 줘", "human"), said("[Request interrupted by user]", "human"), said("다시 해", "human"), answer("했습니다.")), true);
});

test("if a person stops the turn after the limit, it doesn't continue", async () => {
  const { s, inside, hit } = limitedSession(true);
  hit("five_hour", LATER);
  assert.equal(s.savedLimit?.resume, true);
  inside.q = { interrupt: async () => undefined };
  s.send("[옆 대화] 확인", []);
  await s.interrupt();
  assert.equal(s.savedLimit?.resume, false);
});

test("interrupted work continues even if an automatic message was answered first after the reset", async () => {
  const { s, sent, hit, end } = limitedSession(true);
  hit("five_hour", LATER);
  s.send("[옆 대화] 확인", []);
  end({ is_error: false });
  assert.equal(s.limitDue(Date.now() + 31_000), true);
  await s.continueAfterLimit(async () => true);
  assert.match(sent.at(-1)!, /Handler 자동 메시지/);
  end({ is_error: false });
  assert.equal(s.savedLimit, null);
});

test("if it asks a person while answering an automatic message after the limit, it doesn't continue", () => {
  const { s, inside, hit, end } = limitedSession(true);
  inside.handle(said("고쳐 줘", "human"));
  hit("five_hour", LATER);
  assert.equal(s.savedLimit?.resume, true);
  s.send("[옆 대화] 확인", []);
  inside.handle(answer("어느 쪽으로 고칠까요?"));
  end({ is_error: false });
  assert.equal(s.savedLimit, null);
});

test("when a turn ends, it keeps whether it failed and whether a typed message started it", () => {
  const { s, inside, end } = limitedSession();
  s.send("고쳐 줘", [], null, null, true);
  end({ is_error: false });
  assert.deepEqual(s.end, { failed: false, typed: true });
  s.send("[옆 대화] 확인", [], null);
  assert.equal(s.end, null);
  end({ is_error: true });
  assert.deepEqual(s.end, { failed: true, typed: false });
  s.send("이어서", [], null);
  end({ is_error: true, subtype: "error_during_execution", terminal_reason: "aborted_tools" });
  assert.deepEqual(s.end, { failed: false, typed: false });
  s.send("이어서", [], null);
  inside.handle({ type: "system", subtype: "session_state_changed", state: "idle" });
  end({ is_error: false });
  assert.deepEqual(s.end, { failed: false, typed: false });
});

test("only a pane stopped by a limit says it has work left, not one set not to continue or stopped by a person", async () => {
  const { s, hit } = limitedSession(true);
  const unfinished = (session = s) => session.state().limit?.unfinished ?? false;
  assert.equal(unfinished(), false);
  hit("seven_day", LATER);
  assert.equal(unfinished(), true);
  assert.equal(s.readyToContinue, true);
  s.setLimitResume(false);
  assert.equal(unfinished(), false);
  s.setLimitResume(true);
  assert.equal(unfinished(), true);
  await s.setProfile(null);
  assert.equal(s.launch.profileFixed, true);

  const off = limitedSession(false);
  off.hit("five_hour", LATER);
  assert.equal(unfinished(off.s), false);

  const asked = limitedSession(true);
  asked.s.messages.push({ seq: 1, message: { type: "user", uuid: "stop", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } } });
  asked.hit("five_hour", LATER);
  assert.equal(unfinished(asked.s), false);
});
