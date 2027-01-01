import assert from "node:assert/strict";
import { test } from "node:test";
import { setTalkPatterns, type AgentUiRequest } from "@handler/shared";
import { gist, HelperTracker, questionOf, QUIET_MS, StuckTracker } from "./activity.js";

setTalkPatterns([{ waiting: "[^\\s;&|]*news-watch --follow\\b", watching: "[가-힣]는 감시(?=$|\\s)", routine: "소식.*다시 켰|새 소식은 없" }]);

const request = (patch: Partial<AgentUiRequest>): AgentUiRequest => ({
  id: "r1", kind: "permission", payload: null, tool_name: "Bash", tool_use_id: null, input: {}, title: null, display_name: null, description: null, decision_reason: null, blocked_path: null, suggestions: [], default_to_no: false, no_always: false, agent_id: null, ...patch,
});
const toolUse = (command: string, parent: string | null = null) => ({ type: "assistant", parent_tool_use_id: parent, message: { content: [{ type: "tool_use", name: "Bash", input: { command } }] } });

test("gist drops code, images and link targets and cuts at 140 characters", () => {
  assert.equal(gist("## 끝\n```sh\nls\n```\n![그림](a.png) [문서](https://x.y) **확인**"), "끝 문서 확인");
  assert.equal(gist("가".repeat(200))!.length, 140);
  assert.equal(gist("```\ncode\n```"), null);
  assert.equal(gist("~/.claude/my_file.md 를 읽는다"), "~/.claude/my_file.md 를 읽는다");
});

test("gist leaves out tables, list marks, result paths and talk about the inbox", () => {
  assert.equal(gist("세 가지를 고쳤습니다.\n\n| 파일 | 줄 |\n| --- | --- |\n| a.ts | 3 |\n\n- 첫째\n2. 둘째\n[결과] /tmp/r.md"), "세 가지를 고쳤습니다. 첫째 둘째");
  assert.equal(gist("[결과] /tmp/r.md"), null);
  assert.equal(gist("새 소식은 없습니다. 소식 알림을 다시 켰습니다."), null);
  assert.equal(gist("소식 알림을 다시 켰습니다. 날씨 표를 그리고 있습니다."), "날씨 표를 그리고 있습니다.");
  assert.equal(gist("소식 화면의 글자를 키웠습니다."), "소식 화면의 글자를 키웠습니다.");
});

test("a question request gives its first question, a permission its title", () => {
  assert.equal(questionOf(request({ tool_name: "AskUserQuestion", input: { questions: [{ question: "어느 쪽?" }] }, title: "t" })), "어느 쪽?");
  assert.equal(questionOf(request({ title: "Claude wants to run ls" })), "Claude wants to run ls");
  assert.equal(questionOf(request({ tool_name: "Read", description: "~/a.md" })), "Read · ~/a.md");
});

test("helpers follow their task and leave when the next user turn begins", () => {
  const helpers = new HelperTracker();
  helpers.handle({ subtype: "task_started", task_id: "a1", description: "조사", subagent_type: "Explore", task_type: "local_agent" });
  helpers.handle({ subtype: "task_started", task_id: "b1", description: "ls", task_type: "local_bash" });
  assert.deepEqual(helpers.list([]), [{ id: "a1", name: "조사", kind: "Explore", status: "working", background: false }]);
  assert.equal(helpers.list([request({ agent_id: "a1" })])[0]!.status, "blocked");
  helpers.handle({ subtype: "background_tasks_changed", tasks: [{ task_id: "b1", task_type: "local_bash", description: "ls" }] });
  assert.equal(helpers.list([]).length, 2);
  helpers.handle({ subtype: "task_notification", task_id: "a1", status: "failed" });
  assert.equal(helpers.list([])[0]!.status, "error");
  helpers.dropFinished();
  assert.deepEqual(helpers.list([]).map((helper) => helper.id), ["b1"]);
});

test("background work leaves out the inbox wait by its command, not its description", () => {
  const commands: Record<string, string> = { t1: "~/bin/news-watch --follow", t2: "gh run watch 1 --exit-status" };
  const helpers = new HelperTracker((toolUseId) => ({ name: "Bash", command: commands[toolUseId ?? ""] ?? null, prompt: null, at: null }));
  helpers.handle({ subtype: "task_started", task_id: "b1", tool_use_id: "t1", description: "새 소식 받기", task_type: "local_bash", is_backgrounded: true });
  assert.deepEqual(helpers.work(), []);
  helpers.handle({ subtype: "task_started", task_id: "b2", tool_use_id: "t2", description: "CI 보기", task_type: "local_bash", is_backgrounded: true });
  assert.deepEqual(helpers.work(), [{ name: "CI 보기", kind: "shell" }]);
  assert.deepEqual(helpers.list([]).map((helper) => helper.id), ["b2"]);
  assert.deepEqual(helpers.view([]).map((task) => task.id), ["b2"]);
  const next = new HelperTracker();
  next.restore(helpers.saved(), []);
  assert.deepEqual(next.work(), [{ name: "CI 보기", kind: "shell" }]);
  next.handle({ subtype: "background_tasks_changed", tasks: [{ task_id: "b1", task_type: "local_bash", description: "새 소식 받기" }] });
  assert.deepEqual(next.work(), []);
});

test("a standing watch stays in the task view but is not work", () => {
  const commands: Record<string, string> = { t1: "caffeinate -d -t 7200", t2: "python3 rain-alert.py", t3: "gh run watch 1 --exit-status", t4: "caffeinate -i npm test" };
  const helpers = new HelperTracker((toolUseId) => ({ name: "Bash", command: commands[toolUseId ?? ""] ?? null, prompt: null, at: null }));
  const names: Record<string, string> = { t1: "2시간 동안 화면 켜 두기", t2: "비가 오면 알리는 감시", t3: "배포가 끝날 때까지 감시", t4: "시험" };
  for (const [id, name] of Object.entries(names)) helpers.handle({ subtype: "task_started", task_id: id, tool_use_id: id, description: name, task_type: "local_bash", is_backgrounded: true });
  assert.deepEqual(helpers.work().map((item) => item.name), ["배포가 끝날 때까지 감시", "시험"]);
  assert.equal(helpers.view([]).length, 4);
});

test("the task view keeps the command, progress, exit code and what an agent wrote last", () => {
  const helpers = new HelperTracker((toolUseId) => (toolUseId === "t1" ? { name: "Bash", command: "npm test", prompt: null, at: "2026-12-24T04:00:00.000Z" } : null));
  helpers.handle({ subtype: "task_started", task_id: "b1", tool_use_id: "t1", description: "시험", task_type: "local_bash", is_backgrounded: true });
  helpers.handle({ subtype: "task_started", task_id: "a1", tool_use_id: "t2", description: "조사", subagent_type: "Explore", task_type: "local_agent", prompt: "찾아줘" });
  helpers.follow({ type: "assistant", parent_tool_use_id: "t2", message: { content: [{ type: "text", text: "읽는다" }, { type: "tool_use", name: "Read", input: { file_path: "/a.ts" } }] } });
  helpers.handle({ subtype: "task_progress", task_id: "a1", description: "조사", usage: { tool_uses: 3 }, last_tool_name: "Read" });
  helpers.handle({ subtype: "task_notification", task_id: "b1", status: "failed", summary: 'Background command "시험" failed with exit code 2' });
  helpers.dropFinished();
  const [shell, agent] = helpers.view([]);
  assert.deepEqual([shell!.command, shell!.status, shell!.exit_code, shell!.started_at, shell!.can_stop], ["npm test", "error", 2, "2026-12-24T04:00:00.000Z", false]);
  assert.deepEqual([agent!.prompt, agent!.tool, agent!.target, agent!.tool_uses, agent!.text, agent!.can_stop], ["찾아줘", "Read", "/a.ts", 3, "읽는다", true]);
  assert.deepEqual(helpers.list([]).map((helper) => helper.id), ["a1"]);
});

test("five equal tool calls in a row are a repeat, counted per agent", () => {
  const stuck = new StuckTracker();
  for (let i = 0; i < 4; i += 1) stuck.handle(toolUse("ls"));
  stuck.handle(toolUse("ls", "sub"));
  assert.equal(stuck.current(), null);
  stuck.handle(toolUse("ls"));
  assert.deepEqual(stuck.current(), { kind: "repeat", tool: "Bash", count: 5, since: null });
  stuck.handle(toolUse("pwd"));
  assert.equal(stuck.current(), null);
});

test("thirty minutes without a message is quiet", () => {
  const stuck = new StuckTracker();
  stuck.handle(toolUse("ls"), 1000);
  assert.equal(stuck.current(1000 + QUIET_MS - 1), null);
  assert.equal(stuck.current(1000 + QUIET_MS)!.kind, "quiet");
});

test("a background command keeps what it runs when its call is no longer in the talk after an update", () => {
  const command = "~/bin/news-watch --follow";
  const started = { subtype: "task_started", task_id: "b1", task_type: "local_bash", description: "새 소식 받기", tool_use_id: "t1", is_backgrounded: true };
  const before = new HelperTracker(() => ({ name: "Bash", command, prompt: null, at: "2026-12-25T06:20:15.000Z" }));
  before.handle(started);
  const after = new HelperTracker();
  after.restore(before.saved(), []);
  after.handle({ subtype: "background_tasks_changed", tasks: [] });
  after.handle(started);
  assert.deepEqual(after.work(), []);
  assert.equal(after.saved()[0]!.command, command);
  assert.equal(after.saved()[0]!.started_at, "2026-12-25T06:20:15.000Z");
});
