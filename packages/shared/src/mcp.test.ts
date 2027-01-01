import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { tr } from "./i18n.js";
import { McpDesk, safeMcpPage } from "./mcp.js";

function open(t: TestContext, answer: (method: string) => object) {
  const calls: [string, Record<string, unknown>][] = [];
  const said: string[] = [];
  const desk = new McpDesk({
    request: async (method, params) => {
      if (method !== "mcp.list") calls.push([method, params]);
      return method === "mcp.list" ? { type: "mcp_list", servers: [], problems: [] } : answer(method);
    },
    place: () => ({ pane_id: "p" }),
    open: () => true,
    say: (text) => said.push(text),
    changed: () => undefined,
  });
  t.after(() => desk.close());
  return { desk, calls, said };
}

test("words after /mcp reach one server, or all of them without a name", async (t) => {
  const { desk, calls, said } = open(t, () => ({ changed: 2, failed: ["notes"] }));
  await desk.command("reconnect");
  await desk.command("enable all");
  await desk.command("disable plugin:notes:mcp");
  await desk.command("stop notes");
  assert.deepEqual(calls, [
    ["mcp.reconnect", { pane_id: "p" }],
    ["mcp.toggle", { pane_id: "p", enabled: true }],
    ["mcp.toggle", { pane_id: "p", name: "plugin:notes:mcp", enabled: false }],
  ]);
  assert.match(said[0]!, /2.*notes/);
  assert.match(said.at(-1)!, /reconnect, enable/);
});

test("a slow server keeps its own buttons busy and leaves the others free", async (t) => {
  let release = () => undefined as void;
  const { desk } = open(t, () => new Promise((resolve) => (release = () => resolve({ status: "connected" }))));
  const slow = desk.reconnect("slow");
  assert.deepEqual([desk.isBusy("slow"), desk.isBusy("notes")], [true, false]);
  assert.equal(await desk.reconnect("slow"), false);
  release();
  await slow;
  assert.equal(desk.isBusy("slow"), false);
});

test("a session that ends stops the waiting", async (t) => {
  let asked = 0;
  const desk = new McpDesk({
    request: async () => {
      asked += 1;
      if (asked > 1) throw new Error(tr("mcp.session_ended"));
      return { type: "mcp_list", servers: [{ name: "notes", status: "needs-auth", signing: true }], problems: [] };
    },
    place: () => ({ pane_id: "p" }),
    open: () => true,
    say: () => undefined,
    changed: () => undefined,
  });
  t.after(() => desk.close());
  await desk.load();
  await new Promise((resolve) => setTimeout(resolve, 2_600));
  assert.equal(asked, 2);
  assert.equal(desk.list, null);
  assert.equal(desk.problem, tr("mcp.session_ended"));
});

test("only https pages and pages on this computer are opened", async (t) => {
  for (const page of ["https://login.example/a?b=c", "http://localhost:3000/a", "http://127.0.0.1:1/a", "http://[::1]:1/a"]) assert.equal(safeMcpPage(page), page);
  const refused = ["file:///etc/hosts", "javascript:alert(1)", "slack://open", "http://login.example/a", "http://localhost.evil.example/a", "http://localhost@evil.example/a", "https://a.example/ -a", "https://a.example/\n", "\u0000https://a.example/", "-a Calculator", "", null, 3];
  for (const page of refused) assert.equal(safeMcpPage(page), null, String(page));
  for (const url of ["file:///etc/hosts", "-a Calculator"]) {
    const opened: string[] = [];
    const said: string[] = [];
    const desk = new McpDesk({ request: async (method) => (method === "mcp.list" ? { type: "mcp_list", servers: [], problems: [] } : { url }), place: () => ({}), open: (page) => opened.push(page) > 0, say: (text) => said.push(text), changed: () => undefined });
    t.after(() => desk.close());
    await desk.signIn("notes");
    await desk.signOut("notes");
    desk.openPage("notes", url);
    assert.deepEqual([opened, said.length, desk.pages.size], [[], 3, 0]);
  }
});

test("a typed reconnect gives the reason, and a button leaves it to the list", async (t) => {
  const { desk, said } = open(t, () => ({ status: "failed", error: "ENOENT" }));
  await desk.reconnect("notes");
  assert.match(said[0]!, /notes/);
  assert.doesNotMatch(said[0]!, /ENOENT/);
  await desk.command("reconnect notes");
  assert.match(said[1]!, /notes.*ENOENT/);
});
