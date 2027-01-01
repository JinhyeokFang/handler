import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { conversationRead, conversationSearch } from "../ext/conversations.js";
import type { ExtHost } from "../ext/host.js";
import { Indexer } from "./indexer.js";
import { Searcher } from "./searcher.js";
import { searchIndex } from "./service.js";

const AT = "2026-12-01T00:00:00.000Z";
const MS = Date.parse(AT);
const ID = "019c625b-b900-7000-8000-000000000001";
const OLD = "019c625b-b900-7000-8000-000000000002";
const WORDS = ["CODEX_HOME", "GEMINI_CLI_HOME", "QWEN_HOME", "QWEN_RUNTIME_DIR", "KIMI_CODE_HOME", "GROK_HOME", "CLINE_DIR", "CLINE_DATA_DIR", "CLINE_SESSION_DATA_DIR", "HERMES_HOME", "OPENCODE_DB", "KILO_DB", "XDG_DATA_HOME", "XDG_STATE_HOME", "MASTRA_DB_PATH", "MASTRA_APP_DATA_DIR", "CLAUDE_CONFIG_DIR", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "PI_CONFIG_DIR", "PATH"];

const lines = (...entries: object[]) => entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
const codex = (id: string, source: unknown, text: string) =>
  lines(
    { timestamp: AT, type: "session_meta", payload: { id, session_id: id, timestamp: AT, cwd: "/work/codex", originator: "codex_cli", cli_version: "1", source } },
    { timestamp: AT, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>\n<cwd>/work/codex</cwd> umbrella\n</environment_context>" }] } },
    { timestamp: AT, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } },
    { timestamp: "2026-12-01T00:00:01.000Z", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "the umbrella is red" }] } },
    { timestamp: AT, type: "response_item", payload: { type: "function_call_output", call_id: "c", output: "umbrella.txt" } },
  );

function place(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "handler-other-agents-"));
  const homeKey = process.platform === "win32" ? "USERPROFILE" : "HOME";
  const before = Object.fromEntries([homeKey, ...WORDS].map((key) => [key, process.env[key]]));
  for (const key of WORDS) if (key !== "PATH") delete process.env[key];
  process.env[homeKey] = home;
  const opened: { close(): void }[] = [searchIndex.stores];
  t.after(async () => {
    for (const each of opened) each.close();
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });
  const put = (path: string, text: string | Buffer) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);
  };
  return { home, put, opened };
}

function writeTalks(put: (path: string, text: string | Buffer) => void) {
  put(`.codex/sessions/2026/12/01/rollout-2026-12-01T00-00-00-${ID}.jsonl`, codex(ID, "cli", "find my umbrella"));
  put(`.codex/archived_sessions/rollout-2026-12-01T00-00-00-${OLD}.jsonl.zst`, zstdCompressSync(Buffer.from(codex(OLD, "cli", "pack the umbrella"))));
  put(".codex/sessions/2026/12/01/rollout-2026-12-01T00-00-00-019c625b-b900-7000-8000-000000000003.jsonl", codex("019c625b-b900-7000-8000-000000000003", { subagent: "review" }, "hidden umbrella"));
  put(".gemini/tmp/repo/.project_root", "/work/gemini");
  put(".gemini/tmp/repo/chats/session-2026-12-01T00-00-gem.jsonl", lines({ sessionId: "gem-1", projectHash: "h", startTime: AT, kind: "main" }, { id: "1", timestamp: AT, type: "user", content: [{ text: "gemini umbrella" }] }, { $set: { summary: "Gemini title" } }));
  put(".gemini/tmp/repo/chats/session-2026-11-01T00-00-old.json", JSON.stringify({ sessionId: "gem-0", projectHash: "h", startTime: AT, messages: [{ id: "1", timestamp: AT, type: "user", content: "older umbrella" }] }, null, 2));
  put(".qwen/projects/-work-qwen/chats/qwen-1.jsonl", lines({ uuid: "1", parentUuid: null, sessionId: "qwen-1", timestamp: AT, type: "user", cwd: "/work/qwen", message: { role: "user", parts: [{ text: "qwen umbrella" }] } }));
  for (const agent of ["pi", "omp"]) {
    put(`.${agent}/agent/sessions/--work--/2026_${agent}-1.jsonl`, lines({ type: "session", version: 3, id: `${agent}-1`, timestamp: AT, cwd: `/work/${agent}` }, { type: "message", id: "a", parentId: null, timestamp: AT, message: { role: "user", content: `${agent} umbrella` } }, { type: "session_info", id: "b", parentId: "a", timestamp: AT, name: `${agent} title` }));
  }
  put(".kimi-code/sessions/wd_repo/session_1/agents/main/wire.jsonl", lines({ type: "metadata", protocol_version: "1.5", created_at: MS }, { type: "context.append_message", time: MS, message: { role: "user", content: [{ type: "text", text: "kimi umbrella" }], toolCalls: [], origin: { kind: "user" } } }, { type: "context.append_loop_event", time: MS, event: { type: "content.part", part: { type: "text", text: "a wet umbrella" } } }));
  put(".kimi-code/sessions/wd_repo/session_1/state.json", JSON.stringify({ title: "Kimi title" }));
  put(".kimi-code/session_index.jsonl", lines({ sessionId: "session_1", sessionDir: "x", workDir: "/work/kimi" }));
  put(".local/state/maki/sessions/maki-1.jsonl", lines({ t: "header", v: 3, id: "maki-1", model: "m", cwd: "/work/maki", created_at: 1 }, { t: "msg", d: { role: "user", content: [{ type: "text", text: "maki umbrella" }] } }, { t: "meta", title: "Maki title", token_usage: {}, updated_at: 1 }));
  put(".grok/sessions/%2Fwork/grok-1/chat_history.jsonl", lines({ type: "system", content: "umbrella rules" }, { type: "user", content: [{ type: "text", text: "<user_query>\ngrok umbrella\n</user_query>" }] }, { type: "assistant", content: "yes" }));
  put(".grok/sessions/%2Fwork/grok-1/summary.json", JSON.stringify({ info: { id: "grok-1", cwd: "/work/grok" }, session_summary: "", generated_title: "Grok title" }));
  put(".cline/data/sessions/cline-1/cline-1.messages.json", JSON.stringify({ version: 1, updated_at: AT, sessionId: "cline-1", messages: [{ role: "user", content: [{ type: "text", text: "cline umbrella" }], ts: MS }] }, null, 2));
  put(".cline/data/sessions/cline-1/cline-1.json", JSON.stringify({ version: 1, session_id: "cline-1", cwd: "/work/cline", prompt: "cline umbrella", metadata: { title: "Cline title" } }));
}

function writeStores(home: string) {
  const open = (path: string) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    return new DatabaseSync(join(home, path));
  };
  const kilo = open(".local/share/kilo/kilo.db");
  kilo.exec("create table session(id text primary key, parent_id text, directory text, title text); create table message(id text primary key, session_id text, time_created integer, data text); create table part(id text primary key, message_id text, session_id text, time_created integer, data text)");
  kilo.exec(`insert into session values('ses_kilo', null, '/work/kilo', 'Kilo title'), ('ses_child', 'ses_kilo', '/work/kilo', 'child')`);
  for (const session of ["ses_kilo", "ses_child"]) {
    kilo.prepare("insert into message values(?, ?, ?, ?)").run(`m_${session}`, session, MS, JSON.stringify({ role: "user" }));
    kilo.prepare("insert into part values(?, ?, ?, ?, ?)").run(`p_${session}`, `m_${session}`, session, MS, JSON.stringify({ type: "text", text: 'kilo "umbrella" 100%' }));
  }
  kilo.close();
  const opencode = open(".local/share/opencode/opencode.db");
  opencode.exec("create table session_v2(id text primary key, parent_id text, directory text, title text); create table session_message(id text primary key, session_id text, type text, seq integer, time_created integer, data text); create table session_part(message_id text, session_id text, ordinal integer, type text, time_created integer, data text)");
  opencode.exec("insert into session_v2 values('ses_open', null, '/work/open', 'Open title')");
  const message = opencode.prepare("insert into session_message values(?, 'ses_open', ?, ?, ?, ?)");
  message.run("m1", "user", 1, MS, JSON.stringify({ text: "open umbrella" }));
  message.run("m2", "assistant", 2, MS + 1, JSON.stringify({ agent: "build" }));
  opencode.prepare("insert into session_part values('m2', 'ses_open', 0, 'text', ?, ?)").run(MS + 2, JSON.stringify({ type: "text", text: "closed umbrella" }));
  opencode.close();
  const hermes = open(".hermes/state.db");
  hermes.exec("create table sessions(id text primary key, title text, cwd text); create table messages(id integer primary key, session_id text, role text, content text, timestamp real, active integer default 1, compacted integer default 0)");
  hermes.exec(`insert into sessions values('hermes-1', 'Hermes title', '/work/hermes'); insert into messages(session_id, role, content, timestamp) values('hermes-1', 'user', 'hermes umbrella', ${MS / 1000})`);
  hermes.close();
  process.env.MASTRA_DB_PATH = join(home, "mastra.db");
  const mastra = open("mastra.db");
  mastra.exec("create table mastra_threads(id text primary key, resourceId text, title text); create table mastra_messages(id text primary key, thread_id text, content text, role text, type text, createdAt text)");
  mastra.exec("insert into mastra_threads values('mastra-1', 'r', 'Mastra title')");
  mastra.prepare("insert into mastra_messages values('m', 'mastra-1', ?, 'user', 'v2', ?)").run(JSON.stringify({ format: 2, parts: [{ type: "text", text: "mastra umbrella" }] }), AT);
  mastra.close();
}

const host = { sessionPanes: () => new Map([[ID, "w1:p1"]]) } as unknown as ExtHost;
const FILES: [string, string, string, string | null][] = [
  ["cline", "cline-1", "Cline title", "/work/cline"],
  ["codex", ID, "find my umbrella", "/work/codex"],
  ["codex", OLD, "pack the umbrella", "/work/codex"],
  ["gemini", "gem-0", "older umbrella", "/work/gemini"],
  ["gemini", "gem-1", "Gemini title", "/work/gemini"],
  ["grok", "grok-1", "Grok title", "/work/grok"],
  ["kimi", "session_1", "Kimi title", "/work/kimi"],
  ["maki", "maki-1", "Maki title", "/work/maki"],
  ["omp", "omp-1", "omp title", "/work/omp"],
  ["pi", "pi-1", "pi title", "/work/pi"],
  ["qwen", "qwen-1", "qwen umbrella", "/work/qwen"],
];
const STORES: [string, string, string, string | null][] = [
  ["hermes", "hermes-1", "Hermes title", "/work/hermes"],
  ["kilo", "ses_kilo", "Kilo title", "/work/kilo"],
  ["mastracode", "mastra-1", "Mastra title", null],
  ["opencode", "ses_open", "Open title", "/work/open"],
];
const sorted = <T extends unknown[]>(rows: T[]) => [...rows].sort((a, b) => `${a[0]} ${a[1]}`.localeCompare(`${b[0]} ${b[1]}`));

test("talks kept by other agents are in the index with their agent, title and folder", async (t) => {
  const { home, put, opened } = place(t);
  writeTalks(put);
  put(".codex/archived_sessions/rollout-2026-12-01T00-00-00-broken.jsonl.zst", "umbrella");
  put(".codex/sessions/rollout-2026-12-01T00-00-00-odd.jsonl", lines({ type: "session_meta" }, { type: "response_item" }, { timestamp: AT, type: "response_item", payload: { type: "message", role: "user", content: 7 } }));
  put(".kimi-code/sessions/wd_repo/session_2/agents/main/wire.jsonl", lines({ type: "context.append_message", time: MS }, { type: "context.append_loop_event", time: MS, event: { type: "content.part" } }));
  put(".cline/data/sessions/cline-2/cline-2.messages.json", JSON.stringify({ messages: [null, "umbrella"] }));
  put(".cline/data/sessions/cline-2/cline-2.json", JSON.stringify({ metadata: { title: 3 }, cwd: [] }));
  put(".grok/sessions/%2Fwork/grok-2/summary.json", "{");
  put(".grok/sessions/%2Fwork/grok-2/chat_history.jsonl", "not json\n");
  const path = join(home, "index", "v1.db");
  let ready = false;
  const indexer = new Indexer(path, (state) => (ready = state.state === "ready"));
  const searcher = new Searcher(path);
  opened.push(indexer, searcher);
  indexer.start();
  for (let wait = 0; !ready && wait < 500; wait += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  const { sessions } = searcher.chats({ query: "umbrella", limit: 40, perSession: 3, path: null })!;
  assert.deepEqual(sorted(sessions.map(({ agent, id, title, cwd }) => [agent, id, title, cwd])), FILES);
  const found = sessions.find(({ id }) => id === ID)!;
  assert.deepEqual(found.hits.map(({ who, text }) => [who, text]), [["claude", "the umbrella is red"], ["user", "find my umbrella"], ["notice", "<environment_context> <cwd>/work/codex</cwd> umbrella </environment_context>"]]);
  assert.equal(sessions.find(({ id }) => id === OLD)!.hits.length, 3);
  assert.deepEqual(sessions.find(({ agent }) => agent === "grok")!.hits.map(({ text }) => text), ["grok umbrella"]);
});

test("without an index every agent's files and databases are searched and one talk is read whole", async (t) => {
  const { home, put } = place(t);
  writeTalks(put);
  writeStores(home);
  const found = await conversationSearch(host, { query: "umbrella" });
  assert.deepEqual(sorted(found.results.map(({ agent, session_id, title, cwd }) => [agent, session_id, title, cwd])), sorted([...FILES, ...STORES]));
  assert.equal(found.total, FILES.length + STORES.length);
  assert.equal(found.results.find(({ session_id }) => session_id === ID)!.pane_id, "w1:p1");
  assert.equal(found.results.find(({ agent }) => agent === "mastracode")!.last_at, AT);
  assert.equal(found.results.find(({ agent }) => agent === "mastracode")!.opens, false);
  const read = async (id: string) => {
    const { path } = found.results.find(({ session_id }) => session_id === id)!;
    return (await conversationRead({ path, session_id: id })).messages.map(({ who, text }) => [who, text]);
  };
  assert.deepEqual((await read(OLD)).slice(1), [["user", "pack the umbrella"], ["claude", "the umbrella is red"], ["tool", "umbrella.txt"]]);
  assert.deepEqual(await read("ses_open"), [["user", "open umbrella"], ["claude", "closed umbrella"]]);
  assert.deepEqual(await read("ses_kilo"), [["user", 'kilo "umbrella" 100%']]);
  assert.deepEqual((await conversationSearch(host, { query: '"umbrella" 100%' })).results.map(({ session_id }) => session_id), ["ses_kilo"]);
  await assert.rejects(conversationRead({ path: join(home, "other.jsonl"), session_id: "x" }));
});

test("names inside a database record aren't matches, and a file that can't be read doesn't stop the others", async (t) => {
  const { home, put } = place(t);
  writeStores(home);
  const kilo = new DatabaseSync(join(home, ".local/share/kilo/kilo.db"));
  const add = kilo.prepare("insert into part values(?, 'm_ses_kilo', 'ses_kilo', ?, ?)");
  kilo.exec("begin");
  for (let index = 0; index < 6000; index += 1) add.run(`t${index}`, MS + 10 + index, JSON.stringify({ type: "tool", state: { status: "completed", output: "fine" } }));
  kilo.exec("commit");
  add.run("old", MS + 1, JSON.stringify({ type: "text", text: "check the status page" }));
  add.run("broken", MS + 2, "status {");
  kilo.close();
  const found = async (query: string, kept?: string) => (await conversationSearch(host, { query, ...(kept ? { kept } : {}) })).results.map(({ agent, count }) => [agent, count]);
  assert.deepEqual(await found("status"), [["kilo", 1]]);
  assert.deepEqual(await found("umbrella", "files"), []);
  put(".codex/sessions/rollout-2026-12-01T00-00-00-" + ID + ".jsonl", codex(ID, "cli", "find my umbrella"));
  put(".gemini/tmp/repo/chats/session-locked.json", "{}");
  if (process.platform !== "win32") chmodSync(join(home, ".gemini/tmp/repo/chats/session-locked.json"), 0);
  assert.deepEqual(await found("find my umbrella"), [["codex", 1]]);
  assert.deepEqual((await found("umbrella", "databases")).map(([agent]) => agent).sort(), ["hermes", "kilo", "mastracode", "opencode"]);
});

test("moved folders are followed, an archived talk is only read, and reading starts around the found words", async (t) => {
  const { home, put } = place(t);
  process.env.PI_CODING_AGENT_DIR = join(home, "pi");
  process.env.PI_CODING_AGENT_SESSION_DIR = join(home, "talks");
  process.env.KILO_DB = join(home, "kilo.db");
  const pi = (id: string) => lines({ type: "session", version: 3, id, timestamp: AT, cwd: "/work/pi" }, { type: "message", id: "a", parentId: null, timestamp: AT, message: { role: "user", content: "moved lamp" } });
  put("pi/sessions/--work--/2026_moved.jsonl", pi("moved"));
  put("talks/2026_flat.jsonl", pi("flat"));
  const kilo = new DatabaseSync(join(home, "kilo.db"));
  kilo.exec("create table session(id text primary key, parent_id text, directory text, title text); create table message(id text primary key, session_id text, time_created integer, data text); create table part(id text primary key, message_id text, session_id text, time_created integer, data text)");
  kilo.exec(`insert into session values('ses', null, '/work', 'Kilo'); insert into message values('m', 'ses', ${MS}, '{"role":"user"}'); insert into part values('p', 'm', 'ses', ${MS}, '{"type":"text","text":"moved lamp"}')`);
  kilo.close();
  assert.deepEqual((await conversationSearch(host, { query: "moved lamp" })).results.map(({ session_id }) => session_id).sort(), ["flat", "moved", "ses"]);

  if (process.platform !== "win32") {
    put("bin/codex", "#!/bin/sh\n");
    chmodSync(join(home, "bin/codex"), 0o755);
    process.env.PATH = `${join(home, "bin")}:${process.env.PATH}`;
  }
  const said = (index: number) => ({ timestamp: new Date(MS + index).toISOString(), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: index === 50 ? "the  blue\nlamp is here" : `line ${index}` }] } });
  put(`.codex/archived_sessions/rollout-2026-12-01T00-00-00-${OLD}.jsonl`, codex(OLD, "cli", "archived") + lines(...Array.from({ length: 900 }, (_, index) => said(index))));
  put(`.codex/sessions/rollout-2026-12-01T00-00-00-${ID}.jsonl`, codex(ID, "cli", "the blue lamp is on"));
  const { results } = await conversationSearch(host, { query: "blue" });
  const old = results.find(({ session_id }) => session_id === OLD)!;
  assert.equal(old.opens, false);
  if (process.platform !== "win32") assert.equal(results.find(({ session_id }) => session_id === ID)!.opens, true);
  const read = await conversationRead({ path: old.path, session_id: OLD, at: old.hits[0]!.at, near: old.hits[0]!.text });
  assert.deepEqual([read.messages.length, read.messages[read.hit!]!.text, read.total], [400, "the  blue\nlamp is here", 904]);
  assert.equal((await conversationRead({ path: old.path, session_id: OLD })).from, 504);
});
