import { mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

const [home, cwd, turnsArg] = process.argv.slice(2);
const turns = Number(turnsArg ?? 300);
const sessionId = randomUUID();
const dir = join(home, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
mkdirSync(dir, { recursive: true });
const base = { isSidechain: false, userType: "external", entrypoint: "sdk-ts", cwd, sessionId, version: "2.1.346", gitBranch: "master" };
const lines = [];
let parent = null;
let time = Date.parse("2026-12-13T01:00:00Z");
const push = (row) => {
  const uuid = randomUUID();
  time += 1000;
  lines.push(JSON.stringify({ parentUuid: parent, ...row, uuid, timestamp: new Date(time).toISOString(), ...base }));
  parent = uuid;
};
const usage = { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
for (let i = 1; i <= turns; i += 1) {
  push({ type: "user", origin: { kind: "human" }, message: { role: "user", content: `질문 ${i}: 긴 대화 스크롤 시험입니다.` } });
  const toolId = `toolu_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
  push({ type: "assistant", message: { id: randomUUID(), model: "claude-haiku-4-5", role: "assistant", type: "message", stop_reason: "tool_use", usage, content: [{ type: "text", text: `${i}번째 답을 위해 파일을 봅니다.` }, { type: "tool_use", id: toolId, name: "Bash", input: { command: `echo turn-${i}`, description: `turn ${i}` } }] } });
  push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: `turn-${i}`, is_error: false }] } });
  const body = Array.from({ length: 6 }, (_, k) => `- ${i}번 답의 ${k + 1}째 줄입니다. 대화가 길어도 맨 아래에서 시작해야 합니다.`).join("\n");
  push({ type: "assistant", message: { id: randomUUID(), model: "claude-haiku-4-5", role: "assistant", type: "message", stop_reason: "end_turn", usage, content: [{ type: "text", text: `답 ${i}\n\n${body}` }] } });
}
writeFileSync(join(dir, `${sessionId}.jsonl`), `${lines.join("\n")}\n`);
console.log(sessionId);
