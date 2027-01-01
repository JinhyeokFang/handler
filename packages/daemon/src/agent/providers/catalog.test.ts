import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL_AGENTS, interactiveAgentExecutable } from "../agents.js";
import { listProviders, PROVIDERS, providerOf } from "./catalog.js";

test("every known agent is listed once", () => {
  assert.deepEqual(PROVIDERS.map(({ agent }) => agent).toSorted(), ALL_AGENTS.toSorted());
  for (const { agent, cli, install } of PROVIDERS) {
    assert.equal(cli, interactiveAgentExecutable(agent));
    assert.ok(install.startsWith("https://"));
  }
});

test("what is installed decides how an agent opens", () => {
  const views = (installed: string[]) => Object.fromEntries(listProviders((command) => (installed.includes(command) ? `/bin/${command}` : null)).map(({ agent, view }) => [agent, view]));
  assert.equal(views([]).codex, "missing");
  assert.equal(views(["codex"]).codex, "chat");
  assert.equal(views(["amp"]).amp, "terminal");
  assert.equal(views(["amp", "amp-acp"]).amp, "chat");
  assert.equal(providerOf("nobody"), null);
});
