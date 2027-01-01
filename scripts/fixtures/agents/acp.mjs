import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Asker, listen, pause, pieces, put, Store } from "../../../packages/daemon/dist/agent/providers/fake/lines.js";
import { profileOf } from "./profiles.mjs";

const name = process.env.FAKE_AGENT;
const profile = profileOf(process.env.FAKE_PROFILE ?? name);
const store = new Store(name);
const asker = new Asker(true);
const sessions = new Map();
const hidden = new Set();
let client = {};
const signedOut = join(process.env.FAKE_AGENT_HOME, `signed-out-${name}`);

const reply = (id, result) => put({ jsonrpc: "2.0", id, result });
const refuse = (id, code, message) => put({ jsonrpc: "2.0", id, error: { code, message } });
const text = (value) => ({ type: "text", text: value });
const isPrompt = ({ sessionUpdate, content, _meta }) => sessionUpdate === "user_message_chunk" && content.type === "text" && !_meta?.interjection && !/^\/(compact|compress)\b/.test(content.text);
const wordsOf = (blocks) => blocks.filter((part) => part.type === "text").map((part) => part.text).join("\n");

function remember(session, blocks, joined = false) {
  const mark = { ...(profile.replay === "ids" ? { messageId: randomUUID() } : {}), ...(joined && profile.grok ? { _meta: { interjection: true } } : {}) };
  session.updates.push({ sessionUpdate: "user_message_chunk", ...mark, content: text(wordsOf(blocks)) });
  if (profile.replaysPictures) for (const part of blocks) if (part.type === "image") session.updates.push({ sessionUpdate: "user_message_chunk", ...mark, content: part });
}

const sessionCan = (what) => profile.capabilities.sessionCapabilities?.[what] !== undefined;

const pick = (id, title, category, currentValue, values) => ({ type: "select", id, name: title, category, currentValue, options: values.map(([value, label]) => ({ value, name: label })) });

function settings(session) {
  const modes = profile.modes.length > 0 && profile.modesBy !== "config" ? { modes: { currentModeId: session.mode, availableModes: profile.modes.map(([id, label]) => ({ id, name: label })) } } : {};
  const models = [["fast", "Fast"], ["deep", "Deep"]];
  const configOptions = [
    ...(profile.modelsBy === "config" ? [pick("model", "Model", "model", session.model, models)] : []),
    ...(profile.effort ? [pick(profile.effort[0], "Effort", "thought_level", session.effort, profile.effort[1].map((value) => [value, value]))] : []),
    ...(profile.modes.length > 0 && profile.modesBy !== "modes" ? [pick("mode", "Mode", "mode", session.mode, profile.modes)] : []),
  ];
  return { ...modes, ...(profile.modelsBy === "models" ? { models: { currentModelId: session.model, availableModels: models.map(([modelId, label]) => ({ modelId, name: label })) } } : {}), ...(configOptions.length > 0 ? { configOptions } : {}) };
}

function update(sessionId, value, keep = true) {
  if (keep) sessions.get(sessionId)?.updates.push(value);
  put({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: value } });
}

async function permit(sessionId, toolCall, options = profile.options) {
  const { outcome } = await asker.ask("session/request_permission", { sessionId, toolCall, options: options.map(([optionId, label, kind]) => ({ optionId, name: label, kind })) }).answer;
  return outcome?.outcome === "selected" ? outcome.optionId : null;
}

async function child(sessionId, session) {
  const id = randomUUID();
  const title = "Look around";
  const call = { toolCallId: "read-1", title: "Read note.txt", kind: "read", status: "completed", locations: [{ path: join(session.cwd, "note.txt") }], content: [{ type: "content", content: text("seen by the child") }] };
  const spawn = { toolCallId: randomUUID(), title, kind: "think", status: "in_progress", rawInput: { description: title, prompt: "Look at the files" } };
  update(sessionId, { sessionUpdate: "tool_call", ...spawn });
  if (profile.child === "standard" && client.subagents) {
    update(sessionId, { sessionUpdate: "subagent_update", sessionId: id, title, description: "Looks at files", capabilities: { cancel: {} }, state: { state: "running" } });
    put({ jsonrpc: "2.0", method: "session/update", params: { sessionId: id, update: { sessionUpdate: "tool_call", ...call } } });
    await permit(id, { toolCallId: "run-1", title: "echo child", kind: "execute", status: "pending", rawInput: { command: "echo child" } });
    put({ jsonrpc: "2.0", method: "session/update", params: { sessionId: id, update: { sessionUpdate: "agent_message_chunk", content: text("The child is done") } } });
    update(sessionId, { sessionUpdate: "subagent_update", sessionId: id, state: { state: "idle" } });
  } else if (profile.child === "opencode") {
    const _meta = { "opencode/child-session": { id, parentID: sessionId, depth: 1, title } };
    update(sessionId, { sessionUpdate: "tool_call", ...call, toolCallId: `${id}:read-1`, title: `${title}: Read note.txt`, _meta });
  } else if (profile.child === "parentToolCallId") {
    update(sessionId, { sessionUpdate: "tool_call", ...call, toolCallId: `${id}-read`, _meta: { parentToolCallId: spawn.toolCallId } });
  }
  update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: spawn.toolCallId, status: "completed", content: [{ type: "content", content: text("The child is done") }] });
}

async function prompt(id, { sessionId, prompt: blocks }) {
  const session = sessions.get(sessionId);
  if (!session) return refuse(id, -32602, `Session not found: ${sessionId}`);
  const said = blocks.filter((part) => part.type === "text").map((part) => part.text).join("\n");
  const pictures = blocks.filter((part) => part.type === "image").length;
  const files = blocks.filter((part) => part.type === "resource_link").map((part) => basename(part.uri));
  session.stopped = false;
  session.running = true;
  session.extra = [];
  const recalled = session.updates.filter(isPrompt).map(({ content }) => content.text);
  remember(session, blocks);
  if (isPrompt(session.updates.findLast(({ content }) => content?.type === "text"))) session.files.push(existsSync(join(session.cwd, "note.txt")) ? readFileSync(join(session.cwd, "note.txt"), "utf8") : null);
  const chunk = async (kind, words) => {
    for (const piece of pieces(words)) {
      if (session.stopped) return;
      update(sessionId, { sessionUpdate: kind, content: text(piece) });
      await pause(3);
    }
  };
  if (/\bthink\b/.test(said)) await chunk("agent_thought_chunk", "Weighing the options");
  if (/\blist\b/.test(said) && profile.plan) update(sessionId, { sessionUpdate: "plan", entries: [{ content: "Read the file", priority: "high", status: "completed" }, { content: "Change the line", priority: "high", status: "in_progress" }] });
  if (/\bpropose\b/.test(said) && profile.planExit) {
    const toolCallId = randomUUID();
    session.updates.push({ sessionUpdate: "tool_call", toolCallId, title: "Ready to code?", kind: "switch_mode", status: "pending" });
    const chosen = await permit(sessionId, { toolCallId, title: "Ready to code?", kind: "switch_mode", status: "pending", content: [{ type: "content", content: text("# The plan\n\n1. Change note.txt") }] });
    const allowed = chosen !== null && chosen !== "reject";
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: allowed ? "completed" : "failed" });
    if (allowed) {
      session.mode = profile.modes[0][0];
      update(sessionId, { sessionUpdate: "current_mode_update", currentModeId: session.mode }, false);
    }
  }
  if (/\bedit\b/.test(said)) {
    const toolCallId = randomUUID();
    const path = join(session.cwd, "note.txt");
    const newText = "first\nchanged\n";
    const content = [{ type: "diff", path, oldText: existsSync(path) ? readFileSync(path, "utf8") : null, newText }];
    update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: "Edit note.txt", kind: "edit", status: "pending", locations: [{ path }], content });
    const chosen = session.always ? "once" : await permit(sessionId, { toolCallId, status: "pending" });
    session.always ||= chosen === "always";
    const allowed = chosen !== null && chosen !== "reject";
    if (allowed) writeFileSync(path, newText);
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: allowed ? "completed" : "failed" });
  }
  if (/\bdelegate\b/.test(said)) await child(sessionId, session);
  if (/\bform\b/.test(said) && profile.form && client.elicitation?.form) {
    const { action, content } = await asker.ask("elicitation/create", { sessionId, mode: "form", message: "Pick a name", requestedSchema: { type: "object", properties: { name: { type: "string", title: "Name" } }, required: ["name"] } }).answer;
    await chunk("agent_message_chunk", `Form: ${action} ${content?.name ?? ""}\n`);
  }
  if (/^\/(compact|compress)\b/.test(said) && profile.compaction) {
    update(sessionId, { sessionUpdate: "compaction_update", compactionId: "c1", status: "in_progress" }, false);
    await pause();
    update(sessionId, { sessionUpdate: "compaction_update", compactionId: "c1", status: "completed", summary: [text("Short version")] });
  }
  if (/\bbackground\b/.test(said)) tasks = [{ task_id: "b1", command: "sleep 600", cwd: session.cwd, completed: false }];
  if (/\bslow\b/.test(said)) for (let i = 0; i < 400 && !session.stopped && session.extra.length === 0; i += 1) await pause(25);
  const notes = [pictures ? `[${pictures} image]` : "", ...files.map((file) => `[file ${file}]`), ...session.extra.map((extra) => `[also ${extra}]`), session.folders.length ? `[folders ${session.folders.map((folder) => basename(folder)).join(",")}]` : "", session.rules ? "[rules by system prompt]" : "", /\brecall\b/.test(said) ? `[knows ${recalled.join(" | ")}]` : ""].filter(Boolean);
  await chunk("agent_message_chunk", [`Echo (${session.model}, ${session.mode}): ${said}`, ...notes].join(" "));
  if (profile.usage) update(sessionId, { sessionUpdate: "usage_update", used: 900, size: 100000, ...(profile.cost ? { cost: { amount: 0.01, currency: "USD" } } : {}) }, false);
  if (profile.kiroContext) update(sessionId, { sessionUpdate: "session_info_update", _meta: { kiro: { kind: "context_usage", usagePercentage: 12 } } }, false);
  session.running = false;
  session.updatedAt = new Date().toISOString();
  if (!hidden.has(sessionId)) store.save(sessionId, session);
  reply(id, { stopReason: session.stopped ? "cancelled" : "end_turn" });
}

function begin(id, session, params, fresh) {
  const sessionId = fresh ? randomUUID() : params.sessionId;
  session.folders = params.additionalDirectories ?? [];
  session.rules = profile.systemPrompt && params.systemPrompt?.mode === "append" ? params.systemPrompt.content.map((part) => part.text).join("\n") : null;
  sessions.set(sessionId, session);
  return { sessionId, answer: () => {
    reply(id, { ...(fresh ? { sessionId } : {}), ...settings(session) });
    update(sessionId, { sessionUpdate: "available_commands_update", availableCommands: profile.commands.map((command) => ({ name: command, description: `The ${command} command` })) }, false);
  } };
}

const blank = (cwd) => ({ cwd, updatedAt: new Date().toISOString(), updates: [], files: [], mode: profile.modes[0]?.[0] ?? "none", model: "fast", effort: profile.effort?.[1][0] ?? null, always: false });

const METHODS = {
  initialize(id, params) {
    client = params.clientCapabilities ?? {};
    reply(id, { protocolVersion: 1, agentCapabilities: profile.capabilities, authMethods: [{ id: "browser", name: "Log in with a browser" }], agentInfo: { name, version: "0.0.0" }, ...(profile.meta ? { _meta: profile.meta } : {}) });
  },
  authenticate(id) {
    rmSync(signedOut, { force: true });
    reply(id, {});
  },
  "session/new": (id, params) => begin(id, blank(params.cwd), params, true).answer(),
  "session/load"(id, params) {
    const saved = profile.capabilities.loadSession && (sessions.get(params.sessionId) ?? store.all()[params.sessionId]);
    if (!saved) return refuse(id, -32002, `Resource not found: ${params.sessionId}`);
    const { answer } = begin(id, saved, params, false);
    for (const value of saved.updates) put({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: value } });
    answer();
  },
  "session/resume"(id, params) {
    const saved = sessions.get(params.sessionId) ?? store.all()[params.sessionId];
    if (!sessionCan("resume") || !saved) return refuse(id, -32002, `Resource not found: ${params.sessionId}`);
    begin(id, saved, params, false).answer();
  },
  "session/fork"(id, params) {
    if (!sessionCan("fork")) return refuse(id, -32601, "unknown method session/fork");
    const source = sessions.get(params.sessionId) ?? store.all()[params.sessionId];
    if (!source) return refuse(id, -32002, `Resource not found: ${params.sessionId}`);
    const { sessionId, answer } = begin(id, { ...structuredClone(source), running: false }, params, true);
    store.save(sessionId, sessions.get(sessionId));
    answer();
  },
  "session/list"(id, params) {
    if (!sessionCan("list")) return refuse(id, -32601, "unknown method session/list");
    reply(id, { sessions: Object.entries(store.all()).filter(([, saved]) => saved && saved.cwd === params.cwd).map(([sessionId, saved]) => ({ sessionId, cwd: saved.cwd, title: "Saved talk", updatedAt: saved.updatedAt })) });
  },
  "session/delete"(id, params) {
    if (!sessionCan("delete")) return refuse(id, -32601, "unknown method session/delete");
    sessions.delete(params.sessionId);
    store.save(params.sessionId, null);
    hidden.add(params.sessionId);
    reply(id, {});
  },
  "session/close"(id, params) {
    sessions.delete(params.sessionId);
    reply(id, {});
  },
  "session/prompt": (id, params) => void prompt(id, params),
  "session/cancel": (_id, params) => void (sessions.has(params.sessionId) && (sessions.get(params.sessionId).stopped = true)),
  "session/set_model"(id, params) {
    sessions.get(params.sessionId).model = params.modelId;
    reply(id, {});
  },
  "session/set_mode"(id, params) {
    sessions.get(params.sessionId).mode = params.modeId;
    reply(id, {});
  },
  "session/set_config_option"(id, { sessionId, configId, value }) {
    const session = sessions.get(sessionId);
    session[configId === profile.effort?.[0] ? "effort" : configId] = value;
    reply(id, settings(session));
  },
};

const countUsers = (updates) => updates.filter(isPrompt).length;

function cut(session, turn) {
  let seen = -1;
  const at = session.updates.findIndex((value) => isPrompt(value) && (seen += 1) === turn);
  return at < 0 ? session.updates : session.updates.slice(0, at);
}

const servers = { files: { enabled: true, authRequired: false }, tracker: { enabled: true, authRequired: true } };
let tasks = [];

const GROK = {
  "_x.ai/interject"(id, { sessionId, text: said }) {
    sessions.get(sessionId).extra.push(said);
    remember(sessions.get(sessionId), [text(said)], true);
    reply(id, { result: { status: "queued" } });
  },
  "_x.ai/session/fork"(id, { sourceSessionId, targetPromptIndex }) {
    const source = structuredClone(sessions.get(sourceSessionId));
    const newSessionId = randomUUID();
    store.save(newSessionId, { ...source, running: false, updates: targetPromptIndex === undefined ? source.updates : cut(source, targetPromptIndex) });
    reply(id, { newSessionId, chatMessagesCopied: 0, updatesCopied: 0, planStateCopied: false, newCwd: source.cwd, parentSessionId: sourceSessionId });
  },
  "_x.ai/rewind/execute"(id, { sessionId, targetPromptIndex, mode = "all" }) {
    const session = sessions.get(sessionId);
    if (targetPromptIndex >= countUsers(session.updates)) return reply(id, { result: { success: false, mode, error: "no such prompt" } });
    const before = session.files[targetPromptIndex];
    if (mode !== "conversation_only" && before !== null) writeFileSync(join(session.cwd, "note.txt"), before);
    if (mode !== "files_only") {
      session.updates = cut(session, targetPromptIndex);
      session.files.length = targetPromptIndex;
    }
    reply(id, { result: { success: true, mode } });
  },
  "_x.ai/btw": (id, { question }) => reply(id, { result: { answer: `Aside: ${question}` } }),
  "_x.ai/compact_conversation": (id) => reply(id, {}),
  "_x.ai/task/list": (id) => reply(id, { result: { tasks } }),
  "_x.ai/task/kill"(id, { taskId }) {
    tasks = tasks.filter(({ task_id: known }) => known !== taskId);
    reply(id, { result: { taskId, outcome: "killed" } });
  },
  "_x.ai/mcp/list": (id) => reply(id, { result: { servers: Object.entries(servers).map(([server, { enabled, authRequired }]) => ({ name: server, source: "local", config: { type: "http", url: "https://example.com" }, session: { enabled, status: "ready", authRequired, tools: [{ name: "look" }] } })) } }),
  "_x.ai/mcp/toggle"(id, { server_name: server, enabled }) {
    servers[server].enabled = enabled;
    reply(id, { result: { ok: true } });
  },
  "_x.ai/mcp/auth_trigger"(id, { server_name: server }) {
    servers[server].authRequired = false;
    reply(id, { result: { status: "started" } });
  },
};

METHODS.rewindSession = (id, { sessionId, targetTurnIndex }) => {
  const session = sessions.get(sessionId);
  if (name !== "qwen" || targetTurnIndex >= countUsers(session.updates)) return refuse(id, -32602, "Invalid targetTurnIndex");
  session.updates = cut(session, targetTurnIndex);
  return reply(id, { success: true });
};
METHODS["_kiro/session/compact"] = (id, { sessionId }) => {
  update(sessionId, { sessionUpdate: "compaction_update", compactionId: "c1", status: "completed", summary: null });
  reply(id, {});
};

listen((record) => {
  if (asker.take(record)) return;
  const { id, method, params = {} } = record;
  if (/^session\/(new|load|prompt)$/.test(method) && existsSync(signedOut)) return refuse(id, -32000, "Authentication required");
  if (method === profile.steer) {
    const session = sessions.get(params.sessionId);
    if (!session?.running) return reply(id, { outcome: "promptRequired" });
    session.extra.push(wordsOf(params.prompt));
    remember(session, params.prompt, true);
    return reply(id, { outcome: method === "_amp/session/steer" ? "queued" : "injected" });
  }
  if (profile.steer === "prompt" && method === "session/prompt" && sessions.get(params.sessionId)?.running) {
    const session = sessions.get(params.sessionId);
    if (/refuse me/.test(wordsOf(params.prompt))) return refuse(id, -32603, "busy");
    session.extra.push(wordsOf(params.prompt));
    remember(session, params.prompt, true);
    return reply(id, { stopReason: "end_turn" });
  }
  const run = METHODS[method] ?? (profile.grok ? GROK[method] : undefined);
  if (run) run(id, params);
  else if (id !== undefined) refuse(id, -32601, `unknown method ${method}`);
});
