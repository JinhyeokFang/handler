import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { Daemon, MethodContext } from "../daemon.js";
import type { ApiFailure } from "../state.js";
import { registerServerMethods } from "./server.js";

type Method = (params: Record<string, unknown>, context: MethodContext) => unknown;

function windows() {
  const methods: Record<string, Method> = {};
  const invoked: unknown[] = [];
  const daemon = Object.assign(new EventEmitter(), {
    attachedClients: 2,
    registerMethods: (given: Record<string, Method>) => Object.assign(methods, given),
    publish: (_event: string, data: { command_id: string }) => invoked.push(data.command_id),
  });
  registerServerMethods(daemon as unknown as Daemon);
  return {
    invoked,
    tell: (clientId: string, ids: string[]) => methods["client.commands.set"]!({ command_ids: ids }, { clientId }),
    invoke: (id: string) => methods["command.invoke"]!({ command_id: id }, { clientId: null }),
    leave: (clientId: string) => daemon.emit("window_gone", clientId),
  };
}

const stale = (error: ApiFailure) => error.code === "command_not_found";

test("when the app hands over to a new version, the commands of the window that stays are the ones that work", () => {
  const { invoked, tell, invoke, leave } = windows();
  tell("old", ["cmd_old_0"]);
  tell("new", ["cmd_new_0", "cmd_new_1"]);
  tell("old", ["cmd_old_0"]);
  leave("old");
  invoke("cmd_new_1");
  assert.deepEqual(invoked, ["cmd_new_1"]);
  assert.throws(() => invoke("cmd_old_0"), stale);
});

test("a window that changes its commands forgets the earlier ones", () => {
  const { invoked, tell, invoke, leave } = windows();
  tell("one", ["cmd_a_0"]);
  tell("one", ["cmd_b_0"]);
  assert.throws(() => invoke("cmd_a_0"), stale);
  invoke("cmd_b_0");
  assert.deepEqual(invoked, ["cmd_b_0"]);
  leave("one");
  assert.throws(() => invoke("cmd_b_0"), stale);
});
