import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClientConnection, LineReader, readLines, requestResponse } from "./client.js";

test("LineReader keeps a multi-byte character split across chunks", () => {
  const lines: string[] = [];
  const reader = new LineReader((line) => lines.push(line));
  const bytes = Buffer.from(`${"─".repeat(40)}한글\n`, "utf8");
  for (let i = 0; i < bytes.length; i += 7) reader.push(bytes.subarray(i, i + 7));
  assert.deepEqual(lines, [`${"─".repeat(40)}한글`]);
});

test("a wrong line closes only its own connection, and the others keep receiving", async () => {
  process.env.HANDLER_CONFIG_DIR = mkdtempSync(join(tmpdir(), "handler-client-"));
  const path = join(process.env.HANDLER_CONFIG_DIR, "test.sock");
  const heard: unknown[] = [];
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    readLines(socket, "test", (line) => heard.push(JSON.parse(line)));
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  const [good, bad] = [connect(path), connect(path)];
  await Promise.all([once(good, "connect"), once(bad, "connect")]);
  bad.write("not json\n");
  await once(bad, "close");
  good.write('{"ok":1}\n');
  while (heard.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(heard, [{ ok: 1 }]);
  assert.equal(good.destroyed, false);
  good.destroy();
  server.close();
});

test("a wrong line from the daemon comes back to the caller as an error", async () => {
  process.env.HANDLER_CONFIG_DIR = mkdtempSync(join(tmpdir(), "handler-client-"));
  const path = join(process.env.HANDLER_CONFIG_DIR, "test.sock");
  const server = createServer((socket) => socket.end("not json\n"));
  await new Promise<void>((resolve) => server.listen(path, resolve));
  await assert.rejects(requestResponse("ping", {}, "1", path));
  const client = await ClientConnection.open(path);
  await assert.rejects(client.request("ping"));
  server.close();
});
