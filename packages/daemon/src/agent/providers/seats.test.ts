import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agentCan, AGENT_FEATURES, ALL_FEATURES, claudeModes, paneCan } from "@handler/shared";
import { AGENT_FILES, configFiles, instructionFiles } from "./agent-files.js";
import { planModeOf } from "./acp-link.js";
import { PROVIDERS } from "./catalog.js";
import { mentioned } from "./mentions.js";

const mode = (id: string, name = id) => ({ id, name, description: null });

test("the plan mode is found by its ID or its name", () => {
  assert.equal(planModeOf([mode("default"), mode("plan")]), "plan");
  assert.equal(planModeOf([mode("https://agentclientprotocol.com/protocol/session-modes#plan", "Plan")]), "https://agentclientprotocol.com/protocol/session-modes#plan");
  assert.equal(planModeOf([mode("vibe"), mode("planner", "Planner")]), "planner");
  assert.equal(planModeOf([mode("m1", "Plan")]), "m1");
  assert.equal(planModeOf([mode("explain"), mode("airplane")]), null);
});

test("only files that exist are attached, each once", () => {
  const folder = mkdtempSync(join(tmpdir(), "mentions-"));
  for (const name of ["a.txt", "two words.txt"]) writeFileSync(join(folder, name), "");
  assert.deepEqual(mentioned(`see @a.txt, @"two words.txt" and @a.txt but not @gone.txt or me@a.txt`, folder), [join(folder, "a.txt"), join(folder, "two words.txt")]);
});

test("Claude can do everything but start without a conversation, and an older program that reports nothing is read the same way", () => {
  for (const feature of AGENT_FEATURES) assert.equal(agentCan({ agent: "claude" }, feature), ALL_FEATURES[feature]);
  assert.equal(agentCan({ agent: "codex" }, "fork"), false);
  assert.equal(agentCan({ agent: "codex", features: { fork: true } }, "fork"), true);
  assert.equal(paneCan({ kind: "agent", agent: "claude" }, "fork"), true);
  assert.equal(paneCan({ kind: "agent", agent: "codex", agent_features: ["fork"] }, "forkAt"), false);
  assert.equal(paneCan({ kind: "terminal" }, "fork"), false);
});

test("⇧Tab goes through four modes of Claude and never through the ones that skip approval", () => {
  assert.deepEqual(claudeModes().filter((each) => !each.skipped).map(({ id }) => id), ["default", "acceptEdits", "plan", "auto"]);
});

test("every other agent has its files, and a folder given by its variable is used", () => {
  for (const { agent } of PROVIDERS) assert.equal(agent in AGENT_FILES, agent !== "claude", agent);
  const files = AGENT_FILES.codex!;
  assert.deepEqual(instructionFiles(files, "/work", { CODEX_HOME: "/other" }).map(({ path }) => path), [join("/other", "AGENTS.md"), join("/work", "AGENTS.md")]);
  assert.ok(configFiles(files, "/work", {}).every(({ path }) => path.includes(".codex")));
});
