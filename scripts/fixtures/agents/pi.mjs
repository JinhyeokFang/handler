import { randomUUID } from "node:crypto";
import { listen, pause, pieces, put, Store } from "../../../packages/daemon/dist/agent/providers/fake/lines.js";

const store = new Store("pi");
const option = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const from = option("--session") ?? option("--fork");
const rules = option("--append-system-prompt");
let sessionId = option("--fork") || !from ? randomUUID() : from;
let messages = from ? structuredClone(store.all()[from] ?? []) : [];
let modelId = "one";
let level = "medium";
let aborted = false;
let running = false;
const steered = [];
const waiting = new Map();

const usage = { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 110, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.002 } };
const model = (id) => ({ id, name: `Model ${id}`, provider: "fake", reasoning: true, contextWindow: 128000 });
const event = (type, values = {}) => put({ type, ...values });
const assistant = (content, stopReason = "stop") => ({ role: "assistant", content, api: "fake", provider: "fake", model: modelId, usage, stopReason, timestamp: Date.now() });
const textOf = ({ content }) => (typeof content === "string" ? content : content.map((part) => part.text ?? "").join("\n"));
const save = () => process.argv.includes("--no-session") || store.save(sessionId, messages);

async function say(kind, text) {
  for (const delta of pieces(text)) {
    if (aborted) return;
    event("message_update", { usage, assistantMessageEvent: { type: `${kind}_delta`, contentIndex: 0, delta } });
    await pause(3);
  }
  event("message_update", { usage, assistantMessageEvent: { type: `${kind}_end`, contentIndex: 0, content: text } });
}

async function ask(values) {
  const id = randomUUID();
  const answer = new Promise((resolve) => waiting.set(id, resolve));
  event("extension_ui_request", { id, ...values });
  return await answer;
}

async function run({ message: text, images = [] }) {
  running = true;
  aborted = false;
  messages.push({ role: "user", content: images.length ? [{ type: "text", text }, ...images] : text, timestamp: Date.now(), entryId: randomUUID() });
  const recalled = messages.slice(0, -1).filter(({ role }) => role === "user").map(textOf);
  event("agent_start");
  let said = "";
  if (/\bthink\b/.test(text)) await say("thinking", "Weighing the options");
  if (/\bedit\b/.test(text)) {
    const { writeFileSync, existsSync, readFileSync } = await import("node:fs");
    const path = `${process.cwd()}/note.txt`;
    const before = existsSync(path) ? readFileSync(path, "utf8").split("\n")[1] : "";
    const { value } = await ask({ method: "select", title: "Allow the edit?", options: ["Allow", "Block"] });
    const id = randomUUID();
    const args = { path, edits: [{ oldText: before, newText: "changed" }] };
    event("tool_execution_start", { toolCallId: id, toolName: "edit", args });
    if (value === "Allow") writeFileSync(path, "first\nchanged\n");
    event("tool_execution_end", { toolCallId: id, toolName: "edit", result: { content: [{ type: "text", text: value === "Allow" ? "edited" : "blocked" }], details: {} }, isError: value !== "Allow", durationMs: 1 });
  }
  if (/\bchoose\b/.test(text)) said = `You chose ${(await ask({ method: "select", title: "Which color?", options: ["Red", "Blue"] })).value}. `;
  if (/\bslow\b/.test(text)) for (let i = 0; i < 400 && !aborted && steered.length === 0; i += 1) await pause(25);
  const notes = [images.length ? "[image]" : "", ...steered.splice(0).map((extra) => `[also ${extra}]`), rules ? "[rules by system prompt]" : "", /\brecall\b/.test(text) ? `[knows ${recalled.join(" | ")}]` : ""].filter(Boolean);
  const reply = [`${said}Echo (fake/${modelId}): ${text}`, ...notes].join(" ");
  await say("text", reply);
  const done = assistant([{ type: "text", text: reply }], aborted ? "aborted" : "stop");
  messages.push(done);
  event("message_end", { message: done });
  save();
  running = false;
  event("agent_settled", { aborted });
}

const branch = (kept) => {
  sessionId = randomUUID();
  messages = structuredClone(kept);
  save();
  return { cancelled: false };
};

const COMMANDS = {
  get_state: () => ({ model: model(modelId), thinkingLevel: level, isStreaming: running, sessionId, sessionFile: `/sessions/${sessionId}.jsonl`, messageCount: messages.length }),
  get_messages: () => ({ messages }),
  get_available_models: () => ({ models: [model("one"), model("two")] }),
  get_available_thinking_levels: () => ({ levels: ["off", "medium", "high"] }),
  get_commands: () => ({ commands: [{ name: "fix-tests", description: "Fix failing tests", source: "prompt" }] }),
  get_session_stats: () => ({ sessionId, cost: 0.002, contextUsage: { tokens: 700, contextWindow: 128000, percent: 1 } }),
  get_fork_messages: () => ({ messages: messages.filter(({ role }) => role === "user").map((message) => ({ entryId: message.entryId, text: textOf(message) })) }),
  set_model: (command) => model((modelId = command.modelId)),
  set_thinking_level: (command) => ({ level: (level = command.level) }),
  new_session: () => branch([]),
  clone: () => branch(messages),
  fork: ({ entryId }) => branch(messages.slice(0, messages.findIndex((message) => message.entryId === entryId))),
  switch_session({ sessionPath }) {
    sessionId = sessionPath.slice("/sessions/".length, -".jsonl".length);
    messages = store.all()[sessionId] ?? [];
    return { cancelled: false };
  },
  abort() {
    aborted = true;
    return {};
  },
  steer({ message }) {
    if (!running) throw new Error("nothing is running");
    steered.push(message);
    messages.push({ role: "user", content: message, timestamp: Date.now(), entryId: randomUUID() });
    return { disposition: "queued" };
  },
  compact() {
    event("compaction_end", { reason: "manual", result: { summary: "short" }, aborted: false, willRetry: false });
    return { summary: "short" };
  },
  prompt(command) {
    void run(command);
    return { disposition: "started" };
  },
};

listen((record) => {
  if (record.type === "extension_ui_response") {
    waiting.get(record.id)?.(record);
    waiting.delete(record.id);
    return;
  }
  try {
    const command = COMMANDS[record.type];
    if (!command) throw new Error(`unknown command ${record.type}`);
    put({ id: record.id, type: "response", command: record.type, success: true, data: command(record) });
  } catch (err) {
    put({ id: record.id, type: "response", command: record.type, success: false, error: err.message });
  }
});
