import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { os } from "@handler/shared";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Asker, listen, pause, pieces, put, Store, type Json } from "./lines.js";

function output(command: string): string {
  const { file, args, options } = os.commandLine(command);
  return execFileSync(file, args, { ...options, encoding: "utf8" }).replaceAll("\r\n", "\n");
}

interface Saved {
  cwd: string;
  name: string | null;
  updatedAt: number;
  turns: Json[];
}

const store = new Store<Saved>("codex");
const asker = new Asker(false);
const threads = new Map<string, Saved>();
let active: { id: string; stopped: boolean; extra: string[] } | null = null;

const now = (): number => Math.floor(Date.now() / 1000);
const notify = (method: string, params: Json): void => put({ method, params });

function threadView(id: string, saved: Saved, turns: Json[]): Json {
  return {
    id, sessionId: id, forkedFromId: null, parentThreadId: null, preview: saved.turns[0]?.items[0]?.content?.[0]?.text ?? "", ephemeral: false, section: null, sectionEnteredAt: null, projectId: null,
    historyMode: "legacy", modelProvider: "openai", model: "fake-large", reasoningEffort: "medium", createdAt: saved.updatedAt, updatedAt: saved.updatedAt, recencyAt: null, status: { type: "idle" },
    path: null, cwd: saved.cwd, cliVersion: "0.0.0", originator: null, source: "appServer", threadSource: null, agentNickname: null, agentRole: null, gitInfo: null, name: saved.name, turns,
  };
}

function opened(id: string, saved: Saved, turns: Json[], params: Json): Json {
  return {
    thread: threadView(id, saved, turns), model: params.model ?? "fake-large", modelProvider: "openai", serviceTier: null, disabledPluginIds: [], cwd: saved.cwd, instructionSources: [],
    approvalPolicy: params.approvalPolicy ?? "on-request", approvalsReviewer: "user", sandbox: { type: "readOnly", networkAccess: false }, reasoningEffort: "medium",
  };
}

function turnView(id: string, status: string, items: Json[] = [], error: Json | null = null): Json {
  return { id, clientTurnId: null, rootTurnId: null, items, itemsView: "full", status, error, startedAt: now(), completedAt: status === "inProgress" ? null : now(), durationMs: null };
}

function commandItem(id: string, cwd: string, command: string, status: string, output: string | null, exitCode: number | null): Json {
  return { type: "commandExecution", id, pluginId: null, scriptPath: null, command: `/bin/zsh -lc '${command}'`, cwd, processId: null, source: "agent", status, commandActions: [], aggregatedOutput: output, exitCode, durationMs: null };
}

async function answer(threadId: string, params: Json): Promise<void> {
  const saved = threads.get(threadId)!;
  const turn: NonNullable<typeof active> = { id: randomUUID(), stopped: false, extra: [] };
  active = turn;
  const items: Json[] = [];
  const place = { threadId, turnId: turn.id };
  const text = (params.input as Json[]).filter((part) => part.type === "text").map((part) => part.text).join("\n");
  const emit = (method: string, item: Json) => notify(method, { ...place, item, ...(method === "item/started" ? { startedAtMs: Date.now() } : { completedAtMs: Date.now() }) });
  const say = async (reply: string) => {
    const id = randomUUID();
    const item = { type: "agentMessage", moderation: null, id, text: "", phase: null, memoryCitation: null, delivery: null, questions: null, fileEnvironment: null };
    emit("item/started", item);
    for (const delta of pieces(reply)) {
      if (turn.stopped) return;
      notify("item/agentMessage/delta", { ...place, itemId: id, delta });
      await pause();
    }
    items.push({ ...item, text: reply });
    emit("item/completed", items.at(-1)!);
  };
  const approve = async (method: string, extra: Json): Promise<string> => {
    notify("thread/status/changed", { threadId, status: { type: "active", activeFlags: ["waitingOnApproval"] } });
    const { id, answer: reply } = asker.ask(method, { ...place, startedAtMs: Date.now(), reason: null, ...extra });
    const { decision } = await reply;
    notify("serverRequest/resolved", { threadId, requestId: id });
    if (decision === "cancel") turn.stopped = true;
    return decision;
  };
  const user = { type: "userMessage", id: randomUUID(), clientId: null, content: params.input };
  items.push(user);
  put({ id: params.requestId, result: { turn: turnView(turn.id, "inProgress") } });
  notify("turn/started", { threadId, turn: turnView(turn.id, "inProgress") });
  emit("item/started", user);
  emit("item/completed", user);
  let failure: Json | null = null;
  if (/odd/.test(text)) for (let i = 0; i < 3; i += 1) notify("item/started", place);
  if (/think/.test(text)) {
    const id = randomUUID();
    emit("item/started", { type: "reasoning", id, summary: [], content: [] });
    notify("item/reasoning/summaryPartAdded", { ...place, itemId: id, summaryIndex: 0 });
    for (const delta of pieces("Weighing the options")) notify("item/reasoning/summaryTextDelta", { ...place, itemId: id, delta, summaryIndex: 0 });
    items.push({ type: "reasoning", id, summary: ["Weighing the options"], content: [] });
    emit("item/completed", items.at(-1)!);
  }
  if (/plan/.test(text)) {
    notify("turn/plan/updated", { ...place, explanation: null, plan: [{ step: "Read the file", status: "completed" }, { step: "Change the line", status: "inProgress" }] });
  }
  if (/run/.test(text)) {
    const id = randomUUID();
    const command = "echo ran";
    emit("item/started", commandItem(id, saved.cwd, command, "inProgress", null, null));
    const decision = params.approvalPolicy === "never" ? "accept" : await approve("item/commandExecution/requestApproval", { itemId: id, kind: "command", environmentId: null, command: `/bin/zsh -lc '${command}'`, cwd: saved.cwd });
    const ran = decision.startsWith("accept");
    items.push(commandItem(id, saved.cwd, command, ran ? "completed" : "declined", ran ? output(command) : null, ran ? 0 : null));
    emit("item/completed", items.at(-1)!);
  }
  if (/edit/.test(text) && !turn.stopped) {
    const id = randomUUID();
    const path = join(saved.cwd, "note.txt");
    const before = existsSync(path) ? readFileSync(path, "utf8") : null;
    const change = before === null ? { path, kind: { type: "add" }, diff: "first\nchanged\n" } : { path, kind: { type: "update", move_path: null }, diff: `@@ -1,2 +1,2 @@\n first\n-${before.split("\n")[1]}\n+changed\n` };
    emit("item/started", { type: "fileChange", id, changes: [change], status: "inProgress" });
    const decision = params.approvalPolicy === "never" ? "accept" : await approve("item/fileChange/requestApproval", { itemId: id, grantRoot: null });
    const done = decision.startsWith("accept");
    if (done) writeFileSync(path, "first\nchanged\n");
    items.push({ type: "fileChange", id, changes: [change], status: done ? "completed" : "declined" });
    emit("item/completed", items.at(-1)!);
  }
  if (/choose/.test(text)) {
    const { id, answer: reply } = asker.ask("item/tool/requestUserInput", { ...place, itemId: randomUUID(), questions: [{ id: "q1", header: "Color", question: "Which color?", isOther: true, isSecret: false, options: [{ label: "Red", description: "warm" }, { label: "Blue", description: "cold" }] }], isBlocking: true, autoResolutionMs: null });
    const { answers } = await reply;
    notify("serverRequest/resolved", { threadId, requestId: id });
    await say(`You chose ${answers?.q1?.answers?.[0] ?? "nothing"}`);
  }
  if (/slow/.test(text)) for (let i = 0; i < 400 && !turn.stopped && turn.extra.length === 0; i += 1) await pause(25);
  if (/fail/.test(text)) failure = { message: "The model is overloaded", codexErrorInfo: "serverOverloaded", additionalDetails: null, misalignment: null };
  if (!turn.stopped && !failure) await say([`Turn ${saved.turns.length + 1}: ${text}`, ...turn.extra.map((extra) => `Also: ${extra}`)].join("\n"));
  notify("thread/tokenUsage/updated", { ...place, tokenUsage: { total: usage(1200), last: usage(1200), modelContextWindow: 200000 } });
  const status = failure ? "failed" : turn.stopped ? "interrupted" : "completed";
  saved.turns.push(turnView(turn.id, status, items, failure));
  saved.updatedAt = now();
  store.save(threadId, saved);
  active = null;
  notify("turn/completed", { threadId, turn: turnView(turn.id, status, [], failure) });
}

function usage(totalTokens: number): Json {
  return { totalTokens, inputTokens: totalTokens - 20, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 20, reasoningOutputTokens: 0 };
}

function model(id: string, name: string, isDefault: boolean): Json {
  const efforts = ["low", "medium", "high"].map((reasoningEffort) => ({ reasoningEffort, description: "" }));
  return { id, model: id, upgrade: null, upgradeInfo: null, availabilityNux: null, displayName: name, description: `${name} model`, modelSpecialty: null, hidden: false, supportedReasoningEfforts: efforts, defaultReasoningEffort: "medium", inputModalities: ["text", "image"], supportsPersonality: false, multiAgentVersion: null, additionalSpeedTiers: [], serviceTiers: [], defaultServiceTier: null, availableAccessPrograms: null, isDefault };
}

const limits = { limitId: null, limitName: null, normalModelSlug: null, primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: now() + 3600 }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: now() + 86400 }, credits: null, individualLimit: null, spendControlReached: null, planType: null, rateLimitReachedType: null };

function open(id: string, params: Json): Json {
  const saved = threads.get(id) ?? store.all()[id];
  if (!saved) throw new Error(`no rollout found for thread id ${id}`);
  threads.set(id, saved);
  return opened(id, saved, saved.turns, params);
}

const METHODS: Record<string, (params: Json) => Json> = {
  initialize: () => ({ userAgent: "fake", codexHome: "/tmp", platformFamily: "unix", platformOs: "macos" }),
  "account/read": () => (process.env.FAKE_LOGGED_OUT ? { account: null, userId: null, requiresOpenaiAuth: true } : { account: { type: "apiKey" }, userId: null, requiresOpenaiAuth: true }),
  "account/rateLimits/read": () => ({ rateLimits: limits }),
  "model/list": () => ({ data: [model("fake-large", "Fake Large", true), model("fake-small", "Fake Small", false)], nextCursor: null }),
  "thread/start": (params) => {
    const id = randomUUID();
    const saved = { cwd: params.cwd, name: null, updatedAt: now(), turns: [] };
    threads.set(id, saved);
    return opened(id, saved, [], params);
  },
  "thread/resume": (params) => open(params.threadId, params),
  "thread/fork": (params) => {
    const id = randomUUID();
    const saved = structuredClone(threads.get(params.threadId)!);
    threads.set(id, saved);
    store.save(id, saved);
    return opened(id, saved, [], params);
  },
  "thread/list": (params) => ({ data: Object.entries(store.all()).filter(([, saved]) => saved.cwd === params.cwd).map(([id, saved]) => threadView(id, saved, [])), nextCursor: null, backwardsCursor: null }),
  "turn/steer": (params) => {
    if (active?.id !== params.expectedTurnId) throw new Error("no active turn to steer");
    active!.extra.push(params.input.map((part: Json) => part.text ?? "").join("\n"));
    return { turnId: active!.id };
  },
  "turn/interrupt": () => {
    if (active) active.stopped = true;
    return {};
  },
};

listen((record) => {
  if (asker.take(record) || record.id === undefined) return;
  const params = { ...(record.params ?? {}), requestId: record.id };
  if (record.method === "turn/start") return void answer(params.threadId, params);
  try {
    const method = METHODS[record.method];
    if (!method) throw new Error(`unknown method ${record.method}`);
    put({ id: record.id, result: method(params) });
  } catch (err) {
    put({ id: record.id, error: { code: -32600, message: (err as Error).message } });
  }
});
