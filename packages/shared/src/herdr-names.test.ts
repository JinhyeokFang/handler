import { test } from "node:test";
import assert from "node:assert/strict";
import { setConfigText } from "./config.js";
import { agentSource, currentConfig } from "./herdr-names.js";

test("herdr's notification settings are read, and saving keeps only the new names", () => {
  assert.deepEqual(currentConfig({ ui: { toast: { delivery: "herdr", herdr: { position: "top-left" } } } }), { ui: { toast: { delivery: "handler", handler: { position: "top-left" } } } });
  assert.deepEqual(currentConfig({ ui: { toast: { herdr: { position: "top-left" }, handler: { position: "top-right" } } } }), { ui: { toast: { handler: { position: "top-right" } } } });
  const next = setConfigText('[ui.toast.herdr]\nposition = "top-left"\n', "ui.toast.handler", "position", "top-right");
  assert.equal(next.includes("top-left"), false);
  assert.match(next, /\[ui\.toast\.handler\]\nposition = "top-right"/);
});

test("agent reports sent by Handler count as coming from herdr's source", () => {
  assert.equal(agentSource("handler:claude"), "herdr:claude");
  assert.equal(agentSource("herdr:claude"), "herdr:claude");
  assert.equal(agentSource("custom:claude"), "custom:claude");
});
