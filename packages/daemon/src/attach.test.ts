import assert from "node:assert/strict";
import { test } from "node:test";
import { AttachRegistry } from "./attach.js";
import type { Daemon } from "./daemon.js";
import type { Outbox } from "./outbox.js";
import { PaneTerminal } from "./terminal.js";
import { EventEmitter, once } from "node:events";
import type { Socket } from "node:net";

test("control characters printed in a pane aren't passed on to an attached terminal", async () => {
  const terminal = new PaneTerminal({ workspaceId: "w1", tabId: "w1:t1", paneId: "w1:p1", socketPath: "/tmp/none.sock", binPath: null }, "/tmp", 40, 6, {
    argv: ["/bin/sh", "-c", String.raw`printf 'safe\033]52;c;ZWNobw==\007\033[c\033[6n\033P$qm\033\\\033]0;title\007\033_Ga=q,i=1\recho hi\r;AAAA\033\\ end'; sleep 5`],
  });
  const pane = { id: "w1:p1", terminalId: "term_a" };
  const daemon = Object.assign(new EventEmitter(), { state: { panes: new Map([[pane.id, pane]]) }, terminals: new Map([[pane.id, terminal]]), paneAliases: new Map(), agentPane: null, wantPaneSize: () => undefined });
  const frames: string[] = [];
  const outbox = { send: (message: { data: { data?: string } }) => frames.push(message.data.data ?? "") };
  await once(terminal, "output");
  await new Promise((done) => setTimeout(done, 200));
  new AttachRegistry(daemon as unknown as Daemon).open(new EventEmitter() as unknown as Socket, outbox as unknown as Outbox, { id: "1", method: "terminal.attach", params: { target: "term_a", mode: "attach", cols: 40, rows: 6 } });
  await new Promise((done) => setTimeout(done, 200));
  await terminal.kill();
  const sent = frames.join("");
  assert.match(sent, /safe/);
  assert.match(sent, /end/);
  assert.doesNotMatch(sent.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b[=>]/g, ""), /[\x00-\x1f\x7f]/);
  assert.doesNotMatch(sent, /\x1b\[c|\x1b\[6n/);
});

test("a wrong line from an attached connection is dropped alone, with the reason", async () => {
  const written: string[] = [];
  const sizes: unknown[] = [];
  const terminal = { cols: 40, rows: 6, scrollOffset: 0, mouseTracking: false, screen: { modes: { mouseTrackingMode: "none" }, buffer: { active: { type: "alternate" } } }, write: (data: Buffer) => written.push(data.toString()), flush: () => new Promise(() => undefined) };
  const pane = { id: "w1:p1", terminalId: "term_a" };
  const daemon = Object.assign(new EventEmitter(), { state: { panes: new Map([[pane.id, pane]]) }, terminals: new Map([[pane.id, terminal]]), paneAliases: new Map(), agentPane: null, wantPaneSize: (_id: string, _pane: string, size: unknown) => sizes.push(structuredClone(size)) });
  const sent: { event: string; data: { message?: string } }[] = [];
  const read = new AttachRegistry(daemon as unknown as Daemon).open(new EventEmitter() as unknown as Socket, { send: (message: never) => sent.push(message) } as unknown as Outbox, { id: "1", method: "terminal.attach", params: { target: "term_a", mode: "control", cols: 40, rows: 6 } });
  const wrong = ["not json", "null", "3", "[]", "{}", '{"type":"boom"}', '{"type":"input","bytes":5}', '{"type":"resize","cols":"x","rows":1}', '{"type":"resize","cols":0,"rows":1}', '{"type":"resize","cols":1000000000,"rows":2}', '{"type":"scroll","direction":"up"}', '{"type":"scroll","direction":"side","lines":1}', '{"type":"mouse","action":"down","column":-1,"row":0}'];
  for (const line of wrong) read(line);
  assert.deepEqual(sent.map(({ event }) => event), wrong.map(() => "terminal_input_ignored"));
  assert.ok(sent.every(({ data }) => data.message!.startsWith("invalid request")));
  read('{"type":"input","bytes":"aGk="}');
  read('{"type":"resize","cols":50,"rows":7}');
  assert.deepEqual(written, ["hi"]);
  assert.deepEqual(sizes, [{ cols: 40, rows: 6 }, { cols: 50, rows: 7 }]);
});
