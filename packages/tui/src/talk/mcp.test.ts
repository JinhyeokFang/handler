import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { defaultConfig } from "@handler/shared";
import { McpDesk, type McpServer } from "@handler/shared/mcp";
import { Grid } from "../grid.js";
import { press } from "../input.js";
import { Theme } from "../theme.js";
import { McpLayer } from "./mcp.js";

const URL = `https://login.example/authorize?response_type=code&client_id=0000&code_challenge=${"c".repeat(43)}&code_challenge_method=S256&redirect_uri=http%3A%2F%2Flocalhost%3A50000%2Fcallback&state=${"s".repeat(43)}`;
const server = (name: string, more: Partial<McpServer> = {}): McpServer => ({ name, status: "connected", usable: true, error: null, scope: "user", path: null, target: `https://${name}.example/mcp`, config: null, tools: [], approval: null, sign_in: null, signing: false, watching: false, sign_in_error: null, ...more });

async function open(t: TestContext, servers: McpServer[]) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const copied: string[] = [];
  let closed = false;
  const desk = new McpDesk({
    request: async (method, params) => {
      calls.push({ method, params });
      if (method === "mcp.list") return { type: "mcp_list", source: "pane", account: "default", servers, problems: [], claude_json: "/c" };
      if (method === "mcp.sign_in") {
        servers = servers.map((each) => (each.name === params.name ? { ...each, signing: true } : each));
        return { type: "mcp_sign_in", url: URL };
      }
      if (method === "mcp.sign_out") return { type: "mcp_signed_out", url: "https://claude.ai/customize/connectors" };
      if (method === "mcp.cancel_sign_in") servers = servers.map((each) => ({ ...each, signing: false }));
      return { type: "ok" };
    },
    place: () => ({ pane_id: "p1" }),
    open: () => false,
    say: () => undefined,
    changed: () => undefined,
  });
  t.after(() => desk.close());
  const layer = new McpLayer(desk, { copy: (text) => copied.push(text), close: () => (closed = true) });
  await desk.load();
  const draw = () => {
    const grid = new Grid(40, 20);
    layer.draw(grid, { x: 0, y: 0, width: 40, height: 20 }, new Theme(defaultConfig()));
    return Array.from({ length: 20 }, (_, row) => grid.line(row));
  };
  draw();
  const key = async (name: string, mods = {}, text = "") => {
    layer.key(press(name, mods, text));
    await new Promise((resolve) => setTimeout(resolve, 10));
    return draw();
  };
  return { desk, layer, draw, key, calls, copied, isClosed: () => closed };
}

test("a phone-sized screen lists the servers, their state, and the reason for a failure", async (t) => {
  const { draw } = await open(t, [server("notes", { tools: [{ name: "find", full_name: "mcp__notes__find", read_only: true, destructive: false, open_world: false }] }), server("broken", { status: "failed", error: "ENOENT: no such file" }), server("shut", { status: "blocked", usable: false })]);
  const text = draw().join("\n");
  for (const words of ["notes", "연결됨 · 도구 1개", "broken", "연결 실패 · ENOENT", "shut", "막힘"]) assert.ok(text.includes(words), words);
});

test("a blocked server offers nothing to do", async (t) => {
  const { key, calls } = await open(t, [server("shut", { status: "blocked", usable: false, sign_in: "oauth" })]);
  await key("enter");
  await key("enter");
  assert.deepEqual(calls.map(({ method }) => method), ["mcp.list"]);
});

test("signing in shows the whole address and takes the pasted one", async (t) => {
  const { desk, layer, draw, key, calls, copied } = await open(t, [server("notes", { status: "needs-auth", sign_in: "oauth" })]);
  await key("enter");
  const screen = await key("enter");
  assert.equal(calls.filter(({ method }) => method === "mcp.sign_in").length, 1);
  const shown = screen.map((row) => row.slice(2, 38).trimEnd()).join("");
  assert.ok(shown.includes(URL), shown);
  assert.ok(screen.some((row) => row.includes("주소 붙여 넣고 Enter")));
  await key("y", { ctrl: true });
  assert.deepEqual(copied, [URL]);
  layer.paste("http://localhost:50000/callback?code=c\n &state=s");
  draw();
  await key("enter");
  assert.deepEqual(calls.find(({ method }) => method === "mcp.finish_sign_in")!.params, { pane_id: "p1", name: "notes", address: "http://localhost:50000/callback?code=c&state=s" });
  const again = new McpLayer(desk, { copy: () => undefined, close: () => undefined });
  again.key(press("enter"));
  const grid = new Grid(40, 20);
  again.draw(grid, { x: 0, y: 0, width: 40, height: 20 }, new Theme(defaultConfig()));
  again.key(press("enter"));
  again.draw(grid, { x: 0, y: 0, width: 40, height: 20 }, new Theme(defaultConfig()));
  assert.ok(Array.from({ length: 20 }, (_, row) => grid.line(row)).join("").includes("login.example"));
  await key("esc");
  assert.ok(!calls.some(({ method }) => method === "mcp.cancel_sign_in"));
  await key("enter");
  await key("x", { ctrl: true });
  assert.ok(calls.some(({ method }) => method === "mcp.cancel_sign_in"));
});

test("a connector's page is shown to copy where no browser can open", async (t) => {
  const { key, copied } = await open(t, [server("claude.ai Notes", { scope: "claudeai", sign_in: "claudeai", target: "claude.ai" })]);
  await key("enter");
  await key("down");
  await key("enter");
  const screen = (await key("up")).map((row) => row.slice(2, 38).trimEnd()).join("");
  assert.ok(screen.includes("https://claude.ai/customize/connectors"), screen);
  await key("up");
  await key("enter");
  assert.deepEqual(copied, ["https://claude.ai/customize/connectors"]);
});

test("a long list scrolls with the arrows and Esc goes back one screen at a time", async (t) => {
  const { key, isClosed } = await open(t, Array.from({ length: 20 }, (_, index) => server(`server-${index}`)));
  let screen: string[] = [];
  for (let step = 0; step < 19; step += 1) screen = await key("down");
  assert.ok(screen.some((row) => row.includes("server-19")));
  screen = await key("enter");
  assert.ok(screen[0]!.includes("server-19"));
  screen = await key("esc");
  assert.ok(screen.some((row) => row.includes("server-19")));
  assert.equal(isClosed(), false);
  await key("esc");
  assert.equal(isClosed(), true);
});
