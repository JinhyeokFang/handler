import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { McpList } from "@handler/shared";
import type { ClaudeProfiles } from "@handler/shared/plugin-daemon";
import { setAgentProfiles } from "../agent/runtime/profiles.js";
import type { LiveSession } from "./live.js";
import { isDenied } from "./scan.js";
import { mcpMethods, mergeServers, toolFullName, withoutSecrets } from "./mcp.js";

const HOME = process.platform === "win32" ? "USERPROFILE" : "HOME";

const realHome = process.env[HOME];
let root = "";
let cwd = "";

before(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "handler-mcp-")));
  process.env[HOME] = join(root, "home");
  cwd = join(root, "work");
  mkdirSync(join(root, "home", ".claude"), { recursive: true });
  mkdirSync(cwd);
  assert.equal(homedir(), join(root, "home"));
  writeFileSync(join(root, "home", ".claude", "settings.json"), JSON.stringify({ deniedMcpServers: [{ serverName: "shut" }, { serverName: "claude.ai Chat" }, { serverCommand: ["vault", "--api-key", "abcd1234efgh5678ijkl"] }] }));
  for (const name of ["a", "b"]) {
    mkdirSync(join(root, name));
    writeFileSync(join(root, name, ".claude.json"), JSON.stringify({ mcpServers: { notes: { type: "http", url: "https://notes.example/mcp?key=abc" }, shut: { command: "shut" }, ...(name === "b" ? { vault: { command: "vault", args: ["--api-key", "abcd1234efgh5678ijkl"] } } : {}) }, oauthAccount: { organizationUuid: "org-1" } }));
  }
});

after(() => {
  process.env[HOME] = realHome;
  rmSync(root, { recursive: true, force: true });
});

class FakeClaude {
  status = "needs-auth";
  flow: "none" | "open" = "none";
  failed = false;
  page = "https://login.example/authorize?state=s1";
  asked: string[] = [];
  login = { done: false };

  constructor(login?: { done: boolean }) {
    if (login) this.login = login;
  }

  session(paneId: string, home: string): LiveSession {
    return { paneId, cwd, profile: home, env: { CLAUDE_CONFIG_DIR: join(root, home) }, skills: [], control: (op, args) => this.control(op, args) };
  }

  finish(ok: boolean): void {
    this.flow = "none";
    this.failed = !ok;
    this.login.done = ok;
    if (ok) this.status = "connected";
  }

  async control(op: string, args: unknown[]): Promise<unknown> {
    if (op !== "getMcpStatus" && args[1] !== "") this.asked.push(op);
    switch (op) {
      case "getMcpStatus":
        return {
          mcpServers: [
            { name: "notes", status: this.status, scope: "user", source: "user", config: { type: "http", url: "https://notes.example/mcp?key=abc" }, ...(this.status === "connected" ? { tools: [{ name: "read.note", annotations: { readOnly: true } }] } : {}) },
            { name: "claude.ai Big Drive", status: "needs-auth", scope: "claudeai", source: "claudeai", config: { type: "claudeai-proxy", url: "https://x", id: "mcprs_9" } },
          ],
        };
      case "mcpAuthenticate":
        this.flow = "open";
        this.login.done = false;
        return { authUrl: this.page, requiresUserAction: true };
      case "mcpSubmitOAuthCallbackUrl":
        if (this.flow === "none") throw Object.assign(new Error("No active OAuth flow for server: notes"), this.failed ? { errorCode: "mcp_sign_in_failed" } : {});
        if (args[1] === "") throw new Error("Invalid callback URL: missing authorization code.");
        if (!String(args[1]).includes("state=s1")) throw new Error("Callback URL not accepted: it belongs to a different sign-in attempt (OAuth state mismatch)");
        this.finish(!String(args[1]).includes("error="));
        if (!this.login.done) throw new Error("OAuth error: access_denied at https://login.example/cb?code=secret1");
        return undefined;
      case "reconnectMcpServer":
        if (args[0] !== "notes") throw new Error("Server status: needs-auth");
        this.status = this.login.done ? "connected" : "needs-auth";
        if (this.status !== "connected") throw new Error("Server status: needs-auth");
        return undefined;
      case "mcpClearAuth":
        this.login.done = false;
        this.status = "needs-auth";
        return {};
      case "toggleMcpServer":
        this.status = args[1] ? (this.login.done ? "connected" : "needs-auth") : "disabled";
        if (this.status === "needs-auth") throw new Error("Server status: needs-auth");
        return undefined;
    }
    throw new Error(`unknown ${op}`);
  }
}

function desk(sessions: LiveSession[], ended: string[] = []) {
  const methods = mcpMethods({ sessions: () => sessions, ended: (paneId) => ended.includes(paneId), claudeExecutable: () => null });
  return async (method: string, params: Record<string, unknown>) => (await methods[method]!(params, {} as never)) as Record<string, unknown>;
}

const notes = (list: Record<string, unknown>) => (list as unknown as McpList).servers.find(({ name }) => name === "notes")!;

async function settled(call: ReturnType<typeof desk>, pane: string) {
  for (const end = Date.now() + 8_000; Date.now() < end; await sleep(100)) {
    const server = notes(await call("mcp.list", { pane_id: pane }));
    if (!server.signing) return server;
  }
  throw new Error("sign-in did not settle");
}

test("a list joins the running session with the saved settings", async () => {
  const claude = new FakeClaude();
  const list = (await desk([claude.session("p1", "a")])("mcp.list", { pane_id: "p1" })) as unknown as McpList;
  assert.deepEqual(
    list.servers.map(({ name, status, scope, sign_in }) => [name, status, scope, sign_in]),
    [
      ["notes", "needs-auth", "user", "oauth"],
      ["claude.ai Big Drive", "needs-auth", "claudeai", "claudeai"],
      ["shut", "blocked", "user", null],
      ["claude.ai Chat", "blocked", "claudeai", null],
    ],
  );
  assert.equal(list.servers[0]!.path, join(root, "a", ".claude.json"));
  assert.equal(list.servers[0]!.target, "https://notes.example/mcp");
});

test("a finished sign-in connects this session and others on the same account only", async () => {
  const first = new FakeClaude();
  const second = new FakeClaude(first.login);
  const other = new FakeClaude();
  const call = desk([first.session("p1", "a"), second.session("p2", "a"), other.session("p3", "b")]);
  assert.deepEqual(await call("mcp.sign_in", { pane_id: "p1", name: "notes" }), { type: "mcp_sign_in", url: "https://login.example/authorize?state=s1" });
  assert.equal(notes(await call("mcp.list", { pane_id: "p1" })).signing, true);
  first.finish(true);
  const server = await settled(call, "p1");
  assert.equal(server.status, "connected");
  assert.deepEqual(server.tools, [{ name: "read.note", full_name: "mcp__notes__read_note", read_only: true, destructive: false, open_world: false }]);
  assert.equal(second.status, "connected");
  assert.equal(other.status, "needs-auth");
  assert.deepEqual(other.asked, []);
});

test("signing in again on a connected server waits for the new sign-in", async () => {
  const claude = new FakeClaude();
  claude.finish(true);
  const call = desk([claude.session("p1", "a")]);
  await call("mcp.sign_in", { pane_id: "p1", name: "notes" });
  await sleep(1_200);
  assert.equal(notes(await call("mcp.list", { pane_id: "p1" })).signing, true);
  claude.finish(false);
  const server = await settled(call, "p1");
  assert.equal(server.status, "needs-auth");
  assert.ok(server.sign_in_error);
});

for (const [outcome, before] of [["succeeds", false], ["fails on a connected server", true]] as const) {
  test(`a list read while the sign-in ${outcome} does not show the old state as the last one`, async () => {
    const claude = new FakeClaude();
    if (before) claude.finish(true);
    const session = claude.session("p1", "a");
    let hold: Promise<void> | null = null;
    const control: LiveSession["control"] = async (op, args) => {
      const held = op === "getMcpStatus" ? hold : null;
      const answer = await session.control(op, args);
      await held;
      return answer;
    };
    const call = desk([{ ...session, control }]);
    await call("mcp.sign_in", { pane_id: "p1", name: "notes" });
    let release = () => undefined as void;
    hold = new Promise((resolve) => (release = resolve));
    const reading = call("mcp.list", { pane_id: "p1" });
    await sleep(50);
    hold = null;
    claude.finish(!before);
    await settled(call, "p1");
    release();
    assert.equal(notes(await reading).signing, true);
  });
}

test("a slow token exchange still ends in a connection", async () => {
  const claude = new FakeClaude();
  const call = desk([claude.session("p1", "a")]);
  await call("mcp.sign_in", { pane_id: "p1", name: "notes" });
  claude.flow = "none";
  setTimeout(() => (claude.login.done = true), 2_500);
  const server = await settled(call, "p1");
  assert.equal(server.status, "connected");
  assert.equal(server.sign_in_error, null);
});

test("a sign-in finished after it was cancelled still shows and reaches other sessions", async () => {
  const first = new FakeClaude();
  const second = new FakeClaude(first.login);
  const call = desk([first.session("p1", "a"), second.session("p2", "a")]);
  await call("mcp.sign_in", { pane_id: "p1", name: "notes" });
  await call("mcp.cancel_sign_in", { pane_id: "p1", name: "notes" });
  const waiting = notes(await call("mcp.list", { pane_id: "p1" }));
  assert.deepEqual([waiting.signing, waiting.watching, waiting.sign_in_error], [false, true, null]);
  first.finish(true);
  for (const end = Date.now() + 8_000; Date.now() < end && second.status !== "connected"; ) await sleep(100);
  assert.equal(second.status, "connected");
  const done = notes(await call("mcp.list", { pane_id: "p1" }));
  assert.deepEqual([done.status, done.watching], ["connected", false]);
});

test("an ended session is told apart from one that is still starting", async () => {
  const call = desk([], ["p1"]);
  await assert.rejects(call("mcp.list", { pane_id: "p1" }), { code: "mcp_session_ended" });
  await assert.rejects(call("mcp.list", { pane_id: "p2" }), { code: "mcp_no_session" });
});

test("a sign-in page that is not a safe web address is refused", async () => {
  const claude = new FakeClaude();
  const call = desk([claude.session("p1", "a")]);
  for (const page of ["file:///etc/hosts", "javascript:alert(1)", "slack://open?x=1", "http://login.example/authorize", "https://login.example/a b", "https://login.example/\n-a", " https://login.example/", "-a Calculator"]) {
    claude.page = page;
    await assert.rejects(call("mcp.sign_in", { pane_id: "p1", name: "notes" }), { code: "mcp_unsafe_page" }, page);
    assert.equal(notes(await call("mcp.list", { pane_id: "p1" })).signing, false);
  }
});

test("a pasted address finishes the sign-in, and a wrong one keeps it open", async () => {
  const claude = new FakeClaude();
  const call = desk([claude.session("p1", "a")]);
  const paste = (address: string) => call("mcp.finish_sign_in", { pane_id: "p1", name: "notes", address });
  await assert.rejects(paste("http://localhost:1/callback?code=c&state=s1"), { code: "mcp_no_sign_in" });
  await call("mcp.sign_in", { pane_id: "p1", name: "notes" });
  await assert.rejects(paste("hello"), { code: "mcp_wrong_address" });
  await assert.rejects(paste("http://localhost:1/callback?code=c&state=old"), { code: "mcp_wrong_address" });
  assert.equal(notes(await call("mcp.list", { pane_id: "p1" })).signing, true);
  await paste("http://localhost:1/callback?code=c&state=s1");
  assert.equal((await settled(call, "p1")).status, "connected");
});

test("a refused sign-in says why without the address", async () => {
  const claude = new FakeClaude();
  const call = desk([claude.session("p1", "a")]);
  await call("mcp.sign_in", { pane_id: "p1", name: "notes" });
  await call("mcp.finish_sign_in", { pane_id: "p1", name: "notes", address: "http://localhost:1/callback?error=access_denied&state=s1" });
  const server = await settled(call, "p1");
  assert.match(server.sign_in_error!, /access_denied/);
  assert.doesNotMatch(server.sign_in_error!, /secret1/);
});

test("clearing the sign-in, turning off, and turning on change the state", async () => {
  const claude = new FakeClaude();
  claude.finish(true);
  const call = desk([claude.session("p1", "a")]);
  await call("mcp.toggle", { pane_id: "p1", name: "notes", enabled: false });
  assert.equal(claude.status, "disabled");
  await call("mcp.toggle", { pane_id: "p1", name: "notes", enabled: true });
  assert.equal(claude.status, "connected");
  assert.deepEqual(await call("mcp.sign_out", { pane_id: "p1", name: "notes" }), { type: "mcp_signed_out", url: null });
  await call("mcp.toggle", { pane_id: "p1", name: "notes", enabled: false });
  await call("mcp.toggle", { pane_id: "p1", name: "notes", enabled: true });
  assert.equal(claude.status, "needs-auth");
  assert.deepEqual(await call("mcp.reconnect", { pane_id: "p1", name: "notes" }), { type: "mcp_changed", changed: 1, failed: [], status: "needs-auth", error: null });
});

test("clearing the sign-in reaches other sessions on the same account", async () => {
  const first = new FakeClaude();
  const second = new FakeClaude(first.login);
  first.finish(true);
  second.status = "connected";
  const session = second.session("p2", "a");
  let refusals = 1;
  const control: LiveSession["control"] = (op, args) => (op === "reconnectMcpServer" && refusals-- > 0 ? Promise.reject(new Error("MCP server notes is disabled")) : session.control(op, args));
  await desk([first.session("p1", "a"), { ...session, control }])("mcp.sign_out", { pane_id: "p1", name: "notes" });
  for (const end = Date.now() + 6_000; Date.now() < end && second.status === "connected"; ) await sleep(100);
  assert.equal(second.status, "needs-auth");
});

test("a blocked server refuses every action", async () => {
  const claude = new FakeClaude();
  const call = desk([claude.session("p1", "a")]);
  for (const [method, params] of [["mcp.toggle", { enabled: true }], ["mcp.reconnect", {}], ["mcp.sign_in", {}]] as const) {
    await assert.rejects(call(method, { pane_id: "p1", name: "shut", ...params }), { code: "mcp_blocked" });
  }
  assert.deepEqual(claude.asked, []);
});

test("a server blocked by a command with a key in it is shown as blocked, without the key", async () => {
  const list = (await desk([new FakeClaude().session("p1", "b")])("mcp.list", { pane_id: "p1" })) as unknown as McpList;
  assert.equal(list.servers.find(({ name }) => name === "vault")!.status, "blocked");
  assert.ok(!JSON.stringify(list).includes("abcd1234efgh5678ijkl"));
});

test("a running server that hides its command is blocked by what the settings file says", async () => {
  const asked: string[] = [];
  const control = (status: string) => async (op: string, args: unknown[]) => {
    if (op === "getMcpStatus") return { mcpServers: [{ name: "vault", status, scope: "user" }, { name: "files", status, scope: "user" }] };
    asked.push(`${op} ${args[0]}`);
    return undefined;
  };
  const base = new FakeClaude().session("p1", "b");
  const list = (await desk([{ ...base, control: control("connected") }])("mcp.list", { pane_id: "p1" })) as unknown as McpList;
  assert.deepEqual(list.servers.slice(0, 2).map(({ name, status, usable }) => [name, status, usable]), [["vault", "blocked", false], ["files", "connected", true]]);
  for (const [method, params] of [["mcp.toggle", { enabled: true }], ["mcp.reconnect", {}], ["mcp.sign_in", {}]] as const) {
    await assert.rejects(desk([{ ...base, control: control("disabled") }])(method, { pane_id: "p1", name: "vault", ...params }), { code: "mcp_blocked" });
  }
  await desk([{ ...base, control: control("disabled") }])("mcp.toggle", { pane_id: "p1", enabled: true });
  await desk([{ ...base, control: control("failed") }])("mcp.reconnect", { pane_id: "p1" });
  assert.deepEqual(asked, ["toggleMcpServer files", "reconnectMcpServer files"]);
});

test("a claude.ai connector opens the page a plugin gives, or the connector list", async (t) => {
  const claude = new FakeClaude();
  const call = desk([claude.session("p1", "a")]);
  const signIn = () => call("mcp.sign_in", { pane_id: "p1", name: "claude.ai Big Drive" });
  assert.deepEqual(await signIn(), { type: "mcp_sign_in", url: "https://claude.ai/customize/connectors" });
  const forget = setAgentProfiles("claude", { connectorPage: (id: string, profile: string | null) => `https://claude.ai/start/${profile}/${id}` } as unknown as ClaudeProfiles);
  t.after(forget);
  assert.deepEqual(await signIn(), { type: "mcp_sign_in", url: "https://claude.ai/start/a/mcpsrv_9" });
  await call("mcp.cancel_sign_in", { pane_id: "p1", name: "claude.ai Big Drive" });
  assert.deepEqual(await call("mcp.sign_out", { pane_id: "p1", name: "claude.ai Big Drive" }), { type: "mcp_signed_out", url: "https://claude.ai/customize/connectors" });
});

test("a connected connector is not signed in again by looking at its connection", async () => {
  const session = { ...new FakeClaude().session("p1", "a"), control: async () => ({ mcpServers: [{ name: "claude.ai Big Drive", status: "connected", scope: "claudeai", config: { type: "claudeai-proxy", id: "mcprs_9" } }] }) };
  const call = desk([session]);
  await assert.rejects(call("mcp.sign_in", { pane_id: "p1", name: "claude.ai Big Drive" }), { code: "mcp_signed_in" });
  assert.equal(((await call("mcp.list", { pane_id: "p1" })) as unknown as McpList).servers[0]!.signing, false);
});

test("a blocked server stays blocked while connected and is left out of turning all on", async () => {
  const asked: string[] = [];
  const server = (name: string, status: string) => ({ name, status, scope: "user", config: { command: name } });
  const control = (shut: string) => async (op: string, args: unknown[]) => {
    if (op === "getMcpStatus") return { mcpServers: [server("shut", shut), server("files", "disabled")] };
    asked.push(`${op} ${args[0]}`);
    return undefined;
  };
  const base = new FakeClaude().session("p1", "a");
  const list = (await desk([{ ...base, control: control("connected") }])("mcp.list", { pane_id: "p1" })) as unknown as McpList;
  assert.deepEqual([list.servers[0]!.status, list.servers[0]!.usable], ["blocked", false]);
  await desk([{ ...base, control: control("disabled") }])("mcp.toggle", { pane_id: "p1", enabled: true });
  await desk([{ ...base, control: control("failed") }])("mcp.reconnect", { pane_id: "p1" });
  assert.deepEqual(asked, ["toggleMcpServer files"]);
});

test("plugin servers are listed before any session has answered, and project servers wait for approval after", () => {
  const saved = { path: "/x", disabled_here: false, denied: false, approval: null };
  const known = { configured: [{ ...saved, name: "plugin:p:db", source: "plugin" as const, config: { command: "db" } }, { ...saved, name: "web", source: "project" as const, approval: "pending" as const, config: { type: "http", url: "https://web.example/mcp?key=abcdef123456" } }], denied: [], file: "" };
  assert.deepEqual(mergeServers(null, known, []).map(({ name, status, usable }) => [name, status, usable]), [["plugin:p:db", "unknown", true], ["web", "unknown", true]]);
  const [web, ...rest] = mergeServers([], known, []);
  assert.deepEqual([web!.name, web!.status, web!.usable, web!.config!.url, rest.length], ["web", "unapproved", false, "https://web.example/mcp", 0]);
});

test("names, rules, and messages", () => {
  assert.equal(toolFullName("claude.ai Big  Drive", "copy_file"), "mcp__claude_ai_Big_Drive__copy_file");
  assert.equal(toolFullName("plugin:notes:mcp", "find.page"), "mcp__plugin_notes_mcp__find_page");
  assert.ok(isDenied([{ serverUrl: "https://*.example/*" }], "x", { url: "https://a.example/mcp" }));
  assert.ok(isDenied([{ serverCommand: ["npx", "x"] }], "x", { command: "npx", args: ["x"] }));
  assert.ok(!isDenied([{ serverName: "y" }], "x", {}));
  assert.equal(withoutSecrets("failed at http://localhost:9/callback?code=abc&state=def now"), "failed at http://localhost:9/callback now");
  assert.equal(withoutSecrets("code=abc&state=def"), "code=…&state=…");
});

test("a broken entry and a refused project server are listed with the reason", () => {
  const saved = { path: "/x", config: {}, disabled_here: false, denied: false };
  const servers = mergeServers([], { configured: [{ ...saved, name: "bad", source: "user", approval: null }, { ...saved, name: "no", source: "project", approval: "rejected" }], denied: [], file: "" }, ['invalid MCP server config for "bad": url']);
  assert.deepEqual(servers.map(({ name, status, error }) => [name, status, error]), [["bad", "unknown", 'invalid MCP server config for "bad": url'], ["no", "rejected", null]]);
});
