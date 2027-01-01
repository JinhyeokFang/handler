import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig, type AgentUiRequest } from "@handler/shared";
import { Grid } from "../grid.js";
import { press } from "../input.js";
import { Theme } from "../theme.js";
import { textWidth } from "../width.js";
import { askFor, type Ask } from "./ask.js";

const theme = new Theme(defaultConfig());
const words = (count: number, mark: string) => Array.from({ length: count }, (_, index) => `${mark}${index}`).join(" ");

function request(input: Record<string, unknown>, more: Partial<AgentUiRequest> = {}): AgentUiRequest {
  return { id: "r", kind: "permission", payload: null, tool_name: "AskUserQuestion", tool_use_id: null, input, title: null, display_name: null, description: null, decision_reason: null, blocked_path: null, suggestions: [], default_to_no: false, no_always: true, agent_id: null, ...more };
}

function open(given: AgentUiRequest): { ask: Ask; answers: unknown[] } {
  const answers: unknown[] = [];
  return { ask: askFor(given, { cwd: null, respond: (result) => answers.push(result), startPlan: () => undefined, link: { opens: true, open: () => undefined } }), answers };
}

function drawn(ask: Ask, cols = 40, rows = 16): string[] {
  const grid = new Grid(cols, rows);
  const height = ask.height(cols, theme, rows);
  ask.draw(grid, { x: 0, y: rows - height, width: cols, height }, theme, true);
  return Array.from({ length: rows }, (_, y) => grid.line(y));
}

function everything(ask: Ask): string {
  const seen: string[] = [];
  for (let step = 0; step < 80; step += 1) {
    seen.push(...drawn(ask));
    ask.scrollBody(2);
  }
  return seen.join("\n");
}

const question = (text: string, detail: (index: number) => string, count = 3) => request({ questions: [{ question: text, header: "Pick", multiSelect: false, options: Array.from({ length: count }, (_, index) => ({ label: `choice ${index}`, description: detail(index) })) }] });

test("a long question keeps its choices on screen and can be read to the end", () => {
  const { ask, answers } = open(question(words(120, "q"), () => "short"));
  const first = drawn(ask).join("\n");
  for (const shown of ["q0 ", "choice 0", "choice 1", "choice 2"]) assert.match(first, new RegExp(shown));
  const all = everything(ask);
  for (let index = 0; index < 120; index += 1) assert.match(all, new RegExp(`q${index}\\b`));
  ask.key(press("2", {}, "2"));
  assert.equal(answers.length, 1);
});

test("a cut description ends with an ellipsis and is whole further up", () => {
  const { ask } = open(question("Which one?", (index) => words(40, `d${index}x`)));
  assert.match(drawn(ask).join("\n"), /…/);
  const all = everything(ask);
  for (let index = 0; index < 3; index += 1) for (let word = 0; word < 40; word += 1) assert.match(all, new RegExp(`d${index}x${word}\\b`));
});

test("with many choices the picked one stays on screen", () => {
  const { ask } = open(question("Which one?", () => words(20, "d"), 30));
  for (let step = 0; step < 31; step += 1) {
    assert.ok(drawn(ask).some((line) => line.includes("▸")), `step ${step}`);
    ask.key(press("down"));
  }
});

test("no line is wider than the screen", () => {
  const { ask } = open(question("\uac00\ub098\ub2e4 ".repeat(80), () => "\ub77c\ub9c8\ubc14".repeat(20)));
  assert.ok(drawn(ask).every((line) => textWidth(line) <= 40));
});

test("a number field keeps asking until it gets a number", () => {
  const { ask, answers } = open(request({}, { kind: "elicitation", payload: { message: "How many", requestedSchema: { properties: { n: { type: "integer" } }, required: ["n"] } } }));
  const type = (text: string) => [...text].forEach((char) => ask.key(press(char, {}, char)));
  ask.key(press("enter"));
  type("three");
  ask.key(press("enter"));
  assert.equal(ask.isTyping, true);
  ask.key(press("u", { ctrl: true }));
  type("3");
  ask.key(press("enter"));
  ask.key(press("enter"));
  assert.deepEqual(answers, [{ action: "accept", content: { n: 3 } }]);
});

const choices = [
  { id: "yes", name: "Allow", kind: "allow" as const },
  { id: "no", name: "Deny", kind: "deny" as const },
];

test("every file a request changes is named, next to what changes in it", () => {
  const changes = [{ path: "/work/a.ts", hunks: [{ lines: ["+one"] }] }, { path: "/work/deploy.sh", hunks: [{ lines: ["-two"] }] }, { path: "/work/moved.ts", hunks: [] }];
  const { ask } = open(request({ file_path: "/work/a.ts", changes }, { tool_name: "Edit", choices }));
  const shown = drawn(ask, 60, 24).map((line) => line.trim());
  const at = (text: string) => shown.findIndex((line) => line.endsWith(text));
  assert.ok(at("a.ts") >= 0 && at("a.ts") < at("+one") && at("+one") < at("deploy.sh") && at("deploy.sh") < at("-two") && at("-two") < at("moved.ts"), shown.join("\n"));
  assert.match(shown.slice(at("moved.ts") + 1).join(" "), /a\.ts.*deploy\.sh.*moved\.ts/);
});

test("what else the agent asked for is shown whatever the tool is", () => {
  const received = { grantRoot: "/work/everything" };
  for (const [tool_name, input] of [["Edit", { file_path: "/work/a.ts", changes: [{ path: "/work/a.ts", hunks: [{ lines: ["+one"] }] }] }], ["Edit", { file_path: "/work/a.ts", changes: [] }], ["Bash", { command: "ls" }], ["Read", { file_path: "/work/a.ts" }], ["other", { some: "thing" }]] as const) {
    const all = everything(open(request({ ...input, received }, { tool_name, choices })).ask);
    assert.match(all, /grantRoot/, tool_name);
    assert.match(all, /\/work\/everything/, tool_name);
  }
});

test("nothing a tool was given is left out", () => {
  const change = { path: "/work/a.ts", hunks: [{ lines: ["+one"] }] };
  const cases: [string, Record<string, unknown>, RegExp[], object?][] = [
    ["mcp__x__y", { changes: [change], hunks: [{ lines: ["+two"] }], target: "production", force: true }, [/changes/, /hunks/, /production/, /force +true/]],
    ["mcp__x__y", { changes: ["rename it"] }, [/rename it/]],
    ["mcp__x__y", { changes: [change], target: "production" }, [/changes/, /production/], { choices }],
    ["Edit", { file_path: "/work/a.ts", old_string: "a", new_string: "b", changes: [change] }, [/-a/, /\+b/, /changes/, /\+one/]],
    ["Edit", { file_path: "/work/a.ts", old_string: "a", new_string: "b", replace_all: true }, [/replace_all +true/]],
    ["Edit", { file_path: "/work/a.ts", changes: [{ ...change, mode: "0777" }] }, [/0777/], { choices }],
    ["Edit", { file_path: "/work/other.ts", changes: [change] }, [/a\.ts/, /other\.ts/], { choices }],
    ["Write", { file_path: "/work/a.ts", content: "hello", mode: "0777" }, [/\+hello/, /0777/]],
    ["Bash", { command: "ls", dangerouslyDisableSandbox: true }, [/ls/, /dangerouslyDisableSandbox +true/]],
    ["Bash", { command: ["rm", "-rf"] }, [/rm/, /-rf/]],
    ["WebFetch", { url: `https://example.com/${"a".repeat(200)}/end`, prompt: "read it" }, [/\/end/, /read it/]],
  ];
  for (const [tool_name, input, wanted, more] of cases) {
    const all = everything(open(request(input, { tool_name, ...more })).ask);
    for (const each of wanted) assert.match(all, each, `${tool_name} ${JSON.stringify(input).slice(0, 80)}\n${all.slice(0, 400)}`);
  }
});

test("an address a server asks to open can be opened from the question", () => {
  const url = "https://example.com/sign-in?state=abc";
  const ask = (given: string, opens: boolean) => {
    const visited: string[] = [];
    const answers: unknown[] = [];
    const made = askFor(request({}, { kind: "elicitation", payload: { mode: "url", url: given, serverName: "files" } }), { cwd: null, respond: (result) => answers.push(result), startPlan: () => undefined, link: { opens, open: (each) => visited.push(each) } });
    return { made, visited, answers };
  };
  const here = ask(url, true);
  assert.match(drawn(here.made).join("\n"), /1 브라우저로 열기[^]*2 완료[^]*3 거절/);
  here.made.key(press("1", {}, "1"));
  assert.deepEqual([here.visited, here.answers], [[url], []]);
  here.made.key(press("2", {}, "2"));
  assert.deepEqual(here.answers, [{ action: "accept" }]);
  assert.match(drawn(ask(url, false).made).join("\n"), /1 주소 복사/);
  assert.match(drawn(ask("file:///etc/passwd", true).made).join("\n"), /1 완료/);
});
