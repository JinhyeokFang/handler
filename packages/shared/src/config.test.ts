import assert from "node:assert/strict";
import { test } from "node:test";
import { parseConfigText, type HandlerConfig } from "./config.js";

const read = (text: string, defaults: Record<string, unknown> = {}): { config: HandlerConfig; diagnostics: string[] } => {
  const parsed = parseConfigText(text, null, defaults);
  if ("error" in parsed) throw new Error(parsed.error);
  return parsed;
};

test("values that differ per person start empty", () => {
  const { config } = read("");
  assert.deepEqual(config.links, { ticket_pattern: "", ticket_url: "", pull_url: "" });
  assert.deepEqual(config.folders, { screenshots: "", rules: [] });
});

test("user settings go over the values a plugin sets", () => {
  const under = { links: { ticket_url: "https://a/{id}", pull_url: "https://b" }, folders: { screenshots: "~/shots", rules: ["~/rules"] } };
  const { config, diagnostics } = read('[links]\nticket_url = "https://c/{id}"\n', under);
  assert.deepEqual(diagnostics, []);
  assert.equal(config.links.ticket_url, "https://c/{id}");
  assert.equal(config.links.pull_url, "https://b");
  assert.deepEqual(config.folders, { screenshots: "~/shots", rules: ["~/rules"] });
});

test("a value that can't be used is reported and the default is used", () => {
  const { config, diagnostics } = read('[links]\nticket_pattern = "("\n');
  assert.equal(config.links.ticket_pattern, "");
  assert.equal(diagnostics.length, 1);
});

test("without a choice, new Claude panes follow Claude's settings, and a plugin can choose", () => {
  assert.equal(read("").config.session.new_agent_permission_mode, "inherit");
  assert.equal(read("", { session: { new_agent_permission_mode: "auto" } }).config.session.new_agent_permission_mode, "auto");
  assert.equal(read('[session]\nnew_agent_permission_mode = "plan"\n', { session: { new_agent_permission_mode: "auto" } }).config.session.new_agent_permission_mode, "plan");
});
