import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Asker, listen, pause, pieces, put, Store } from "../../../packages/daemon/dist/agent/providers/fake/lines.js";

const store = new Store("codex");
const signedOut = join(process.env.FAKE_AGENT_HOME, "signed-out-codex");
const asker = new Asker(false);
const threads = new Map();
const active = new Map();
const servers = new Map([["files", { enabled: true, auth: "unsupported" }], ["tracker", { enabled: true, auth: "notLoggedIn" }]]);
let terminals = [];
let remote = "disabled";
let resetsAt = 0;

const now = () => Math.floor(Date.now() / 1000);
const notify = (method, params) => put({ method, params });
const usage = (totalTokens) => ({ totalTokens, inputTokens: totalTokens - 20, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 20, reasoningOutputTokens: 0 });

function threadView(id, saved, turns) {
  return {
    id, sessionId: id, forkedFromId: null, parentThreadId: saved.parent ?? null, preview: "", ephemeral: saved.ephemeral === true, section: null, sectionEnteredAt: null, projectId: null, historyMode: "legacy",
    modelProvider: "openai", model: "fake-large", reasoningEffort: "medium", createdAt: saved.updatedAt, updatedAt: saved.updatedAt, recencyAt: null, status: { type: "idle" }, path: null, cwd: saved.cwd,
    cliVersion: "0.0.0", originator: null, source: "appServer", threadSource: null, agentNickname: null, agentRole: null, gitInfo: null, name: saved.name ?? null, turns,
  };
}

function opened(id, saved, turns, params) {
  saved.rules = params.developerInstructions ?? saved.rules ?? null;
  return {
    thread: threadView(id, saved, turns), model: params.model ?? "fake-large", modelProvider: "openai", serviceTier: null, disabledPluginIds: [], cwd: saved.cwd, instructionSources: [],
    approvalPolicy: params.approvalPolicy ?? "on-request", approvalsReviewer: "user", sandbox: { type: "readOnly", networkAccess: false }, reasoningEffort: "medium",
  };
}

const turnView = (id, status, items = [], error = null) => ({ id, clientTurnId: null, rootTurnId: null, items, itemsView: "full", status, error, startedAt: now(), completedAt: status === "inProgress" ? null : now(), durationMs: null });
const message = (id, text) => ({ type: "agentMessage", moderation: null, id, text, phase: null, memoryCitation: null, delivery: null, questions: null, fileEnvironment: null });
const command = (id, cwd, line, status, output) => ({ type: "commandExecution", id, pluginId: null, scriptPath: null, command: line, cwd, processId: null, source: "agent", status, commandActions: [], aggregatedOutput: output, exitCode: output === null ? null : 0, durationMs: null });
const collab = (id, threadId, child, status, state) => ({ type: "collabAgentToolCall", id, tool: "spawnAgent", status, senderThreadId: threadId, receiverThreadIds: [child], prompt: "Look at the files", model: null, reasoningEffort: null, agentsStates: { [child]: { status: state, message: state === "completed" ? "The child is done" : null } } });

async function answer(requestId, params) {
  const { threadId } = params;
  const saved = threads.get(threadId);
  const turn = { id: randomUUID(), stopped: false, extra: [], steered: (input, clientId) => {
    const item = { type: "userMessage", id: randomUUID(), clientId: clientId ?? null, content: input };
    emit(false, item);
    emit(true, item);
  } };
  active.set(threadId, turn);
  const items = [];
  const place = { threadId, turnId: turn.id };
  const said = params.input.filter((part) => part.type === "text").map((part) => part.text).join("\n");
  const emitOn = (spot, done, item) => notify(done ? "item/completed" : "item/started", { ...spot, item, ...(done ? { completedAtMs: Date.now() } : { startedAtMs: Date.now() }) });
  const emit = (done, item) => {
    if (done) items.push(item);
    emitOn(place, done, item);
  };
  const say = async (reply) => {
    const id = randomUUID();
    emit(false, message(id, ""));
    for (const delta of pieces(reply)) {
      if (turn.stopped) return;
      notify("item/agentMessage/delta", { ...place, itemId: id, delta });
      await pause(3);
    }
    emit(true, message(id, reply));
  };
  const approve = async (method, extra) => {
    const { id, answer: reply } = asker.ask(method, { ...place, startedAtMs: Date.now(), reason: null, ...extra });
    const { decision } = await reply;
    notify("serverRequest/resolved", { threadId, requestId: id });
    if (decision === "cancel") turn.stopped = true;
    return String(decision).startsWith("accept");
  };
  put({ id: requestId, result: { turn: turnView(turn.id, "inProgress") } });
  notify("turn/started", { threadId, turn: turnView(turn.id, "inProgress") });
  const user = { type: "userMessage", id: randomUUID(), clientId: params.clientUserMessageId ?? null, content: params.input };
  emit(false, user);
  emit(true, user);
  const recalled = saved.turns.flatMap((past) => past.items).filter(({ type }) => type === "userMessage").map(({ content }) => content.map((part) => part.text ?? "").join("\n"));
  const planning = params.collaborationMode?.mode === "plan";
  let failure = null;
  if (/\bthink\b/.test(said)) {
    const id = randomUUID();
    emit(false, { type: "reasoning", id, summary: [], content: [] });
    notify("item/reasoning/summaryTextDelta", { ...place, itemId: id, delta: "Weighing the options", summaryIndex: 0 });
    emit(true, { type: "reasoning", id, summary: ["Weighing the options"], content: [] });
  }
  if (/\blist\b/.test(said)) notify("turn/plan/updated", { ...place, explanation: null, plan: [{ step: "Read the file", status: "completed" }, { step: "Change the line", status: "inProgress" }] });
  if (/\bpropose\b/.test(said) && planning) {
    const id = randomUUID();
    emit(false, { type: "plan", id, text: "" });
    emit(true, { type: "plan", id, text: "# The plan\n\n1. Change note.txt" });
  }
  if (/\bedit\b/.test(said)) {
    const id = randomUUID();
    const path = join(saved.cwd, "note.txt");
    const old = existsSync(path) ? readFileSync(path, "utf8").split("\n")[1] : null;
    const changes = [old === null ? { path, kind: { type: "add" }, diff: "first\nchanged\n" } : { path, kind: { type: "update", move_path: null }, diff: `@@ -1,2 +1,2 @@\n first\n-${old}\n+changed\n` }];
    emit(false, { type: "fileChange", id, changes, status: "inProgress" });
    const allowed = params.approvalPolicy === "never" || (await approve("item/fileChange/requestApproval", { itemId: id, grantRoot: null }));
    if (allowed) writeFileSync(path, "first\nchanged\n");
    emit(true, { type: "fileChange", id, changes, status: allowed ? "completed" : "declined" });
  }
  if (/\bdelegate\b/.test(said)) {
    const id = randomUUID();
    const child = randomUUID();
    const spot = { threadId: child, turnId: randomUUID() };
    emit(false, collab(id, threadId, child, "inProgress", "running"));
    notify("thread/started", { thread: threadView(child, { cwd: saved.cwd, updatedAt: now(), parent: threadId }, []) });
    emitOn(spot, false, command("c1", saved.cwd, "echo child", "inProgress", null));
    emitOn(spot, true, command("c1", saved.cwd, "echo child", "completed", "child\n"));
    emitOn(spot, true, message("m1", "The child is done"));
    emit(true, collab(id, threadId, child, "completed", "completed"));
  }
  if (/\bbackground\b/.test(said)) terminals = [{ itemId: randomUUID(), processId: "p1", command: "sleep 600", cwd: saved.cwd, osPid: null, cpuPercent: null, rssKb: null }];
  if (/\bchoose\b/.test(said)) {
    const { id, answer: reply } = asker.ask("item/tool/requestUserInput", { ...place, itemId: randomUUID(), questions: [{ id: "q1", header: "Color", question: "Which color?", isOther: true, isSecret: false, options: [{ label: "Red", description: "warm" }, { label: "Blue", description: "cold" }] }], isBlocking: true, autoResolutionMs: null });
    const { answers } = await reply;
    notify("serverRequest/resolved", { threadId, requestId: id });
    await say(`You chose ${answers?.q1?.answers?.[0] ?? "nothing"}`);
  }
  if (/\bslow\b/.test(said)) for (let i = 0; i < 400 && !turn.stopped && turn.extra.length === 0; i += 1) await pause(25);
  if (/\bexhaust\b/.test(said) && resetsAt < now()) {
    if (resetsAt === 0) {
      resetsAt = now() + Number(process.env.FAKE_LIMIT_SECONDS ?? 2);
      notify("account/rateLimits/updated", { rateLimits: limits() });
      failure = { message: "You've hit your usage limit", codexErrorInfo: "usageLimitExceeded", additionalDetails: null, misalignment: null };
    }
  }
  if (!turn.stopped && !failure) {
    const roots = params.sandboxPolicy?.writableRoots ?? [];
    const notes = [params.input.some((part) => part.type === "image") ? "[image]" : "", ...params.input.filter((part) => part.type === "mention").map((part) => `[file ${basename(part.path)}]`), ...params.input.filter((part) => part.type === "skill").map((part) => `[skill ${part.name}]`), ...turn.extra.map((extra) => `[also ${extra}]`), roots.length ? `[folders ${roots.map((root) => basename(root)).join(",")}]` : "", params.cwd ? `[in ${basename(params.cwd)}]` : "", saved.rules ? "[rules by system prompt]" : "", /\brecall\b/.test(said) ? `[knows ${recalled.join(" | ")}]` : ""].filter(Boolean);
    await say([`Echo (${params.model ?? "fake-large"}, ${planning ? "plan" : params.approvalPolicy}): ${said}`, ...notes].join(" "));
  }
  notify("thread/tokenUsage/updated", { ...place, tokenUsage: { total: usage(1200), last: usage(1200), modelContextWindow: 200000 } });
  const status = failure ? "failed" : turn.stopped ? "interrupted" : "completed";
  saved.turns.push(turnView(turn.id, status, items, failure));
  saved.updatedAt = now();
  if (!saved.ephemeral) store.save(threadId, saved);
  active.delete(threadId);
  notify("turn/completed", { threadId, turn: turnView(turn.id, status, [], failure) });
}

const model = (id, displayName, isDefault) => ({ id, model: id, upgrade: null, upgradeInfo: null, availabilityNux: null, displayName, description: `${displayName} model`, modelSpecialty: null, hidden: false, supportedReasoningEfforts: ["low", "medium", "high"].map((reasoningEffort) => ({ reasoningEffort, description: "" })), defaultReasoningEffort: "medium", inputModalities: ["text", "image"], supportsPersonality: false, multiAgentVersion: null, additionalSpeedTiers: [], serviceTiers: [], defaultServiceTier: null, availableAccessPrograms: null, isDefault });
const limits = () => ({ limitId: null, limitName: null, normalModelSlug: null, primary: { usedPercent: resetsAt ? 100 : 12, windowDurationMins: 300, resetsAt: resetsAt || now() + 3600 }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: now() + 86400 }, credits: null, individualLimit: null, spendControlReached: null, planType: null, rateLimitReachedType: null });

function threadOf(id) {
  const saved = threads.get(id) ?? store.all()[id];
  if (!saved) throw new Error(`no rollout found for thread id ${id}`);
  threads.set(id, saved);
  return saved;
}

function fresh(params, saved) {
  const id = randomUUID();
  threads.set(id, saved);
  if (!saved.ephemeral && saved.turns.length > 0) store.save(id, saved);
  return opened(id, saved, params.excludeTurns ? [] : saved.turns, params);
}

const remoteView = () => ({ status: remote, serverName: "this computer", installationId: "i1", environmentId: remote === "connected" ? "e1" : null });

const METHODS = {
  initialize: () => ({ userAgent: "fake", codexHome: process.env.CODEX_HOME ?? "/tmp", platformFamily: "unix", platformOs: "macos" }),
  "account/read": () => ({ account: existsSync(signedOut) ? null : { type: "apiKey" }, userId: null, requiresOpenaiAuth: true }),
  "account/rateLimits/read": () => ({ rateLimits: limits() }),
  "model/list": () => ({ data: [model("fake-large", "Fake Large", true), model("fake-small", "Fake Small", false)], nextCursor: null }),
  "collaborationMode/list": () => ({ data: [{ name: "Plan", mode: "plan", model: null, reasoning_effort: null }, { name: "Default", mode: "default", model: null, reasoning_effort: null }] }),
  "skills/list": () => ({ data: [{ cwd: "/", errors: [], skills: [{ name: "tidy", description: "Tidies up", enabled: true, path: "/skills/tidy/SKILL.md", scope: "user" }] }] }),
  "thread/start": (params) => fresh(params, { cwd: params.cwd, name: null, updatedAt: now(), turns: [], ephemeral: params.ephemeral === true }),
  "thread/resume": (params) => opened(params.threadId, threadOf(params.threadId), threadOf(params.threadId).turns, params),
  "thread/fork"(params) {
    const source = structuredClone(threadOf(params.threadId));
    const at = params.lastTurnId ? source.turns.findIndex(({ id }) => id === params.lastTurnId) : source.turns.length - 1;
    if (params.lastTurnId && at < 0) throw new Error("turn not found");
    return fresh(params, { ...source, turns: source.turns.slice(0, at + 1), ephemeral: params.ephemeral === true });
  },
  "thread/unsubscribe": () => ({ status: "unsubscribed" }),
  "thread/list": (params) => ({ data: Object.entries(store.all()).filter(([, saved]) => saved.cwd === params.cwd).map(([id, saved]) => threadView(id, saved, [])), nextCursor: null, backwardsCursor: null }),
  "thread/compact/start": ({ threadId }) => {
    setImmediate(() => {
      const turn = turnView(randomUUID(), "inProgress");
      const item = { type: "contextCompaction", id: randomUUID() };
      notify("turn/started", { threadId, turn });
      notify("item/completed", { threadId, turnId: turn.id, item, completedAtMs: Date.now() });
      threadOf(threadId).turns.push({ ...turn, status: "completed", items: [item] });
      notify("turn/completed", { threadId, turn: { ...turn, status: "completed" } });
    });
    return {};
  },
  "thread/backgroundTerminals/list": () => ({ data: terminals, nextCursor: null }),
  "thread/backgroundTerminals/terminate"({ processId }) {
    const before = terminals.length;
    terminals = terminals.filter((item) => item.processId !== processId);
    return { terminated: terminals.length < before };
  },
  "turn/steer"(params) {
    const turn = active.get(params.threadId);
    if (turn?.id !== params.expectedTurnId) throw new Error("no active turn to steer");
    turn.extra.push(params.input.map((part) => part.text ?? "").join("\n"));
    turn.steered(params.input, params.clientUserMessageId);
    return { turnId: turn.id };
  },
  "turn/interrupt"({ threadId }) {
    const turn = active.get(threadId);
    if (turn) turn.stopped = true;
    return {};
  },
  "mcpServerStatus/list": () => ({ data: [...servers].map(([name, { enabled, auth }]) => ({ name, authStatus: auth, resources: [], resourceTemplates: [], runtimeStatus: !enabled ? "disabled" : auth === "notLoggedIn" ? "authenticationRequired" : "connected", tools: enabled && auth !== "notLoggedIn" ? { look: { name: "look", inputSchema: { type: "object" } } } : {} })), nextCursor: null }),
  "config/value/write"({ keyPath, value }) {
    const [, name, key] = keyPath.split(".");
    if (key === "enabled") servers.get(name).enabled = value;
    return { status: "ok", version: "1", filePath: "/tmp/config.toml", overriddenMetadata: null };
  },
  "config/mcpServer/reload": () => ({}),
  "mcpServer/oauth/login"({ name }) {
    setTimeout(() => {
      servers.get(name).auth = "oAuth";
      notify("mcpServer/oauthLogin/completed", { name, success: true, error: null });
    }, 50);
    return { authorizationUrl: "https://example.com/authorize", loginId: null };
  },
  "remoteControl/enable"() {
    remote = "connecting";
    setTimeout(() => {
      remote = "connected";
      notify("remoteControl/status/changed", remoteView());
    }, 80);
    return remoteView();
  },
  "remoteControl/disable"() {
    remote = "disabled";
    return remoteView();
  },
  "remoteControl/status/read": remoteView,
  "remoteControl/pairing/start": () => ({ pairingCode: "pair-1", manualPairingCode: "ABCD-EFGH", environmentId: "e1", expiresAt: now() + 600 }),
};

listen((record) => {
  if (asker.take(record) || record.id === undefined) return;
  const params = record.params ?? {};
  if (record.method === "turn/start") return void answer(record.id, params);
  try {
    const run = METHODS[record.method];
    if (!run) throw new Error(`unknown method ${record.method}`);
    put({ id: record.id, result: run(params) });
  } catch (err) {
    put({ id: record.id, error: { code: -32600, message: err.message } });
  }
});
