import { NO_FEATURES } from "@handler/shared";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentRunState } from "../../state.js";
import { providerOf } from "./catalog.js";
import { ProviderSession, type ProviderLaunch } from "./session.js";

type Json = Record<string, any>;

const FAKES = fileURLToPath(new URL("./fake/", import.meta.url));

interface Setup {
  session: ProviderSession;
  dir: string;
  env: Record<string, string>;
  open: ProviderSession[];
}

function setup(t: TestContext, agent: string, fake: string, extra: Record<string, string> = {}, launch: Partial<ProviderLaunch> = {}, before?: Setup, interrupted: AgentRunState | null = null): Setup {
  const dir = before?.dir ?? realpathSync(mkdtempSync(join(tmpdir(), "handler-provider-")));
  process.env.HANDLER_CONFIG_DIR ??= join(dir, "config");
  const env = { PATH: process.env.PATH!, HOME: dir, FAKE_AGENT_HOME: dir, ...extra };
  const provider = { ...providerOf(agent)!, args: [join(FAKES, `${fake}.js`)] };
  const session = new ProviderSession("w1:p1", {
    provider,
    program: () => process.execPath,
    cwd: dir,
    env,
    launch: { model: null, effort: null, mode: null, resume: null, prompt: null, promptTyped: false, ...launch },
    interrupted,
    workspaceId: () => "w1",
  });
  const open = before?.open ?? [];
  open.push(session);
  t.after(async () => {
    for (const each of open) each.close();
    if (!before) await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });
  return { session, dir, env, open };
}

async function until(check: () => unknown, what: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`기다렸지만 되지 않았다: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const idle = (session: ProviderSession): Promise<void> => until(() => session.status === "idle" && session.state().queued.length === 0, "쉬는 상태");
const blocks = (session: ProviderSession, type: string): Json[] => session.messages.flatMap(({ message }) => ((message as Json).message?.content ?? []) as Json[]).filter((block) => block?.type === type);
const answers = (session: ProviderSession): string => session.messages.filter(({ message }) => (message as Json).type === "assistant").flatMap(({ message }) => ((message as Json).message.content as Json[]).filter((block) => block.type === "text").map((block) => block.text)).join("\n");
const patches = (session: ProviderSession): Json[] => session.messages.flatMap(({ message }) => (message as Json).tool_use_result?.structuredPatch ?? []);
const last = (session: ProviderSession, type: string): Json => session.messages.findLast(({ message }) => (message as Json).type === type)!.message as Json;

async function say(session: ProviderSession, text: string): Promise<void> {
  session.send(text, [], null, null, true);
  await until(() => session.status === "working" || session.status === "blocked", "일하는 상태");
}

for (const [agent, fake] of [["codex", "codex"], ["gemini", "acp"], ["pi", "pi"]] as const) {
  test(`${agent}: an answer streams in and the status changes`, async (t) => {
    const { session } = setup(t, agent, fake);
    const states: string[] = [];
    const deltas: string[] = [];
    session.on("state", ({ status }) => states.at(-1) !== status && states.push(status));
    session.on("message", ({ message }) => {
      const { event } = message as Json;
      if (event?.type === "content_block_delta") deltas.push(event.delta.text ?? "");
    });
    await session.start();
    await say(session, "hello there");
    await idle(session);
    assert.deepEqual(states, ["starting", "idle", "working", "idle"]);
    assert.ok(deltas.length > 2);
    assert.equal(deltas.join(""), answers(session));
    assert.match(answers(session), /hello there/);
    assert.equal(last(session, "result").subtype, "success");
    assert.equal(session.title, "hello there");
    assert.equal(session.end?.typed, true);
  });

  test(`${agent}: stopping ends the turn as interrupted and takes the next message`, async (t) => {
    const { session } = setup(t, agent, fake);
    await session.start();
    await say(session, "slow one");
    await session.interrupt();
    await idle(session);
    assert.equal(last(session, "result").terminal_reason, "aborted_streaming");
    await say(session, "next");
    await idle(session);
    assert.match(answers(session), /next/);
  });

  test(`${agent}: closing and reopening shows the earlier conversation and continues it`, async (t) => {
    const first = setup(t, agent, fake);
    await first.session.start();
    assert.equal(first.session.resumable, null);
    await say(first.session, "remember me");
    await idle(first.session);
    const id = first.session.resumable;
    assert.ok(id);
    first.session.close();
    const { session } = setup(t, agent, fake, {}, { resume: id }, first);
    assert.equal(session.resumable, id);
    await session.start();
    assert.equal(session.sessionId, id);
    assert.match(answers(session), /remember me/);
    assert.equal(session.title, "remember me");
    assert.deepEqual((await session.inputHistory(5)).map((entry) => entry.display), ["remember me"]);
    assert.equal(blocks(session, "text").length, 1);
    await say(session, "and again");
    await idle(session);
    assert.match(answers(session), /and again/);
  });

  test(`${agent}: editing a file shows the changed lines`, async (t) => {
    const { session, dir } = setup(t, agent, fake);
    writeFileSync(join(dir, "note.txt"), "first\nsecond\n");
    await session.start();
    await say(session, "edit it");
    if (agent !== "pi") {
      await until(() => session.status === "blocked", "승인 카드");
      const [request] = session.requests();
      assert.equal(readFileSync(join(dir, "note.txt"), "utf8"), "first\nsecond\n");
      assert.deepEqual((request!.input.changes as Json[])[0]!.hunks[0].lines, [" first", "-second", "+changed"]);
      session.respond(request!.id, { behavior: "allow" }, "ui");
    }
    await idle(session);
    assert.equal(readFileSync(join(dir, "note.txt"), "utf8"), "first\nchanged\n");
    const lines = patches(session).flatMap((hunk) => hunk.lines as string[]);
    assert.ok(lines.includes("-second") && lines.includes("+changed"));
    assert.equal(blocks(session, "tool_use").filter((block) => block.name === "Edit").length, 1);
  });
}

for (const [agent, fake] of [["codex", "codex"], ["gemini", "acp"], ["pi", "pi"]] as const) {
  test(`${agent}: a message of an unknown shape is reported once and the answer continues`, async (t) => {
    const { session } = setup(t, agent, fake);
    await session.start();
    await say(session, "odd one");
    await idle(session);
    const told = session.messages.filter(({ message }) => /메시지 하나를 읽지 못했습니다/.test(String((message as Json).content)));
    assert.equal(told.length, 1);
    assert.match(answers(session), /odd one/);
    await say(session, "next");
    await idle(session);
    assert.match(answers(session), /next/);
  });
}

for (const [agent, fake] of [["codex", "codex"], ["gemini", "acp"]] as const) {
  test(`${agent}: refusing leaves the file unchanged`, async (t) => {
    const { session, dir } = setup(t, agent, fake);
    writeFileSync(join(dir, "note.txt"), "first\nsecond\n");
    await session.start();
    await say(session, "edit it");
    await until(() => session.status === "blocked", "승인 카드");
    session.respond(session.requests()[0]!.id, { behavior: "deny" }, "ui");
    await idle(session);
    assert.equal(readFileSync(join(dir, "note.txt"), "utf8"), "first\nsecond\n");
    assert.equal(patches(session).length, 0);
    assert.equal(blocks(session, "tool_result").at(-1)!.is_error, true);
  });

  test(`${agent}: stopping while it asks removes the card`, async (t) => {
    const { session } = setup(t, agent, fake);
    await session.start();
    await say(session, "edit it");
    await until(() => session.status === "blocked", "승인 카드");
    await session.interrupt();
    await idle(session);
    assert.equal(session.requests().length, 0);
  });

  test(`${agent}: the plan and thinking are shown`, async (t) => {
    const { session } = setup(t, agent, fake);
    await session.start();
    await say(session, "think and plan");
    await idle(session);
    assert.equal(blocks(session, "thinking")[0]!.thinking, "Weighing the options");
    assert.deepEqual(session.work().plan.map(({ text, status }) => [text, status]), [["Read the file", "completed"], ["Change the line", "in_progress"]]);
  });

  test(`${agent}: a saved conversation is chosen and opened`, async (t) => {
    const { session } = setup(t, agent, fake);
    await session.start();
    await say(session, "first talk");
    await idle(session);
    const id = session.sessionId!;
    await say(session, "/clear");
    await idle(session);
    assert.notEqual(session.sessionId, id);
    assert.equal(answers(session), "");
    const saved = (await session.sessions()) as Json[];
    assert.deepEqual(saved.map((item) => item.sessionId), [id]);
    await session.resumeSession(id);
    assert.match(answers(session), /first talk/);
  });
}

test("codex: it asks before running a command and shows the result", async (t) => {
  const { session } = setup(t, "codex", "codex");
  await session.start();
  await say(session, "run it");
  await until(() => session.status === "blocked", "승인 카드");
  const [request] = session.requests();
  assert.equal(request!.tool_name, "Bash");
  assert.equal(request!.input.command, "echo ran");
  assert.deepEqual(request!.choices.map((choice) => choice.kind), ["allow", "allow_always", "deny", "stop"]);
  assert.match(session.read("visible", null, "text").text, /❯ 1\. 허용/);
  session.typeText("\r");
  await idle(session);
  assert.equal(blocks(session, "tool_result")[0]!.content[0].text, "ran\n");
});

test("codex: refusing and stopping ends the answer", async (t) => {
  const { session } = setup(t, "codex", "codex");
  await session.start();
  await say(session, "run it");
  await until(() => session.status === "blocked", "승인 카드");
  session.respond(session.requests()[0]!.id, { behavior: "deny", choice: "cancel" }, "ui");
  await idle(session);
  assert.equal(last(session, "result").terminal_reason, "aborted_streaming");
});

test("codex: choosing a mode that doesn't ask takes effect right away", async (t) => {
  const { session } = setup(t, "codex", "codex");
  await session.start();
  assert.equal(session.mode, "ask");
  await session.setPermissionMode("full");
  await say(session, "run it");
  await idle(session);
  assert.equal(blocks(session, "tool_result")[0]!.is_error, false);
  await assert.rejects(session.setPermissionMode("bypassPermissions"));
});

test("codex: a stricter mode chosen during an answer leaves that answer alone and asks from the next one", async (t) => {
  const { session } = setup(t, "codex", "codex");
  await session.start();
  assert.equal(session.state().turn_mode, null);
  await session.setPermissionMode("full");
  await say(session, "slow one");
  await new Promise((resolve) => setTimeout(resolve, 60));
  await session.setPermissionMode("ask");
  assert.deepEqual([session.state().permission_mode, session.state().turn_mode], ["ask", "full"]);
  session.send("run it", [], null, null, true);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(session.state().queued.length, 1);
  assert.equal(session.status, "working");
  await session.interrupt();
  await until(() => session.status === "blocked", "승인 카드");
  assert.equal(session.requests()[0]!.input.command, "echo ran");
  assert.equal(session.state().turn_mode, null);
  session.respond(session.requests()[0]!.id, { behavior: "deny", choice: "decline" }, "ui");
  await idle(session);
  assert.doesNotMatch(answers(session), /Also: run it/);
});

test("codex: undoing a mode change during an answer lets messages join that answer", async (t) => {
  const { session } = setup(t, "codex", "codex");
  await session.start();
  await say(session, "slow one");
  await new Promise((resolve) => setTimeout(resolve, 60));
  await session.setPermissionMode("full");
  await session.setPermissionMode("ask");
  assert.equal(session.state().turn_mode, null);
  session.send("one more thing", [], null, null, true);
  await idle(session);
  assert.match(answers(session), /Also: one more thing/);
});

test("gemini: a command sent in parts and unknown values all go on the approval card", async (t) => {
  const { session } = setup(t, "gemini", "acp");
  await session.start();
  await say(session, "split it");
  await until(() => session.status === "blocked", "승인 카드");
  const [request] = session.requests();
  assert.deepEqual(request!.input, { command: "bash -c 'rm -rf build'", cwd: "/tmp/place", received: { sandbox: false } });
  assert.equal(request!.description, "Clean the build");
  session.respond(request!.id, { behavior: "deny" }, "ui");
  await idle(session);
});

test("a pane without a run mode to choose says who decides approvals", async (t) => {
  const approval = async (agent: string, fake: string, extra: Record<string, string> = {}) => {
    const { session } = setup(t, agent, fake, extra);
    assert.equal(session.state().approval, null);
    await session.start();
    return session.state().approval;
  };
  assert.equal(await approval("pi", "pi"), "never");
  assert.equal(await approval("gemini", "acp", { FAKE_ACP: "no-modes" }), "own");
  assert.equal(await approval("gemini", "acp"), null);
  assert.equal(await approval("codex", "codex"), null);
});

test("codex: a question with choices is answered", async (t) => {
  const { session } = setup(t, "codex", "codex");
  await session.start();
  await say(session, "choose");
  await until(() => session.status === "blocked", "질문");
  const [request] = session.requests();
  session.respond(request!.id, { behavior: "allow", updatedInput: { ...request!.input, answers: { "Which color?": "Blue" } } }, "ui");
  await idle(session);
  assert.match(answers(session), /You chose Blue/);
});

test("codex: a message sent while it works joins the current answer", async (t) => {
  const { session } = setup(t, "codex", "codex");
  await session.start();
  await say(session, "slow one");
  await new Promise((resolve) => setTimeout(resolve, 60));
  session.send("one more thing", [], null, null, true);
  await idle(session);
  assert.match(answers(session), /Also: one more thing/);
  assert.equal(session.messages.filter(({ message }) => (message as Json).type === "result").length, 1);
});

test("codex: a message kept for later is sent after the answer ends", async (t) => {
  const { session } = setup(t, "codex", "codex");
  await session.start();
  await say(session, "hello");
  session.send("later one", [], "later", null, true);
  assert.equal(session.state().queued.length, 1);
  await idle(session);
  assert.match(answers(session), /Turn 2: later one/);
});

test("codex: sending now stops the current answer first", async (t) => {
  const { session } = setup(t, "codex", "codex");
  await session.start();
  await say(session, "slow one");
  await new Promise((resolve) => setTimeout(resolve, 60));
  session.send("urgent", [], "now", null, true);
  await idle(session);
  assert.match(answers(session), /Turn 2: urgent/);
});

test("codex: the model and thinking effort change, and the conversation is duplicated", async (t) => {
  const { session } = setup(t, "codex", "codex");
  await session.start();
  await until(() => session.state().efforts.length > 0, "모델 목록");
  const { models } = await session.commands();
  assert.deepEqual((models as Json[]).map((model) => model.value), ["fake-large", "fake-small"]);
  await session.setModel("fake-small");
  await session.setEffort("high");
  assert.deepEqual([session.model, session.effort], ["fake-small", "high"]);
  await assert.rejects(session.forkSession());
  await say(session, "hello");
  await idle(session);
  assert.notEqual(await session.forkSession(), session.sessionId);
});

test("codex: a failed answer shows the reason", async (t) => {
  const { session } = setup(t, "codex", "codex");
  await session.start();
  await say(session, "fail");
  await idle(session);
  assert.deepEqual(last(session, "result").errors, ["The model is overloaded"]);
  assert.equal(session.end?.failed, true);
});

test("codex: when signed out, it says what to do", async (t) => {
  const { session } = setup(t, "codex", "codex", { FAKE_LOGGED_OUT: "1" });
  await assert.rejects(session.start(), /codex login/);
  assert.equal(session.status, "exited");
  await session.commands();
  await assert.rejects(session.sessions());
  assert.equal(session.status, "exited");
});

test("gemini: choosing a way to sign in continues opening", async (t) => {
  const { session } = setup(t, "gemini", "acp", { FAKE_ACP: "login" });
  const started = session.start();
  await until(() => session.status === "blocked", "로그인 카드");
  assert.deepEqual(session.requests()[0]!.choices.map((choice) => choice.id), ["browser", ""]);
  session.respond(session.requests()[0]!.id, { choice: "browser" }, "ui");
  await started;
  assert.equal(session.status, "idle");
});

test("opencode: when it can only sign in from a terminal, the command is shown", async (t) => {
  const { session } = setup(t, "opencode", "acp", { FAKE_ACP: "login,terminal-login" });
  await assert.rejects(session.start(), /--login 을 실행/);
});

test("gemini: the model is changed the new way and the old way", async (t) => {
  for (const kind of ["", "old-models"]) {
    const { session } = setup(t, "gemini", "acp", { FAKE_ACP: kind });
    await session.start();
    assert.equal(session.model, "fast");
    await session.setModel("deep");
    await session.setPermissionMode("auto");
    await say(session, "edit");
    await idle(session);
    assert.match(answers(session), /Echo \(deep\)/);
    assert.equal(session.mode, "auto");
  }
});

test("gemini: a form is answered and a picture is sent", async (t) => {
  const { session } = setup(t, "gemini", "acp");
  await session.start();
  session.send("form", [{ media_type: "image/png", data: "AAAA" }]);
  await until(() => session.status === "blocked", "폼");
  session.respond(session.requests()[0]!.id, { action: "accept", content: { name: "Ada" } }, "ui");
  await idle(session);
  assert.match(answers(session), /Form: accept Ada/);
  assert.match(answers(session), /1 image/);
});

test("mastracode: an agent that can't resume leaves no session to resume", async (t) => {
  const { session } = setup(t, "mastracode", "acp", { FAKE_ACP: "no-load,no-image" });
  await session.start();
  assert.deepEqual(session.features, { ...NO_FEATURES, files: true, blankStart: true });
  await say(session, "hello");
  await idle(session);
  assert.equal(session.resumable, null);
  assert.throws(() => session.send("x", [{ media_type: "image/png", data: "AAAA" }]), /그림/);
});

test("gemini: a sudden exit shows the reason, and the next message resumes", async (t) => {
  const { session } = setup(t, "gemini", "acp");
  await session.start();
  await say(session, "hello");
  await idle(session);
  await say(session, "crash");
  await until(() => session.status === "exited", "꺼짐");
  assert.match(session.error ?? "", /exit code 3/);
  session.send("back again", [], null, null, true);
  await until(() => session.status === "idle" && /back again/.test(answers(session)), "이어서 답함");
  assert.equal(answers(session).match(/hello/g)!.length, 1);
});

test("pi: when an extension asks, the choice is returned", async (t) => {
  const { session } = setup(t, "pi", "pi");
  await session.start();
  await say(session, "ask");
  await until(() => session.status === "blocked", "질문");
  assert.deepEqual(session.requests()[0]!.choices.map((choice) => choice.name), ["Allow", "Block", "취소"]);
  session.respond(session.requests()[0]!.id, { choice: "0" }, "ui");
  await idle(session);
  assert.match(answers(session), /Picked Allow/);
});

test("to-dos are sent in order", async (t) => {
  const { session } = setup(t, "gemini", "acp");
  await session.start();
  session.changeTodos({ add: "first job" });
  session.changeTodos({ add: "second job" });
  session.changeTodos({ auto: true });
  await until(() => session.todoView().items.every((item) => item.status !== "todo") && session.status === "idle", "할 일");
  assert.match(answers(session), /first job[\s\S]*second job/);
});

test("the result of a command run by hand goes with the next message", async (t) => {
  const { session } = setup(t, "gemini", "acp");
  await session.start();
  session.send("!echo from-shell", []);
  await until(() => session.background().length === 0 && session.messages.length >= 2, "명령");
  await say(session, "what was it");
  await idle(session);
  assert.match(answers(session), /from-shell[\s\S]*what was it/);
  await session.resumeSession(session.sessionId!);
  assert.equal(session.title, "what was it");
});

test("an agent that isn't installed gives the address of its guide", async (t) => {
  const { session } = setup(t, "kimi", "acp");
  (session as unknown as { config: { program: () => string | null } }).config.program = () => null;
  await assert.rejects(session.start(), /moonshotai\.github\.io/);
});


test("messages that weren't sent stay even if the agent can't start after a restart", async (t) => {
  const interrupted: AgentRunState = { stopped: false, turn: true, tasks: [], queued: [{ uuid: "q1", text: "keep this", images: [], typed: true }] };
  for (const extra of [{ FAKE_LOGGED_OUT: "1" }, {}] as Record<string, string>[]) {
    const { session } = setup(t, "codex", "codex", extra, {}, undefined, structuredClone(interrupted));
    await session.start().catch(() => undefined);
    assert.equal(session.openingDraft, "keep this");
    assert.equal(session.draft, "keep this");
    assert.equal(session.state().queued.length, 0);
  }
});
