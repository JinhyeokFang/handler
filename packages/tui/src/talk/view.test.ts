import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { defaultConfig } from "@handler/shared";
import { Drafts } from "../drafts.js";
import { Grid } from "../grid.js";
import { press } from "../input.js";
import { Theme } from "../theme.js";
import { Talk, type TalkLook } from "./talk.js";
import { TalkView } from "./view.js";

const path = () => join(mkdtempSync(join(tmpdir(), "view-")), "drafts.json");

async function open(items: unknown[] = [], drafts = new Drafts(path()), more: object = {}, look?: TalkLook) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const state = { status: "idle", session_id: "s", cwd: "/work", next_cwd: null, account: "", model: null, effort: null, permission_mode: "default", queued: [], error: null, transcript_path: null, trust_required: false, helpers: [], background: [], remote: { status: "off" }, limit: null, ...more };
  const answer: Record<string, unknown> = { "agent.ui.history": { messages: items.map((message, seq) => ({ seq: seq + 1, message })), state, requests: [], work: { plan: [], tasks: [], todos: 0 }, opening_draft: null }, "agent.ui.earlier": { messages: [], sent: 0, before: null } };
  const talk = new Talk("w1:p1", async (method, params = {}) => {
    calls.push({ method, params });
    const given = answer[method];
    if (given instanceof Error) throw given;
    return (given ?? {}) as Record<string, unknown>;
  }, () => undefined, undefined, look);
  const copied: string[] = [];
  const view = new TalkView(talk, { narrow: () => false, back: () => undefined, pick: () => undefined, mcp: (args) => calls.push({ method: "mcp", params: { args } }), copy: (text) => copied.push(text), files: async () => [], changed: () => undefined, whenSeen: (run) => run(), drafts });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const draw = () => {
    const grid = new Grid(60, 20);
    view.draw(grid, { x: 0, y: 0, width: 60, height: 20 }, new Theme(defaultConfig()), true);
    return Array.from({ length: 20 }, (_, row) => grid.line(row)).join("\n");
  };
  const grid = () => {
    const made = new Grid(60, 20);
    view.draw(made, { x: 0, y: 0, width: 60, height: 20 }, new Theme(defaultConfig()), true);
    return made;
  };
  return { view, talk, calls, draw, grid, answer, state };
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

const head = Buffer.alloc(40);
head.write("\x89PNG\r\n\x1a\n", 0, "latin1");
head.write("IHDR", 12, "latin1");
head.writeUInt32BE(200, 16);
head.writeUInt32BE(100, 20);
const PNG = head.toString("base64");
function quarters(width: number, height: number): string {
  const chunk = (name: string, body: Buffer) => {
    const named = Buffer.concat([Buffer.from(name, "latin1"), body]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(body.length);
    sum.writeUInt32BE(crc32(named));
    return Buffer.concat([size, named, sum]);
  };
  const about = Buffer.alloc(13);
  about.writeUInt32BE(width, 0);
  about.writeUInt32BE(height, 4);
  about.set([8, 2], 8);
  return Buffer.concat([head.subarray(0, 8), chunk("IHDR", about), chunk("IDAT", deflateSync(Buffer.alloc((width * 3 + 1) * height))), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}
const LOOK: TalkLook = { keeps: () => true, look: () => ({ cell: { width: 10, height: 20 }, light: false }) };
const TALK = [
  { type: "user", uuid: "u1", origin: { kind: "human" }, message: { content: [{ type: "text", text: "look" }, { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }] } },
  { type: "handler_image", uuid: "u2", source_path: "/work/shot.png" },
];

test("pictures of a conversation stand under what they belong to, and move with it", async () => {
  const { view, grid, answer, calls } = await open(TALK, undefined, {}, LOOK);
  answer["agent.ui.image"] = { media_type: "image/png", data: PNG };
  grid();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const shown = grid();
  const rows = Array.from({ length: 20 }, (_, y) => shown.line(y));
  const named = rows.findIndex((line) => line.includes("shot.png"));
  assert.equal(shown.pictures.length, 2);
  assert.deepEqual(shown.pictures.map(({ columns, rows: tall }) => [columns, tall]), [[20, 5], [20, 5]]);
  assert.equal(shown.pictures[0]!.y, rows.findIndex((line) => line.includes("그림 1개")) + 1);
  assert.equal(shown.pictures[1]!.y, named + 1);
  assert.deepEqual(calls.filter(({ method }) => method === "agent.ui.image").map(({ params }) => params.uuid), ["u2"]);
  view.editor.set("1\n2\n3\n4\n5\n6");
  grid();
  view.scroll(2);
  assert.equal(grid().pictures.length, 2);
});

test("where pictures can't be drawn, or one can't be read, its name is there", async () => {
  const plain = await open(TALK);
  assert.match(plain.draw(), /그림 1개/);
  assert.match(plain.draw(), /▣ shot\.png/);
  assert.equal(plain.grid().pictures.length, 0);
  const broken = await open(TALK.slice(1), undefined, {}, LOOK);
  broken.answer["agent.ui.image"] = { media_type: "image/svg+xml", data: Buffer.from("<svg/>").toString("base64") };
  broken.grid();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(broken.grid().pictures.length, 0);
  assert.match(broken.draw(), /▣ shot\.png/);
});

test("a pasted picture goes with the message, and comes back when it can't be sent", async () => {
  const { view, draw, calls, answer } = await open();
  view.attach({ media_type: "image/png", data: PNG });
  view.attach({ media_type: "image/png", data: "AAAA" });
  assert.match(draw(), /▣ 그림 1 ✕ {2}▣ 그림 2 ✕/);
  view.key(press("backspace"));
  assert.equal(view.attached.length, 1);
  view.submit();
  const sent = calls.find(({ method }) => method === "agent.ui.send");
  assert.deepEqual([sent?.params.text, sent?.params.images], ["", [{ media_type: "image/png", data: PNG }]]);
  assert.equal(view.attached.length, 0);
  answer["agent.ui.send"] = new Error("away");
  view.attach({ media_type: "image/png", data: PNG });
  view.editor.set("again");
  view.submit();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual([view.editor.text, view.attached.length], ["again", 1]);
});

test("/plan goes to the daemon together with its picture", async () => {
  const { view, calls } = await open();
  view.attach({ media_type: "image/png", data: PNG });
  view.editor.set("/plan like this picture");
  view.submit();
  const sent = calls.filter(({ method }) => method === "agent.ui.send").map(({ params }) => [params.text, (params.images as unknown[]).length]);
  assert.deepEqual([sent, view.attached.length], [[["/plan like this picture", 1]], 0]);
});

test("a message that couldn't be sent comes back above the next one, with its picture", async () => {
  const { view, answer } = await open();
  answer["agent.ui.send"] = new Error("away");
  view.attach({ media_type: "image/png", data: PNG });
  view.editor.set("first");
  view.submit();
  view.editor.set("second");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual([view.editor.text, view.attached.length], ["first\nsecond", 1]);
});

test("a picture that couldn't be asked for while the other computer was away comes after it is back", async () => {
  const { talk, grid, answer, calls } = await open(TALK.slice(1), undefined, {}, LOOK);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const asked = () => calls.filter(({ method }) => method === "agent.ui.image").length;
  answer["agent.ui.image"] = new Error("away");
  for (let turn = 0; turn < 4; turn += 1) {
    grid();
    await settle();
  }
  assert.deepEqual([asked(), grid().pictures.length], [1, 0]);
  answer["agent.ui.image"] = { media_type: "image/png", data: PNG };
  await talk.load();
  grid();
  await settle();
  assert.deepEqual([asked(), grid().pictures.length], [2, 1]);
});

test("a picture the terminal refused gives its place back and leaves its name", async () => {
  const { grid, draw, answer } = await open(TALK.slice(1), undefined, {}, LOOK);
  answer["agent.ui.image"] = { media_type: "image/png", data: PNG };
  grid();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const { picture } = grid().pictures[0]!;
  picture.lost();
  assert.equal(grid().pictures.length, 1);
  picture.lost();
  assert.equal(grid().pictures.length, 0);
  assert.match(draw(), /▣ shot\.png/);
});

test("a picture longer than a terminal takes is made shorter", async () => {
  const long = quarters(20, 12_000);
  const { grid, answer } = await open(TALK.slice(1), undefined, {}, LOOK);
  answer["agent.ui.image"] = { media_type: "image/png", data: long };
  grid();
  await new Promise((resolve) => setTimeout(resolve, 400));
  const [place] = grid().pictures;
  assert.ok(place && place.picture.height <= 10_000, String(place?.picture.height));
});

test("pictures that don't fit on the line are counted, and one pasted while a question is open waits", async () => {
  const { view, draw, talk } = await open();
  for (let count = 0; count < 9; count += 1) view.attach({ media_type: "image/png", data: PNG });
  const line = draw().split("\n").find((each) => each.includes("▣ 그림 1 ✕"))!;
  const shown = line.split("▣").length - 1;
  assert.ok(shown < 9 && line.includes(`+${9 - shown}`), line);
  talk.ask = {} as never;
  view.attach({ media_type: "image/png", data: PNG });
  talk.ask = null;
  assert.equal(view.attached.length, 10);
});

test("a message sent while a picture is still being read waits for it, and the next one waits for both", async () => {
  const { view, calls, draw } = await open();
  const sent = () => calls.filter(({ method }) => method === "agent.ui.send").map(({ params }) => [params.text, (params.images as unknown[]).length]);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  let read: (image: { media_type: string; data: string } | null) => void = () => undefined;
  const reading = () => new Promise<{ media_type: string; data: string } | null>((resolve) => (read = resolve));
  view.attachWhen(reading());
  view.editor.set("with it");
  view.submit();
  view.editor.set("next");
  view.submit();
  await settle();
  assert.deepEqual([sent(), view.editor.text], [[], ""]);
  assert.match(draw(), /⏳ with it[\s\S]*⏳ next/);
  read({ media_type: "image/png", data: PNG });
  await settle();
  assert.deepEqual(sent(), [["with it", 1], ["next", 0]]);
  assert.equal(view.attached.length, 0);
  assert.doesNotMatch(draw(), /⏳/);
  view.attachWhen(reading(), "/gone/a.png");
  view.editor.set("look at");
  view.submit();
  read(null);
  await settle();
  assert.deepEqual(sent().at(-1), ["look at /gone/a.png", 0]);
  view.attachWhen(reading());
  read({ media_type: "image/png", data: PNG });
  await settle();
  assert.equal(view.attached.length, 1);
});
