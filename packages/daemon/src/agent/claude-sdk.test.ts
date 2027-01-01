import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { CLAUDE_SDK, claudeSdkDir, claudeSdkStatus, installClaudeSdk, unpack } from "./claude-sdk.js";

function tar(files: Record<string, string>): Buffer {
  const parts = Object.entries(files).flatMap(([name, text]) => {
    const head = Buffer.alloc(512);
    head.write(name, 0);
    head.write(text.length.toString(8).padStart(11, "0"), 124);
    head.write("0", 156);
    return [head, Buffer.from(text.padEnd(Math.ceil(text.length / 512) * 512, "\0"))];
  });
  return gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)]));
}

test("the pinned version and hash match package-lock.json", () => {
  const lock = JSON.parse(readFileSync(new URL("../../../../package-lock.json", import.meta.url), "utf8")) as { packages: Record<string, { version: string; integrity: string }> };
  const { version, integrity } = lock.packages["node_modules/@anthropic-ai/claude-agent-sdk"]!;
  assert.deepEqual({ version, integrity }, { version: CLAUDE_SDK.version, integrity: CLAUDE_SDK.integrity });
});

test("the package is unpacked, and names that point outside the folder are refused", () => {
  const into = mkdtempSync(join(tmpdir(), "handler-sdk-"));
  unpack(tar({ "package/sdk.mjs": "export {};", "package/a/b.txt": "b".repeat(700) }), into);
  assert.equal(readFileSync(join(into, "sdk.mjs"), "utf8"), "export {};");
  assert.equal(readFileSync(join(into, "a", "b.txt"), "utf8").length, 700);
  assert.throws(() => unpack(tar({ "package/../../out.txt": "x" }), into), /outside/);
});

test("a wrong hash or a failed download leaves nothing behind and gives a reason", async () => {
  process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), "handler-sdk-"));
  const server = createServer((request, response) => {
    response.statusCode = request.url!.startsWith("/gone/") ? 404 : 200;
    response.end(tar({ "package/sdk.mjs": "export {};" }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const at = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.HANDLER_NPM_REGISTRY = at;
  await assert.rejects(installClaudeSdk(), /해시가 다릅니다/);
  assert.match(claudeSdkStatus().problem!, /해시가 다릅니다/);
  process.env.HANDLER_NPM_REGISTRY = `${at}/gone`;
  await assert.rejects(installClaudeSdk(), /404/);
  assert.equal(existsSync(claudeSdkDir()), false);
  process.env.HANDLER_NPM_REGISTRY = at;
  mkdirSync(claudeSdkDir(), { recursive: true });
  writeFileSync(join(claudeSdkDir(), "sdk.mjs"), "export const = ;");
  await assert.rejects(installClaudeSdk(), /해시가 다릅니다/);
  server.close();
});
