import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { os } from "@handler/shared";
import type { Daemon } from "./daemon.js";
import { startClientServer } from "./server.js";

test("a window's other requests do not wait for an MCP server that never answers", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "lane-"));
  const path = join(folder, "w.sock");
  const hung = ["mcp.reconnect", "mcp.toggle"];
  const daemon = Object.assign(new EventEmitter(), {
    methodOptions: new Map(),
    hasMethod: () => true,
    dispatch: (method: string) => (hung.includes(method) ? new Promise(() => undefined) : Promise.resolve({ type: "ok" })),
  }) as unknown as Daemon;
  const server = await startClientServer(daemon, path);
  const socket = connect(os.socketAddress(path));
  t.after(() => {
    socket.destroy();
    server.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const answered: string[] = [];
  let text = "";
  socket.on("data", (chunk) => {
    text += chunk;
    const lines = text.split("\n");
    text = lines.pop()!;
    for (const line of lines) answered.push((JSON.parse(line) as { id: string }).id);
  });
  const send = (id: string, method: string, params: object) => socket.write(`${JSON.stringify({ id, method, params })}\n`);
  send("hung", "mcp.reconnect", { pane_id: "p1", name: "slow" });
  send("hung-all", "mcp.toggle", { cwd: "/work", enabled: true });
  send("same-server", "mcp.toggle", { pane_id: "p1", name: "slow", enabled: false });
  send("tab", "tab.focus", { tab_id: "t1" });
  send("list", "mcp.list", { pane_id: "p1" });
  send("other-server", "mcp.sign_out", { pane_id: "p1", name: "notes" });
  for (const end = Date.now() + 3_000; Date.now() < end && answered.length < 3; ) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(answered.sort(), ["list", "other-server", "tab"]);
});

test("a guest isn't counted as a window and gets only the panes it watches", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "guest-"));
  const path = join(folder, "w.sock");
  const wanted: [string, object | null][] = [];
  const daemon = Object.assign(new EventEmitter(), {
    methodOptions: new Map(),
    hasMethod: () => true,
    dispatch: () => Promise.resolve({ type: "ok" }),
    attachedClients: 0,
    terminals: new Map([["w1:p1", {}], ["w1:p2", {}]]),
    snapshot: () => ({}),
    tabLayouts: () => [],
    paneSizes: () => ({}),
    stateStamp: () => 1,
    state: { uiState: () => ({}), workspaces: [] },
    paneScreen: (paneId: string, history?: number) => Promise.resolve({ pane_id: paneId, cols: 80, rows: 24, data: `kept ${history}`, revision: 1 }),
    wantPaneSize: (_client: string, paneId: string, size: object | null) => wanted.push([paneId, size]),
  }) as unknown as Daemon;
  const server = await startClientServer(daemon, path);
  const socket = connect(os.socketAddress(path));
  t.after(() => {
    socket.destroy();
    server.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const got: { id?: string; event?: string; data?: { data: string } }[] = [];
  let text = "";
  socket.on("data", (chunk) => {
    text += chunk;
    const lines = text.split("\n");
    text = lines.pop()!;
    for (const line of lines) got.push(JSON.parse(line));
  });
  const until = async (done: () => boolean) => {
    for (const end = Date.now() + 3_000; Date.now() < end && !done(); ) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(done(), JSON.stringify(got));
  };
  const send = (id: string, method: string, params: object) => socket.write(`${JSON.stringify({ id, method, params })}\n`);
  send("in", "client.attach", { guest: true });
  await until(() => got.some(({ id }) => id === "in"));
  assert.equal(daemon.attachedClients, 0);
  send("watch", "pane.watch", { pane_id: "w1:p1", history: 7 });
  await until(() => got.some(({ event }) => event === "pane_screen"));
  assert.equal(got.find(({ event }) => event === "pane_screen")!.data!.data, "kept 7");
  daemon.emit("output", "w1:p2", "hidden", 2);
  daemon.emit("output", "w1:p1", "shown", 2);
  await until(() => got.some(({ event }) => event === "pane_output"));
  assert.deepEqual(got.filter(({ event }) => event === "pane_output").map(({ data }) => data!.data), ["shown"]);
  send("size", "pane.set_size", { pane_id: "w1:p1", cols: 45, rows: 30 });
  await until(() => wanted.length === 1);
  socket.destroy();
  await until(() => wanted.length === 2);
  assert.deepEqual(wanted, [["w1:p1", { cols: 45, rows: 30 }], ["w1:p1", null]]);
});
