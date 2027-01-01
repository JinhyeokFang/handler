import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Asker, listen, pause, pieces, put, Store, type Json } from "./lines.js";

interface Saved {
  cwd: string;
  updatedAt: string;
  updates: Json[];
}

const has = (name: string): boolean => (process.env.FAKE_ACP ?? "").split(",").includes(name);
const store = new Store<Saved>("acp");
const asker = new Asker(true);
const sessions = new Map<string, Saved>();
const stopped = new Set<string>();
let signedIn = !has("login");
let model = "fast";
let effort = "medium";
let mode = "ask";

const reply = (id: unknown, result: Json): void => put({ jsonrpc: "2.0", id, result });
const refuse = (id: unknown, code: number, message: string): void => put({ jsonrpc: "2.0", id, error: { code, message } });

function select(id: string, name: string, category: string, currentValue: string, values: string[]): Json {
  return { type: "select", id, name, category, currentValue, options: values.map((value) => ({ value, name: value })) };
}

function settings(): Json {
  if (has("no-modes")) return {};
  if (has("old-models")) return { models: { currentModelId: model, availableModels: [{ modelId: "fast", name: "Fast" }, { modelId: "deep", name: "Deep" }] }, modes: { currentModeId: mode, availableModes: [{ id: "ask", name: "Ask" }, { id: "auto", name: "Auto" }] } };
  return { configOptions: [select("model", "Model", "model", model, ["fast", "deep"]), select("effort", "Effort", "thought_level", effort, ["low", "medium", "high"]), select("mode", "Mode", "mode", mode, ["ask", "auto"])] };
}

function update(sessionId: string, value: Json, keep = true): void {
  if (keep) sessions.get(sessionId)!.updates.push(value);
  put({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: value } });
}

async function prompt(id: unknown, params: Json): Promise<void> {
  const { sessionId } = params;
  const saved = sessions.get(sessionId)!;
  const text = (params.prompt as Json[]).filter((part) => part.type === "text").map((part) => part.text).join("\n");
  const pictures = (params.prompt as Json[]).filter((part) => part.type === "image").length;
  stopped.delete(sessionId);
  saved.updates.push({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
  const chunk = async (kind: string, said: string) => {
    for (const piece of pieces(said)) {
      if (stopped.has(sessionId)) return;
      update(sessionId, { sessionUpdate: kind, content: { type: "text", text: piece } });
      await pause();
    }
  };
  if (/odd/.test(text)) for (let i = 0; i < 3; i += 1) update(sessionId, { sessionUpdate: "tool_call", toolCallId: "odd", title: "Odd", content: [null] }, false);
  if (/think/.test(text)) await chunk("agent_thought_chunk", "Weighing the options");
  if (/plan/.test(text)) update(sessionId, { sessionUpdate: "plan", entries: [{ content: "Read the file", priority: "high", status: "completed" }, { content: "Change the line", priority: "high", status: "in_progress" }] });
  if (/edit/.test(text)) {
    const toolCallId = randomUUID();
    const path = join(saved.cwd, "note.txt");
    const oldText = existsSync(path) ? readFileSync(path, "utf8") : null;
    const newText = "first\nchanged\n";
    const content = [{ type: "diff", path, oldText, newText }];
    update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: "Edit note.txt", kind: "edit", status: "pending", locations: [{ path }], content });
    const options = [{ optionId: "once", name: "Allow once", kind: "allow_once" }, { optionId: "always", name: "Always allow", kind: "allow_always" }, { optionId: "no", name: "Reject", kind: "reject_once" }];
    const { outcome } = mode === "auto" ? { outcome: { outcome: "selected", optionId: "once" } } : await asker.ask("session/request_permission", { sessionId, toolCall: { toolCallId, status: "pending" }, options }).answer;
    const allowed = outcome?.outcome === "selected" && outcome.optionId !== "no";
    if (allowed) writeFileSync(path, newText);
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: allowed ? "completed" : "failed" });
  }
  if (/split/.test(text)) {
    const toolCallId = randomUUID();
    const rawInput = { command: "bash", args: ["-c", "rm -rf build"], cwd: "/tmp/place", sandbox: false };
    const options = [{ optionId: "once", name: "Allow once", kind: "allow_once" }, { optionId: "no", name: "Reject", kind: "reject_once" }];
    await asker.ask("session/request_permission", { sessionId, toolCall: { toolCallId, title: "Clean the build", kind: "execute", status: "pending", rawInput }, options }).answer;
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
  }
  if (/run/.test(text)) {
    const toolCallId = randomUUID();
    update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: "`echo ran`", kind: "execute", status: "in_progress", rawInput: { command: "echo ran" } });
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "completed", content: [{ type: "content", content: { type: "text", text: "ran\n" } }] });
  }
  if (/form/.test(text)) {
    const { action, content } = await asker.ask("elicitation/create", { sessionId, mode: "form", message: "Pick a name", requestedSchema: { type: "object", properties: { name: { type: "string", title: "Name" } }, required: ["name"] } }).answer;
    await chunk("agent_message_chunk", `Form: ${action} ${content?.name ?? ""}\n`);
  }
  if (/slow/.test(text)) for (let i = 0; i < 400 && !stopped.has(sessionId); i += 1) await pause(25);
  if (/crash/.test(text)) process.exit(3);
  await chunk("agent_message_chunk", `Echo (${model}): ${text}${pictures ? ` [${pictures} image]` : ""}`);
  update(sessionId, { sessionUpdate: "usage_update", used: 900, size: 100000, cost: { amount: 0.01, currency: "USD" } }, false);
  saved.updatedAt = new Date().toISOString();
  store.save(sessionId, saved);
  reply(id, { stopReason: stopped.has(sessionId) ? "cancelled" : "end_turn" });
}

function open(id: unknown, params: Json, resumed: boolean): void {
  if (!signedIn) return refuse(id, -32000, "Authentication required");
  const sessionId = resumed ? String(params.sessionId) : randomUUID();
  const saved = resumed ? store.all()[sessionId] : { cwd: params.cwd, updatedAt: new Date().toISOString(), updates: [] };
  if (!saved) return refuse(id, -32002, `Resource not found: ${sessionId}`);
  sessions.set(sessionId, saved);
  if (resumed) for (const value of saved.updates) put({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: value } });
  reply(id, { ...(resumed ? {} : { sessionId }), ...settings() });
  update(sessionId, { sessionUpdate: "available_commands_update", availableCommands: [{ name: "review", description: "Review the changes", input: { hint: "what to review" } }] }, false);
}

listen((record) => {
  if (asker.take(record)) return;
  const { id, method } = record;
  const params = (record.params ?? {}) as Json;
  switch (method) {
    case "initialize":
      return reply(id, {
        protocolVersion: 1,
        agentCapabilities: { loadSession: !has("no-load"), promptCapabilities: { image: !has("no-image") }, sessionCapabilities: { list: {} } },
        authMethods: has("terminal-login") ? [{ type: "terminal", id: "terminal", name: "Log in", args: ["--login"] }] : [{ id: "browser", name: "Log in with a browser", description: "Opens the browser" }],
        agentInfo: { name: "fake", version: "0.0.0" },
      });
    case "authenticate":
      signedIn = params.methodId === "browser";
      return signedIn ? reply(id, {}) : refuse(id, -32602, "unknown method");
    case "session/new":
      return open(id, params, false);
    case "session/load":
      return open(id, params, true);
    case "session/list":
      return reply(id, { sessions: Object.entries(store.all()).filter(([, saved]) => saved.cwd === params.cwd).map(([sessionId, saved]) => ({ sessionId, cwd: saved.cwd, title: "Saved talk", updatedAt: saved.updatedAt })) });
    case "session/prompt":
      return void prompt(id, params);
    case "session/cancel":
      return void stopped.add(params.sessionId);
    case "session/set_model":
      model = params.modelId;
      return reply(id, {});
    case "session/set_mode":
      mode = params.modeId;
      return reply(id, {});
    case "session/set_config_option":
      if (params.configId === "model") model = params.value;
      else if (params.configId === "effort") effort = params.value;
      else mode = params.value;
      return reply(id, settings());
    default:
      if (id !== undefined) refuse(id, -32601, `unknown method ${method}`);
  }
});
