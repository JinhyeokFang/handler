import { test } from "node:test";
import assert from "node:assert/strict";
import { startAgentResumes, type AgentResumePlan, type ResumeTarget } from "./agent-resume.js";

const plan = (paneId: string): AgentResumePlan => ({ paneId, agent: "codex", argv: ["codex", "resume", `s-${paneId}`], dedupeKey: paneId });

test("saved agents resume in new shells one after another and running panes are left alone", async () => {
  const written: { pane: string; data: string; at: number }[] = [];
  const target = (pane: string, adopted: boolean): ResumeTarget => ({ adopted, exited: false, revision: 1, write: (data) => written.push({ pane, data, at: Date.now() }) });
  const targets = new Map([["a", target("a", false)], ["held", target("held", true)], ["b", target("b", false)]]);
  const started = await startAgentResumes([plan("a"), plan("held"), plan("missing"), plan("b")], (id) => targets.get(id), 300);
  assert.equal(started, 2);
  assert.deepEqual(written.map(({ pane, data }) => [pane, data]), [["a", "codex resume s-a\r"], ["b", "codex resume s-b\r"]]);
  assert.ok(written[1]!.at - written[0]!.at >= 200);
});

test("a resume waits for the shell to print its prompt", async () => {
  let revision = 0;
  let writtenAt = 0;
  const startedAt = Date.now();
  setTimeout(() => (revision = 1), 400);
  const target: ResumeTarget = {
    adopted: false,
    exited: false,
    get revision() {
      return revision;
    },
    write: () => (writtenAt = Date.now()),
  };
  assert.equal(await startAgentResumes([plan("a")], () => target, 0), 1);
  assert.ok(writtenAt - startedAt >= 600);
});
