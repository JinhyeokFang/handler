import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defaultConfig } from "@handler/shared";
import { Drafts } from "../drafts.js";
import { Grid } from "../grid.js";
import { press } from "../input.js";
import { Theme } from "../theme.js";
import { Talk } from "./talk.js";
import { TalkView } from "./view.js";

const path = () => join(mkdtempSync(join(tmpdir(), "view-")), "drafts.json");

async function open(items: unknown[] = [], drafts = new Drafts(path()), more: object = {}) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const state = { status: "idle", session_id: "s", cwd: "/work", next_cwd: null, account: "", model: null, effort: null, permission_mode: "default", queued: [], error: null, transcript_path: null, trust_required: false, helpers: [], background: [], remote: { status: "off" }, limit: null, ...more };
  const answer: Record<string, unknown> = { "agent.ui.history": { messages: items.map((message, seq) => ({ seq: seq + 1, message })), state, requests: [], work: { plan: [], tasks: [], todos: 0 }, opening_draft: null }, "agent.ui.earlier": { messages: [], sent: 0, before: null } };
  const talk = new Talk("w1:p1", async (method, params = {}) => {
    calls.push({ method, params });
    const given = answer[method];
    if (given instanceof Error) throw given;
    return (given ?? {}) as Record<string, unknown>;
  }, () => undefined);
  const copied: string[] = [];
  const view = new TalkView(talk, { narrow: () => false, back: () => undefined, pick: () => undefined, mcp: (args) => calls.push({ method: "mcp", params: { args } }), copy: (text) => copied.push(text), files: async () => [], changed: () => undefined, whenSeen: (run) => run(), drafts });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const draw = () => {
    const grid = new Grid(60, 20);
    view.draw(grid, { x: 0, y: 0, width: 60, height: 20 }, new Theme(defaultConfig()), true);
    return Array.from({ length: 20 }, (_, row) => grid.line(row)).join("\n");
  };
  return { view, talk, calls, draw, answer, state };
}

test("the daemon hears when a message is being written, also when it came from outside", async () => {
  const { view, calls } = await open();
  const heard = () => calls.filter(({ method }) => method === "agent.ui.typing").map(({ params }) => params.typing);
  view.key(press("a", {}, "a"));
  view.key(press("b", {}, "b"));
  assert.deepEqual(heard(), [true]);
  view.key(press("u", { ctrl: true }));
  assert.deepEqual(heard(), [true, false]);
  view.draft("from outside", false);
  view.draft("more", true);
  assert.equal(view.editor.text, "from outside\nmore");
  view.leave();
  assert.deepEqual(heard(), [true, false, true, false]);
});

test("an address cut by the edge of the screen is still found whole", async () => {
  const url = "https://example.com/a/very/long/path/that/wraps";
  const { view } = await open([{ type: "assistant", uuid: "u1", message: { id: "m1", content: [{ type: "text", text: `see ${url} now` }] } }]);
  const grid = new Grid(30, 14);
  view.draw(grid, { x: 0, y: 0, width: 30, height: 14 }, new Theme(defaultConfig()), true);
  const y = Array.from({ length: 14 }, (_, row) => grid.line(row)).findIndex((line) => line.includes("https"));
  assert.equal(view.linkAt(grid, grid.line(y).indexOf("https") + 3, y), url);
});

test("what was being written is there after the screen was cut off, and gone after it was sent", async () => {
  const file = path();
  const first = await open([], new Drafts(file));
  first.draw();
  for (const char of "half") first.view.key(press(char, {}, char));
  first.draw();
  await new Promise((resolve) => setTimeout(resolve, 400));
  const second = await open([], new Drafts(file));
  assert.match(second.draw(), /half/);
  second.view.key(press("enter"));
  second.draw();
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(new Drafts(file).get("s"), null);
});

test("another agent is only offered the commands it can do", async () => {
  const offered = async (more: object) => {
    const { view, draw } = await open([], undefined, { agent: "gemini", ...more });
    draw();
    view.key(press("/", {}, "/"));
    return draw();
  };
  const none = await offered({});
  for (const command of ["/model", "/effort", "/plan", "/resume"]) assert.ok(!none.includes(command), command);
  assert.match(await offered({ efforts: ["low"] }), /\/effort/);
});

test("a command typed to the end is the one that is sent", async () => {
  const { view, talk, calls, draw } = await open();
  talk.commands = ["review-pr", "review", "continue-work"].map((name) => ({ name, description: "", argumentHint: "" }));
  const sent = (text: string) => {
    calls.length = 0;
    for (const char of text) {
      view.key(press(char, {}, char));
      draw();
    }
    view.key(press("enter"));
    return calls.map(({ method, params }) => `${method} ${params.text ?? ""}`.trim());
  };
  assert.ok(sent("/review").some((each) => each.endsWith(" /review")), JSON.stringify(calls));
  assert.deepEqual(sent("/continue").filter((each) => each.includes("continue-work")), []);
  assert.ok(calls.some(({ method }) => method === "agent.ui.sessions"));
});

test("/mcp opens the MCP screen for Claude and is not offered to other agents", async () => {
  const claude = await open();
  claude.view.paste("/mc");
  assert.ok(claude.draw().includes("/mcp"));
  claude.view.paste("p reconnect all");
  claude.view.submit();
  assert.deepEqual(claude.calls.filter(({ method }) => method === "mcp" || method === "agent.ui.send"), [{ method: "mcp", params: { args: "reconnect all" } }]);
  const other = await open([], new Drafts(path()), { agent: "gemini" });
  other.view.paste("/mc");
  assert.ok(!other.draw().includes("/mcp "));
});

const narrow = (view: TalkView, height = 20) => {
  const grid = new Grid(40, height);
  view.draw(grid, { x: 0, y: 0, width: 40, height }, new Theme(defaultConfig()), true);
  return Array.from({ length: height }, (_, row) => grid.line(row));
};
const joined = (rows: string[]) => rows.join("").replace(/\s/g, "");

test("without the Agent SDK the whole reason is shown and it can be downloaded right there", async () => {
  const why = "Claude 대화를 여는 데 필요한 Agent SDK가 아직 없습니다. Anthropic이 npm에 올린 것을 받습니다.";
  const { view, talk, calls, answer, state } = await open([], undefined, { status: "exited", error: why, needs_sdk: true, trust_required: true });
  assert.ok(joined(narrow(view)).includes(why.replace(/\s/g, "")));
  assert.match(narrow(view).join("\n"), /1 Agent SDK 받기[^]*2 Anthropic 약관/);
  assert.doesNotMatch(narrow(view).join("\n"), /다시/);
  await new Promise((resolve) => setTimeout(resolve, 750));
  answer["claude_sdk.install"] = new Error("받지 못했습니다 (503)");
  view.key(press("1", {}, "1"));
  assert.match(narrow(view).join("\n"), /받는 중/);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.match(narrow(view).join("\n"), /\(503\)[^]*1 다시 받기/);
  answer["claude_sdk.install"] = {};
  view.key(press("1", {}, "1"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(calls.filter(({ method }) => method === "claude_sdk.install").length, 2);
  talk.event({ event: "agent_state", data: { type: "agent_state", pane_id: "w1:p1", state: { ...state, status: "idle", error: null, needs_sdk: false, trust_required: false } } } as never);
  assert.equal(talk.ask, null);
  assert.match(narrow(view).join("\n"), /할 일을 입력해 주세요/);
});

test("an error is readable to its end on a narrow screen", async () => {
  const words = Array.from({ length: 120 }, (_, index) => `e${index}`).join(" ");
  const { view, talk } = await open([], undefined, { error: words });
  const seen = new Set<string>();
  for (let step = 0; step < 12; step += 1) {
    for (const word of narrow(view, 14).join(" ").match(/\be\d+\b/g) ?? []) seen.add(word);
    view.scroll(4);
  }
  assert.equal(seen.size, 120);
  talk.tell(Array.from({ length: 20 }, (_, index) => `t${index}`).join(" "));
  assert.match(narrow(view).join("\n"), /t19\b/);
});
