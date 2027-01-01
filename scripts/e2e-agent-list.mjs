import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { shotRoot, testEnv } from "./test-env.mjs";

const env = await testEnv("e2e-agent-list");
const { configDir, requestOnce: call } = env;
const config = (text) => writeFileSync(join(configDir, "config.toml"), `onboarding = false\n${text}`);
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

mkdirSync(join(configDir, "bin"), { recursive: true });
writeFileSync(
  join(configDir, "bin", "ssh"),
  `#!/bin/sh\nfor each in "$@"; do last=$each; [ "$each" = locked ] && { echo "t@locked: Permission denied (publickey)." >&2; exit 255; }; done\nexec /bin/sh -c "$last"\n`,
  { mode: 0o755 },
);
process.env.PATH = `${join(configDir, "bin")}:${process.env.PATH}`;
for (const name of [".zprofile", ".zshrc", ".profile"]) writeFileSync(join(env.home, name), `export PATH="${join(configDir, "bin")}:$PATH"\n`, { flag: "a" });
writeFileSync(
  join(configDir, "endpoints.json"),
  JSON.stringify({ version: 1, selected_profile: null, ssh: [{ id: "a".repeat(32), label: "build box", target: "locked", session: "default", enabled: true }, { id: "b".repeat(32), label: "off", target: "x", session: "default", enabled: false }] }),
);
config("");
try {
  const app = await env.launch();
  const page = await app.firstWindow();
  await page.waitForSelector("#sidebar .workspace-item, .sidebar-spaces", { timeout: 20_000 });
  const first = (await call("workspace.create", { label: "alpha", cwd: configDir, focus: true })).root_pane.pane_id;
  const second = (await call("workspace.create", { label: "beta", cwd: configDir, focus: false })).root_pane.pane_id;
  await sleep(1500);
  const report = (pane_id, agent, state, seq) => call("pane.report_agent", { pane_id, source: "test:x", agent, state, seq });
  await report(first, "codex", "working", 1);
  await report(second, "opencode", "blocked", 1);
  await call("pane.report_metadata", { pane_id: second, source: "test:x", tokens: { load: "91", hide: "yes" }, seq: 2 });
  const rows = () => page.locator(".agent-item").evaluateAll((items) => items.map((item) => ({ pane: item.dataset.paneId, lines: [...item.querySelectorAll(".token-row")].map((line) => line.innerText.replace(/\s+/g, " ").trim()) })));
  const until = async (act, ok) => {
    let got;
    for (let i = 0; i < 60; i++) {
      got = await act();
      if (ok(got)) return got;
      await sleep(100);
    }
    return got;
  };
  const listed = await until(rows, (got) => got.length === 2);
  check("one line per agent", listed.length === 2 && listed[0].pane === first && listed[0].lines.join("/").includes("alpha") && listed[0].lines.join("/").includes("codex"), JSON.stringify(listed));
  await page.screenshot({ path: join(shotRoot, "agent-list.png") });

  await page.locator(".agent-item", { hasText: "beta" }).click();
  check("a click goes to the pane", (await until(async () => (await call("session.snapshot")).snapshot.focused_pane_id, (id) => id === second)) === second);

  await page.locator(".agent-sort").click();
  const sorted = await until(rows, (got) => got[0]?.pane === second);
  check("the sort button puts urgent ones first", sorted[0]?.pane === second, sorted.map((row) => row.pane).join(" "));

  config(`[ui.sidebar.agents]\nrows = [["state_text", "agent"], [{ token = "$load", fg = "#00ff00", rules = [{ gt = 90, fg = "#ff0000", bold = true }] }, { token = "$hide", rules = [{ equals = "YES", ignore_case = true, hide = true }] }]]\n[ui.sidebar.agents.rows_by_agent]\ncodex = [["workspace"]]\n`);
  await call("server.reload_config");
  const custom = await until(rows, (got) => got.some((row) => row.lines[0] === "alpha"));
  const load = await page.locator(".agent-item .token", { hasText: "91" }).evaluate((item) => [getComputedStyle(item).color, getComputedStyle(item).fontWeight]);
  check("row layout, rows per kind, conditional colors, hiding", custom.some((row) => row.lines.length === 1 && row.lines[0] === "alpha") && custom.some((row) => row.lines[1] === "91") && load[0] === "rgb(255, 0, 0)" && load[1] === "700", JSON.stringify([custom, load]));

  await call("agent.view.set", { source: "test:x", label: "막힌 것", filter: { op: "eq", field: "status", value: "blocked" }, sort: [{ field: "agent" }] });
  const viewed = await until(rows, (got) => got.length === 1);
  check("agent.view.set filters the list", viewed.length === 1 && viewed[0].pane === second && (await page.locator(".agent-view").innerText()) === "막힌 것");
  await call("agent.view.clear", {});
  check("agent.view.clear brings it back", (await until(rows, (got) => got.length === 2)).length === 2);

  const before = await page.locator(".sidebar-agents").boundingBox();
  const bar = await page.locator(".sidebar-section-divider").boundingBox();
  await page.mouse.move(bar.x + 40, bar.y + 3);
  await page.mouse.down();
  await page.mouse.move(bar.x + 40, bar.y + 83, { steps: 4 });
  await page.mouse.up();
  const after = await page.locator(".sidebar-agents").boundingBox();
  const saved = (await call("client.state")).ui_state.sidebar_section_split;
  check("dragging the border changes the ratio and saves it", after.height < before.height - 40 && saved > 0.5, `${before.height} → ${after.height}, ${saved}`);

  const machine = await until(() => page.locator(".machine-item").allInnerTexts(), (got) => got[0]?.includes("인증 필요"));
  check("saved machines and their status", machine.length === 1 && machine[0].includes("build box") && machine[0].includes("인증 필요"), JSON.stringify(machine));
  await page.locator(".machine-item").click();
  const toast = await until(() => page.locator(".toast").allInnerTexts(), (got) => got.join().includes("Permission denied"));
  check("a failed connection gives the reason", toast.join().includes("Permission denied"), toast.join(" | ").slice(0, 200));
  await page.screenshot({ path: join(shotRoot, "agent-list-machines.png") });

  config("[ui.sidebar.agents]\nshow = false\n");
  await call("server.reload_config");
  check("show = false hides the list", (await until(() => page.locator(".sidebar-agents").count(), (count) => count === 0)) === 0);
} catch (error) {
  failed += 1;
  console.error(error);
} finally {
  await env.stop();
}
process.exit(failed ? 1 : 0);
