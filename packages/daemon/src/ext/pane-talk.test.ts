import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentUiMessage, AgentUiRequest } from "@handler/shared";
import type { ExtHost } from "./host.js";
import { paneTalk } from "./pane-talk.js";

const message = (value: object, seq = 0): AgentUiMessage => ({ seq, message: value });

test("a pane's last lines leave out tool answers and helpers' talk, and say what is waiting for approval", async () => {
  const messages = [
    message({ type: "user", origin: { kind: "human" }, message: { content: "first" } }),
    message({ type: "assistant", message: { content: [{ type: "text", text: "**done**" }, { type: "tool_use", name: "Bash", input: { command: "npm test" } }] } }),
    message({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: "output" }] } }),
    message({ type: "assistant", parent_tool_use_id: "t", message: { content: [{ type: "text", text: "helper" }] } }),
    message({ type: "user", origin: { kind: "human" }, message: { content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] } }),
    message({ type: "system", subtype: "init" }),
  ];
  const requests = [{ tool_name: "Write", input: { file_path: "/a.txt" } } as unknown as AgentUiRequest];
  const host = { talk: (id: string) => (id === "p" ? { messages, requests } : null) } as unknown as ExtHost;
  const all = await paneTalk(host, { pane_id: "p" });
  assert.deepEqual(all.lines, [{ who: "user", text: "first" }, { who: "claude", text: "**done**" }, { who: "tool", text: "Bash npm test" }]);
  assert.equal(all.waiting, "Write /a.txt");
  assert.deepEqual((await paneTalk(host, { pane_id: "p", count: 1 })).lines, [{ who: "tool", text: "Bash npm test" }]);
  await assert.rejects(paneTalk(host, { pane_id: "other" }));
});
