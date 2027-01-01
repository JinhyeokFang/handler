import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import { waitMatchedData } from "./methods.js";

const schemaPath = fileURLToPath(new URL("../../../cli/assets/api-schema.json", import.meta.url));
const ajv = new Ajv2020.default({ strict: false, validateFormats: false });
ajv.addSchema({ ...JSON.parse(readFileSync(schemaPath, "utf8")), $id: "api" });
const success = ajv.getSchema("api#/schemas/success_response")!;

function response(source: Record<string, unknown>) {
  return { id: "t", result: { type: "wait_matched", event: { event: "pane_agent_status_changed", data: waitMatchedData(source) } } };
}

test("events.wait wait_matched passes the success_response schema", () => {
  const ok = response({ type: "pane_agent_status_changed", pane_id: "w1:p2", workspace_id: "w1", agent_status: "idle", agent: "claude", title: "t", state_labels: {} });
  assert.equal(success(ok), true, ajv.errorsText(success.errors));
  assert.deepEqual(ok.result.event.data, { type: "pane_agent_status_changed", pane_id: "w1:p2", workspace_id: "w1", agent_status: "idle", agent: "claude", title: "t" });
});

test("events.wait wait_matched drops PaneInfo fields that are not in the schema", () => {
  const fromPaneInfo = response({ pane_id: "w1:p2", workspace_id: "w1", agent_status: "blocked", agent: null, kind: "agent", focused: true, cwd: "/tmp", state_labels: { a: "b" } });
  assert.equal(success(fromPaneInfo), true, ajv.errorsText(success.errors));
  assert.deepEqual(fromPaneInfo.result.event.data, { type: "pane_agent_status_changed", pane_id: "w1:p2", workspace_id: "w1", agent_status: "blocked", state_labels: { a: "b" } });
});
