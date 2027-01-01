import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LineReader, type EventEnvelope } from "@handler/shared";
import { Outbox, PaneFeed, type PaneScreen } from "./outbox.js";
import { isSocketLive } from "./server.js";

async function pair(): Promise<{ server: Socket; client: Socket; close: () => void }> {
  const path = join(mkdtempSync(join(tmpdir(), "handler-outbox-")), "s.sock");
  const listener = createServer({ pauseOnConnect: false });
  await new Promise<void>((resolve) => listener.listen(path, resolve));
  const accepted = new Promise<Socket>((resolve) => listener.once("connection", resolve));
  const client = connect(path);
  client.pause();
  const server = await accepted;
  server.on("error", () => undefined);
  client.on("error", () => undefined);
  return {
    server,
    client,
    close: () => {
      server.destroy();
      client.destroy();
      listener.close();
    },
  };
}

function received(client: Socket): { events: EventEnvelope[]; until: (done: (events: EventEnvelope[]) => boolean) => Promise<void> } {
  const events: EventEnvelope[] = [];
  const reader = new LineReader((line) => events.push(JSON.parse(line) as EventEnvelope));
  client.on("data", (chunk) => reader.push(chunk));
  client.resume();
  return {
    events,
    until: async (done) => {
      const deadline = Date.now() + 5_000;
      while (!done(events)) {
        if (Date.now() > deadline) throw new Error(`timed out after ${events.length} events`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
  };
}

const screenOf = (data: string, revision: number): PaneScreen => ({ pane_id: "w1:p1", cols: 80, rows: 24, data, revision });

test("a client that stops reading gets only the last screen, and every event", async () => {
  const { server, client, close } = await pair();
  try {
    let latest = 0;
    const outbox = new Outbox(server);
    const feed = new PaneFeed(outbox, async () => screenOf(`screen ${latest}`, latest), 256 * 1024);
    await feed.sync("w1:p1");
    const chunk = "x".repeat(64 * 1024);
    for (latest = 1; latest <= 200; latest += 1) {
      feed.output("w1:p1", chunk, latest);
      outbox.send({ event: "tab_focused", data: { type: "tab_focused", number: latest } });
    }
    latest = 200;
    assert.ok(server.writableLength < 1024 * 1024);
    const { events, until } = received(client);
    await until((all) => all.some((e) => e.event === "pane_screen" && e.data.data === "screen 200"));
    assert.deepEqual(
      events.filter((e) => e.event === "tab_focused").map((e) => e.data.number),
      Array.from({ length: 200 }, (_, i) => i + 1),
    );
    assert.ok(events.filter((e) => e.event === "pane_output").length < 50);
    feed.output("w1:p1", "after", 201);
    await until((all) => all.some((e) => e.event === "pane_output" && e.data.data === "after"));
  } finally {
    close();
  }
});

test("a client is disconnected once unread messages pass the limit", async () => {
  const { server, close } = await pair();
  try {
    const outbox = new Outbox(server, 256 * 1024);
    for (let i = 0; i < 100 && !outbox.closed; i += 1) outbox.send({ event: "tab_focused", data: { type: "tab_focused", fill: "x".repeat(64 * 1024) } });
    assert.equal(outbox.closed, true);
  } finally {
    close();
  }
});

test("output that arrives while a screen is taken is sent once and in order", async () => {
  const { server, client, close } = await pair();
  try {
    let release: (screen: PaneScreen) => void = () => undefined;
    const feed = new PaneFeed(new Outbox(server), () => new Promise((resolve) => (release = resolve)));
    const syncing = feed.sync("w1:p1");
    feed.output("w1:p1", "a", 1);
    feed.output("w1:p1", "b", 2);
    release(screenOf("a", 1));
    await syncing;
    feed.output("w1:p1", "c", 3);
    const { events, until } = received(client);
    await until((all) => all.length === 3);
    assert.deepEqual(
      events.map((e) => [e.event, e.data.data]),
      [
        ["pane_screen", "a"],
        ["pane_output", "b"],
        ["pane_output", "c"],
      ],
    );
  } finally {
    close();
  }
});

test("only a refused or missing socket counts as abandoned", async () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-live-"));
  assert.equal(await isSocketLive(join(dir, "missing.sock")), false);
  const file = join(dir, "file.sock");
  writeFileSync(file, "");
  await assert.rejects(isSocketLive(join(file, "below.sock")), /ENOTDIR/);
  const { server, close } = await pair();
  assert.equal(server.destroyed, false);
  close();
});
