import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listen, pause, pieces, put, Store, type Json } from "./lines.js";

const store = new Store<Json[]>("pi");
const at = process.argv.indexOf("--session");
let sessionId = at >= 0 ? process.argv[at + 1]! : randomUUID();
let messages: Json[] = at >= 0 ? (store.all()[sessionId] ?? []) : [];
let modelId = "one";
let level = "medium";
let aborted = false;
let running = false;
const steered: string[] = [];
const waiting = new Map<string, (answer: Json) => void>();

const usage = { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 110, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.002 } };
const model = (id: string): Json => ({ id, name: `Model ${id}`, provider: "fake", reasoning: true, contextWindow: 128000 });
const event = (type: string, values: Json = {}): void => put({ type, ...values });

function assistant(content: Json[], stopReason = "stop", errorMessage?: string): Json {
  return { role: "assistant", content, api: "fake", provider: "fake", model: modelId, usage, stopReason, timestamp: Date.now(), ...(errorMessage ? { errorMessage } : {}) };
}

async function say(kind: "text" | "thinking", text: string): Promise<void> {
  event("message_update", { usage, assistantMessageEvent: { type: `${kind}_start`, contentIndex: 0 } });
  for (const delta of pieces(text)) {
    if (aborted) return;
    event("message_update", { usage, assistantMessageEvent: { type: `${kind}_delta`, contentIndex: 0, delta } });
    await pause();
  }
  event("message_update", { usage, assistantMessageEvent: { type: `${kind}_end`, contentIndex: 0, content: text } });
}

async function run(text: string): Promise<void> {
  running = true;
  aborted = false;
  const user = { role: "user", content: text, timestamp: Date.now() };
  messages.push(user);
  event("agent_start");
  event("message_start", { message: user });
  event("message_end", { message: user });
  if (/edit/.test(text)) {
    const path = join(process.cwd(), "note.txt");
    const id = randomUUID();
    const before = existsSync(path) ? readFileSync(path, "utf8").split("\n")[1]! : "";
    const args = { path, edits: [{ oldText: before, newText: "changed" }] };
    const call = assistant([{ type: "toolCall", id, name: "edit", arguments: args }], "toolUse");
    messages.push(call);
    event("message_end", { message: call });
    event("tool_execution_start", { toolCallId: id, toolName: "edit", args });
    writeFileSync(path, "first\nchanged\n");
    const result = { content: [{ type: "text", text: "edited" }], details: {} };
    event("tool_execution_end", { toolCallId: id, toolName: "edit", result, isError: false, durationMs: 1 });
    messages.push({ role: "toolResult", toolCallId: id, toolName: "edit", ...result, isError: false, timestamp: Date.now() });
  }
  if (/odd/.test(text)) {
    for (let i = 0; i < 3; i += 1) event("message_update", {});
    const id = randomUUID();
    const answer = new Promise<Json>((resolve) => waiting.set(id, resolve));
    event("extension_ui_request", { id, method: "select", title: "No options" });
    await answer;
  }
  let said = "";
  if (/ask/.test(text)) {
    const id = randomUUID();
    const answer = new Promise<Json>((resolve) => waiting.set(id, resolve));
    event("extension_ui_request", { id, method: "select", title: "Allow the command?", options: ["Allow", "Block"] });
    said = `Picked ${(await answer).value ?? "nothing"}. `;
  }
  if (/slow/.test(text)) for (let i = 0; i < 400 && !aborted && steered.length === 0; i += 1) await pause(25);
  const failed = /fail/.test(text);
  if (!failed) await say("text", `${said}Pi heard: ${text}${steered.length ? ` / ${steered.splice(0).join(", ")}` : ""}`);
  const done = failed ? assistant([], "error", "The provider is down") : assistant([{ type: "text", text: `${said}Pi heard: ${text}` }], aborted ? "aborted" : "stop");
  messages.push(done);
  event("message_end", { message: done });
  event("agent_end", { messages: [], willRetry: false });
  store.save(sessionId, messages);
  running = false;
  event("agent_settled", { aborted });
}

const COMMANDS: Record<string, (command: Json) => Json> = {
  get_state: () => ({ model: model(modelId), thinkingLevel: level, isStreaming: running, isCompacting: false, steeringMode: "all", followUpMode: "one-at-a-time", sessionId, autoCompactionEnabled: true, messageCount: messages.length, pendingMessageCount: 0 }),
  get_messages: () => ({ messages }),
  get_available_models: () => ({ models: [model("one"), model("two")] }),
  get_available_thinking_levels: () => ({ levels: ["off", "medium", "high"] }),
  get_commands: () => ({ commands: [{ name: "fix-tests", description: "Fix failing tests", source: "prompt" }] }),
  get_session_stats: () => ({ sessionId, cost: 0.002, contextUsage: { tokens: 700, contextWindow: 128000, percent: 1 } }),
  set_model: (command) => model((modelId = command.modelId)),
  set_thinking_level: (command) => ({ level: (level = command.level) }),
  new_session: () => {
    sessionId = randomUUID();
    messages = [];
    return { cancelled: false };
  },
  abort: () => {
    aborted = true;
    return {};
  },
  steer: (command) => {
    steered.push(command.message);
    return {};
  },
  compact: () => {
    event("compaction_start", { reason: "manual" });
    event("compaction_end", { reason: "manual", result: { summary: "short", firstKeptEntryId: "x", tokensBefore: 10, estimatedTokensAfter: 1, usage, details: {} }, aborted: false, willRetry: false });
    return { summary: "short" };
  },
  prompt: (command) => {
    void run(command.message);
    return { disposition: "started" };
  },
};

listen((record) => {
  if (record.type === "extension_ui_response") {
    waiting.get(record.id)?.(record);
    waiting.delete(record.id);
    return;
  }
  const command = COMMANDS[record.type];
  if (!command) return put({ id: record.id, type: "response", command: record.type, success: false, error: `unknown command ${record.type}` });
  put({ id: record.id, type: "response", command: record.type, success: true, data: command(record) });
});
