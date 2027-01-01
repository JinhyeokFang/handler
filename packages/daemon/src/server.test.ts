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
