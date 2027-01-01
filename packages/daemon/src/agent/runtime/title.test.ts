import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripTitle } from "../../daemon.js";
import { chooseTitle, TranscriptTitleReader } from "./title.js";

const line = (entry: object) => `${JSON.stringify(entry)}\n`;

test("transcript title follows appended ai and custom titles", async () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-title-"));
  try {
    const path = join(dir, "s.jsonl");
    const reader = new TranscriptTitleReader();
    assert.equal(await reader.read(path), null);
    writeFileSync(path, line({ type: "user", message: { content: 'text with "type":"ai-title" inside' } }) + line({ type: "user", pad: "가".repeat(700_000) }));
    assert.equal(chooseTitle(await reader.read(path), true), "Claude Code");
    const entry = line({ type: "ai-title", aiTitle: "작업 제목", sessionId: "s" });
    const bytes = Buffer.from(entry);
    appendFileSync(path, bytes.subarray(0, 40));
    assert.deepEqual(await reader.read(path), { custom: null, ai: null });
    appendFileSync(path, bytes.subarray(40));
    assert.equal(chooseTitle(await reader.read(path), true), "작업 제목");
    appendFileSync(path, line({ type: "custom-title", customTitle: "바꾼 이름" }) + line({ type: "ai-title", aiTitle: "새 제목" }));
    const titles = await reader.read(path);
    assert.equal(chooseTitle(titles, true), "바꾼 이름");
    assert.equal(chooseTitle(titles, false), "새 제목");
    writeFileSync(path, line({ type: "user" }));
    assert.deepEqual(await reader.read(path), { custom: null, ai: null });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stripTitle drops one leading activity glyph like herdr", () => {
  for (const title of ["⠋ task", "✳ task", "  ⠙   task  ", "✢ task", "◐ task", "◒ task"]) assert.equal(stripTitle(title), "task");
  assert.equal(stripTitle("⠋ ⠙ task"), "⠙ task");
  for (const title of ["★task", "✨ task", "@ task", "[prod] task", "✳task"]) assert.equal(stripTitle(title), title);
  assert.equal(stripTitle("✳"), null);
  assert.equal(stripTitle(" "), null);
});
