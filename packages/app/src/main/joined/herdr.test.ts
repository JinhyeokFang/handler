import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { HerdrPeer } from "./herdr.js";

test("a hidden pane opens no screen, and a broken line closes only that screen", async () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-herdr-"));
  process.env.HANDLER_CONFIG_DIR = dir;
  const path = join(dir, "a.sock");
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    socket.on("data", (data) => {
      const { id, method } = JSON.parse(String(data)) as { id: string; method: string };
      if (method === "pane.read") socket.end(`${JSON.stringify({ id, result: { type: "pane_read", read: { text: "" } } })}\n`);
      else if (method !== "events.subscribe") socket.end(`${JSON.stringify({ id, error: { code: "none", message: "none" } })}\n`);
    });
  });
  server.listen(path);
  await once(server, "listening");
  const opened: string[] = [];
  const peer = await HerdrPeer.open(path, async (pane, cols, rows, takeover) => {
    opened.push(`${pane} ${cols}x${rows} ${takeover}`);
    return spawn("/bin/sh", ["-c", "echo '{broken'; exec cat > /dev/null"]);
  });
  let closed = false;
  peer.on("close", () => (closed = true));
  try {
    peer.notify("pane.set_size", { pane_id: "w1:p1", cols: 0, rows: 0 });
    await sleep(100);
    assert.deepEqual(opened, []);
    peer.notify("pane.set_size", { pane_id: "w1:p1", cols: 80, rows: 24 });
    await sleep(3_600);
    assert.deepEqual(opened, ["w1:p1 80x24 true", "w1:p1 80x24 false"]);
    assert.equal(closed, false);
  } finally {
    peer.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("when a pane gets another size, its screen is drawn anew with what came before, and nothing is lost meanwhile", async () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-herdr-"));
  process.env.HANDLER_CONFIG_DIR = dir;
  const path = join(dir, "a.sock");
  let text = "";
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    socket.on("data", (data) => {
      const { id, method } = JSON.parse(String(data)) as { id: string; method: string };
      if (method === "pane.read") setTimeout(() => socket.end(`${JSON.stringify({ id, result: { type: "pane_read", read: { text } } })}\n`), 50);
      else if (method !== "events.subscribe") socket.end(`${JSON.stringify({ id, error: { code: "none", message: "none" } })}\n`);
    });
  });
  server.listen(path);
  await once(server, "listening");
  const frame = (data: string, width: number, full: boolean) => `${JSON.stringify({ type: "terminal.frame", bytes: Buffer.from(data).toString("base64"), full, width, height: 2 })}\n`;
  const child = spawn("/bin/sh", ["-c", "exec cat > /dev/null"]);
  const peer = await HerdrPeer.open(path, async () => child);
  const seen: unknown[][] = [];
  peer.on("event", ({ event, data }) => event.startsWith("pane_") && seen.push([event, data.data, data.cols]));
  const show = async (...frames: string[]) => {
    child.stdout.emit("data", Buffer.from(frames.join("")));
    await sleep(120);
  };
  try {
    peer.notify("pane.set_size", { pane_id: "w1:p1", cols: 8, rows: 2 });
    await sleep(120);
    await show(frame("first", 8, true), frame("more", 8, false), frame("same size", 8, true));
    text = "old\na\nb";
    peer.notify("pane.set_size", { pane_id: "w1:p1", cols: 4, rows: 2 });
    await show(frame("late", 8, false), frame("narrow", 4, true), frame("typed", 4, false));
    assert.deepEqual(seen, [["pane_screen", "first", 8], ["pane_output", "more", undefined], ["pane_output", "same size", undefined], ["pane_output", "late", undefined], ["pane_screen", "old\x1b[0m\r\n\r\nnarrowtyped", 4]]);
  } finally {
    peer.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
