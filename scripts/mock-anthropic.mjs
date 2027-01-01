import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

function blocks(content) {
  return typeof content === "string" ? [{ type: "text", text: content }] : content ?? [];
}

function describe(message) {
  return blocks(message.content)
    .filter((b) => !(b.type === "text" && /^\s*<system-reminder>/.test(b.text)))
    .map((b) => (b.type === "text" ? b.text.slice(0, 200) : b.type === "tool_result" ? `[tool_result ${JSON.stringify(b.content).slice(0, 80)}]` : b.type === "image" ? `[image ${b.source?.media_type} ${b.source?.data?.length}]` : `[${b.type}]`));
}

const question = (text, options) => ({ name: "AskUserQuestion", input: { questions: [{ question: text, header: "고르기", multiSelect: false, options: options.map((label) => ({ label, description: `${label} 고르기` })) }] } });

const SCRIPTS = [
  [/Bash 도구를 run_in_background:true 로 해서 (.+?) 를 실행/, (m) => [{ name: "Bash", input: { command: m[1], description: "백그라운드", run_in_background: true } }]],
  [/Bash 도구로 (.+?) 를 (?:그대로 )?실행해/, (m) => [{ name: "Bash", input: { command: m[1], description: "모의 명령" } }]],
  [/(mcp__\S+) 도구로 인사해/, (m) => [{ name: m[1], input: { name: "Handler" } }]],
  [/LONGQUESTION/, () => [{ name: "AskUserQuestion", input: { questions: [{ question: Array.from({ length: 60 }, (_, index) => `물음${index}`).join(" "), header: "긴 질문", multiSelect: false, options: ["첫째 안", "둘째 안"].map((label) => ({ label, description: Array.from({ length: 20 }, (_, index) => `설명${index}`).join(" ") })) }] } }]],
  [/AskUserQuestion 도구로 .*색/, () => [question("좋아하는 색은 무엇입니까?", ["빨강", "파랑"])]],
  [/AskUserQuestion 도구로 .*숫자/, () => [question("좋아하는 숫자는 무엇입니까?", ["1", "2"])]],
  [/(TaskCreate|TodoWrite) 도구로 할 일/, (_m, has) => has("TaskCreate")
    ? [...["가", "나", "다"].map((subject) => ({ name: "TaskCreate", input: { subject, description: subject } })), { name: "TaskUpdate", input: { taskId: "1", status: "in_progress" } }]
    : [{ name: "TodoWrite", input: { todos: ["가", "나", "다"].map((content, i) => ({ content, activeForm: content, status: i === 0 ? "in_progress" : "pending" })) } }]],
  [/Read 도구로 (\S+) 를 읽어/, (m) => [{ name: "Read", input: { file_path: m[1] } }]],
  [/Edit 도구로 hello\.txt 의 hello 를 bye 로/, (_m, _has, cwd) => [{ name: "Read", input: { file_path: `${cwd}/hello.txt` } }, { name: "Edit", input: { file_path: `${cwd}/hello.txt`, old_string: "hello", new_string: "bye" } }]],
  [/Glob 도구로 \*\.txt/, (_m, has, cwd) => [...(has("Glob") ? [{ name: "Glob", input: { pattern: "*.txt" } }] : []), { name: "Read", input: { file_path: `${cwd}/hello.txt` } }, { name: "Write", input: { file_path: `${cwd}/written.txt`, content: "w\n" } }]],
  [/^첫 줄 알아 오기/m, (_m, _has, cwd) => [{ name: "Read", input: { file_path: `${cwd}/hello.txt` } }]],
  [/Agent 도구로 subagent_type 은 Explore/, (_m, has) => [{ name: has("Agent") ? "Agent" : "Task", input: { subagent_type: "Explore", description: "파일 보기", prompt: "첫 줄 알아 오기" } }]],
  [/hello\.txt (?:맨 )?끝에/, (_m, _has, _cwd, body) => {
    const plan = "# 계획\n\n1. hello.txt 끝에 줄 하나를 더한다.";
    const file = /create your plan at (\S+?\.md)/.exec(JSON.stringify(body.messages) + JSON.stringify(body.system ?? ""))?.[1];
    return file ? [{ name: "Write", input: { file_path: file, content: plan } }, { name: "ExitPlanMode", input: {} }] : [{ name: "ExitPlanMode", input: { plan } }];
  }],
];

const ANSWERS = [
  [/마지막 줄 첫 단어만 답해/, (_m, body) => JSON.stringify(body.messages.slice(-4)).match(/line\d+/g)?.at(-1) ?? "붙인 글 없음"],
  [/파일 첫 줄을 그대로 답해/, (_m, body) => /(?:^|[^\d])1(?:→|\\+t)([^\\"]+)/.exec(JSON.stringify(body.messages.slice(-4)))?.[1] ?? "첨부한 파일 없음"],
  [/숫자 (\d) 만 답해/, (m) => m[1]],
  [/1부터 (\d+)까지/, (m) => Array.from({ length: Number(m[1]) }, (_, i) => i + 1).join(", ")],
  [/`hello\.txt` 와 `\.\/written\.txt`/, () => "`hello.txt` `./written.txt`"],
];

function scripted(body) {
  const names = new Set((body.tools ?? []).map((tool) => tool.name));
  const cwd = /working directory: (\S+)/i.exec(JSON.stringify(body.system ?? "") + JSON.stringify(body.messages))?.[1]?.replace(/\\n.*$/, "");
  const lastAnswer = body.messages.findLastIndex((message) => message.role === "assistant");
  const told = /'([^']+)' 만 말해/.exec(JSON.stringify(body.messages.slice(lastAnswer + 1)));
  if (told) return { text: told[1] };
  let used = 0;
  for (let i = body.messages.length - 1; i >= 0; i -= 1) {
    const message = body.messages[i];
    if (message.role === "system") continue;
    if (message.role === "assistant") {
      used += blocks(message.content).filter((b) => b.type === "tool_use").length;
      continue;
    }
    const text = blocks(message.content).filter((b) => b.type === "text" && !/^\s*(<|#+ |You are powered by)/.test(b.text)).map((b) => b.text).join("\n");
    if (!text.trim()) continue;
    for (const [pattern, answer] of ANSWERS) {
      const match = pattern.exec(text);
      if (match) return { text: answer(match, body) };
    }
    for (const [pattern, steps] of SCRIPTS) {
      const match = pattern.exec(text);
      if (match) return { tool: steps(match, (name) => names.has(name), cwd, body)[used] ?? null, text: "끝났습니다." };
    }
    return null;
  }
  return null;
}

const LIMITS = { LIMIT5: "five_hour", LIMITWEEK: "seven_day", LIMITOVER: "overage", LIMIT429: null };

function limitHeaders(claim, reset) {
  if (!claim) return { "x-should-retry": "false" };
  const name = (key) => `anthropic-ratelimit-unified-${key}`;
  return { [name("status")]: "rejected", [name("representative-claim")]: claim, [name("reset")]: String(reset), [name("overage-status")]: "rejected", ...(claim === "overage" ? { [name("overage-reset")]: String(reset + 86_400) } : { [name("overage-disabled-reason")]: "org_level_disabled" }) };
}

export async function startMockAnthropic() {
  const requests = [];
  const limits = new Map();
  const spentLogins = new Map();
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (!req.url.startsWith("/v1/messages") || req.url.includes("count_tokens")) {
      res.writeHead(req.url.includes("count_tokens") ? 200 : 404, { "content-type": "application/json" });
      res.end(req.url.includes("count_tokens") ? '{"input_tokens":10}' : '{"type":"error","error":{"type":"not_found_error","message":"mock"}}');
      return;
    }
    const body = JSON.parse(raw);
    const main = (body.tools?.length ?? 0) > 0;
    let from = body.messages.length;
    while (from > 0 && body.messages[from - 1].role !== "assistant") from -= 1;
    const tail = body.messages.slice(from).flatMap(describe);
    const said = body.messages.slice(from).filter((message) => message.role === "user").flatMap(describe);
    const joined = tail.join("\n");
    const login = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    const entry = { at: Date.now(), main, tail, raw, login, aborted: false };
    requests.push(entry);
    if (process.env.MOCK_LOG) appendFileSync(process.env.MOCK_LOG, `${JSON.stringify(body.messages.slice(-3).map((message) => [message.role, blocks(message.content).map((b) => JSON.stringify(b).slice(0, 300))]))}\n`);
    res.on("close", () => {
      if (!res.writableFinished) entry.aborted = true;
    });
    const limited = main ? [...limits.keys()].find((word) => new RegExp(`${word}\\b`).test(joined)) : undefined;
    if (limited) {
      entry.limited = limited;
      res.writeHead(429, { "content-type": "application/json", ...limitHeaders(LIMITS[limited], limits.get(limited)) });
      res.end('{"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account\'s rate limit."}}');
      return;
    }
    const spent = main ? spentLogins.get(login) : undefined;
    if (spent) {
      entry.limited = login;
      res.writeHead(429, { "content-type": "application/json", ...limitHeaders(spent.kind, spent.reset) });
      res.end('{"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account\'s rate limit."}}');
      return;
    }
    const command = [
      [/TOOL/, { command: "sleep 3; echo tool-done", description: "wait" }],
      [/LONG/, { command: "sleep 20; echo long-done", description: "wait" }],
      [/BACK/, { command: "sleep 600", description: "모의 백그라운드", run_in_background: true }],
      [/ASK/, { command: "touch asked.txt", description: "ask" }],
    ].find(([pattern]) => pattern.test(joined))?.[1];
    const agentTool = body.tools?.find((tool) => tool.name === "Agent" || tool.name === "Task")?.name;
    const repeats = (raw.match(/repeat-me/g) ?? []).length;
    const special = /\[tool_result/.test(joined)
      ? null
      : /HELPER/.test(joined) && agentTool
        ? { name: agentTool, input: { description: "모의 조사", prompt: "ASK 하위 일", subagent_type: "general-purpose" } }
        : null;
    const repeating = main && /REPEAT|repeat-me/.test(joined) && repeats < 18;
    const script = main ? scripted(body) : null;
    const useTool = Boolean(script?.tool) || (main && (special !== null || repeating)) || main && command !== undefined && !/\[tool_result/.test(joined);
    const slow = main && /SLOW|ENDLESS|1부터 \d+까지/.test(joined) && !/QUICK/.test(joined);
    const marked = /MARKER/.test(joined) ? "끝났습니다.\n[todo] 문서 고치기\n[proposal] 표 나누기" : null;
    const text = script ? script.text : /보고서로 정리해/.test(joined) ? "# 모의 보고서\n\n한 일" : marked && main ? marked : main ? `답: ${(said.findLast((line) => !/^\s*(<|#+ |You are powered by)/.test(line)) ?? "").slice(0, 40)}` : '{"title":"모의 제목"}';
    const content = useTool ? [{ type: "tool_use", id: `toolu_${Date.now()}`, name: script?.tool?.name ?? special?.name ?? "Bash", input: script?.tool?.input ?? special?.input ?? (repeating ? { command: "sleep 0.7; echo repeat-me", description: "repeat" } : command) }] : [{ type: "text", text }];
    const base = { id: `msg_${Date.now()}_${requests.length}`, type: "message", role: "assistant", model: body.model, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (!body.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ...base, content, stop_reason: useTool ? "tool_use" : "end_turn" }));
      return;
    }
    if (main && /HOLD/.test(joined)) for (let i = 0; i < 60 && !entry.aborted; i += 1) await sleep(100);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send("message_start", { message: { ...base, content: [], stop_reason: null } });
    const block = content[0];
    send("content_block_start", { index: 0, content_block: block.type === "text" ? { type: "text", text: "" } : { ...block, input: {} } });
    if (block.type === "text") {
      if (slow) {
        for (let i = 0; i < (/ENDLESS/.test(joined) ? 480 : 20) && !entry.aborted; i += 1) {
          send("content_block_delta", { index: 0, delta: { type: "text_delta", text: `${i} ` } });
          await sleep(250);
        }
      }
      send("content_block_delta", { index: 0, delta: { type: "text_delta", text: block.text } });
    } else {
      send("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
    }
    send("content_block_stop", { index: 0 });
    send("message_delta", { delta: { stop_reason: useTool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } });
    send("message_stop", {});
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, requests, limits, spentLogins, close: () => server.close() };
}
