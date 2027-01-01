import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BrowserEnded, openHandlerBrowser } from "./browser.js";
import { LineReader } from "./client.js";

type Message = Record<string, unknown>;

async function withApp(answer: (message: Message, send: (message: Message) => void) => void, run: (path: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "handler-browser-"));
  const path = join(dir, "b.sock");
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    const reader = new LineReader((line) => answer(JSON.parse(line) as Message, (message) => socket.write(`${JSON.stringify(message)}\n`)));
    socket.on("data", (chunk) => reader.push(chunk));
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  try {
    await run(path);
  } finally {
    for (const socket of sockets) socket.destroy();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const OPEN = { tool: "sample", reason: "로그인", url: "https://example.com/" };

test("the tool asks for the page state and answers request checks over one connection", async () => {
  const seen: Message[] = [];
  await withApp(
    (message, send) => {
      seen.push(message);
      if (message.type === "open") {
        send({ type: "opened" });
        send({ type: "request", id: 7, request: { method: "POST", url: "https://example.com/a" } });
        send({ type: "request", id: 8, request: { method: "GET", url: "https://example.com/b" } });
      }
      if (message.type === "look") send({ type: "reply", id: message.id, result: { url: "https://example.com/홈", visible: true } });
      if (message.type === "go") send({ type: "reply", id: message.id, error: "열지 못했습니다" });
    },
    async (path) => {
      const browser = (await openHandlerBrowser(path, OPEN, ({ method }) => method === "GET"))!;
      assert.deepEqual(await browser.look("#me"), { url: "https://example.com/홈", visible: true });
      await assert.rejects(browser.go("https://example.com/c"), /열지 못했습니다/);
      assert.deepEqual(
        seen.filter(({ type }) => type === "answer").map(({ id, allow }) => [id, allow]),
        [[7, false], [8, true]],
      );
      browser.close();
    },
  );
});

test("closing the page rejects what the tool waits for with the reason", async () => {
  await withApp(
    (message, send) => {
      if (message.type === "open") send({ type: "opened" });
      if (message.type === "take") send({ type: "closed", reason: "user" });
    },
    async (path) => {
      const browser = (await openHandlerBrowser(path, OPEN))!;
      await assert.rejects(browser.take(), (error) => error instanceof BrowserEnded && error.reason === "user");
      await assert.rejects(browser.look(), (error) => error instanceof BrowserEnded && error.reason === "user");
    },
  );
});

test("no app, no window and an update in progress give null so the tool can use Chrome", async () => {
  assert.equal(await openHandlerBrowser(join(tmpdir(), "handler-browser-missing.sock"), OPEN), null);
  for (const code of ["no_window", "updating", "failed"]) {
    await withApp((_message, send) => send({ type: "error", code, message: code }), async (path) => assert.equal(await openHandlerBrowser(path, OPEN), null));
  }
  await withApp((_message, send) => send({ type: "error", code: "invalid", message: "주소가 틀렸습니다" }), (path) => assert.rejects(openHandlerBrowser(path, OPEN), /주소가 틀렸습니다/));
});

test("a turn that never comes ends with an error", async () => {
  await withApp(() => undefined, (path) => assert.rejects(openHandlerBrowser(path, OPEN, undefined, 30), /차례가 오지 않았다/));
});
