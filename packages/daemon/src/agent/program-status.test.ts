import { test } from "node:test";
import assert from "node:assert/strict";
import { parseProgramStatus, programStatusReply, QueryTerminators } from "./program-status.js";
import { AgentTerminalState } from "./terminal-state.js";

test("only root states and clear are accepted", () => {
  assert.deepEqual(parseProgramStatus("state=working:app=claude"), { kind: "status", status: { agent: "claude", state: "working" } });
  assert.deepEqual(parseProgramStatus("state=blocked:kind=permission:id=:app=pi"), { kind: "status", status: { agent: "pi", state: "blocked" } });
  assert.deepEqual(parseProgramStatus("state=done"), { kind: "status", status: { agent: null, state: "idle" } });
  assert.deepEqual(parseProgramStatus("state=error"), { kind: "status", status: { agent: null, state: "idle" } });
  assert.deepEqual(parseProgramStatus("state=clear"), { kind: "clear" });
  for (const payload of ["state=clear:id=child", "state=bogus", "app=pi", "", "state=idle\x01", `state=idle:${"k".repeat(17)}=1`, `state=idle:app=${"a".repeat(33)}`, `state=idle:x=${"a".repeat(4096)}`]) {
    assert.equal(parseProgramStatus(payload), null, payload.slice(0, 40));
  }
});

test("a query is answered with the terminator it used, even when split", () => {
  const queries = new QueryTerminators();
  queries.note("\x1b]7501;?\x07text\x1b]7501;?\x1b");
  queries.note("\\");
  assert.equal(queries.next(), "\x07");
  assert.equal(queries.next(), "\x1b\\");
  assert.equal(programStatusReply("\x07"), "\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x07");
});

test("program status wins over the screen and hooks until it is cleared", () => {
  const ts = new AgentTerminalState();
  ts.setDetected("pi", "working", false, false, 1);
  ts.setProgramStatus({ agent: null, state: "blocked" }, 2);
  assert.equal(ts.effectiveKnownAgent(), "pi");
  assert.equal(ts.state, "blocked");
  ts.setHookAuthority("test", "pi", "idle", null, null, null, 3);
  ts.setDetected("pi", "working", false, false, 4);
  assert.equal(ts.state, "blocked");
  ts.setProgramStatus(null, 5);
  assert.equal(ts.state, "idle");
});

test("program status names an unknown process and is released when it exits", () => {
  const ts = new AgentTerminalState();
  const status = { agent: "amp" as const, state: "working" as const };
  ts.setProgramStatus(status, 1);
  assert.equal(ts.detectedAgent, null);
  assert.equal(ts.effectiveAgentLabel(), "amp");
  assert.equal(ts.setDetected("amp", "idle", false, true, 2).agentReleased, true);
  assert.equal(ts.effectiveAgentLabel(), null);
  assert.equal(ts.state, "idle");
  assert.equal(ts.setProgramStatus(status, 1), null);
  assert.equal(ts.effectiveAgentLabel(), null);
});

test("returning to the shell clears the name and status, but not a newer report", () => {
  const ts = new AgentTerminalState();
  ts.setDetected("pi", "idle", false, false, 1);
  ts.setAgentName("fixture");
  ts.setProgramStatus({ agent: null, state: "blocked" }, 5);
  assert.equal(ts.selfReportedAgentActive(), true);
  assert.equal(ts.clearSelfReportedAgent(4), null);
  assert.equal(ts.state, "blocked");
  assert.equal(ts.clearSelfReportedAgent(6)?.agentReleased, true);
  assert.equal(ts.state, "unknown");
  assert.equal(ts.agentName, null);
  assert.equal(ts.effectiveAgentLabel(), null);
  assert.equal(ts.setProgramStatus({ agent: null, state: "working" }, 5), null);
});
