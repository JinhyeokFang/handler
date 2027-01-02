const MARKS = { waiting: "○", running: "◌", passed: "✓", failed: "✗" };

export async function activate(api) {
  const { h, patch, shortenHome } = api.ui;
  const status = h("button", { class: "tests-status", type: "button", onclick: () => api.ui.openDashboard("tests") });
  const sections = new Set();
  let entries = [];

  const nameOf = (folder) => folder.split(/[\\/]/).at(-1);
  const lastLine = ({ output }) => output.split("\n").filter((line) => line.trim()).at(-1)?.trim() ?? "";
  const lineOf = (entry) => `${MARKS[entry.state]} ${api.t(entry.state)}${entry.state === "failed" ? `: ${lastLine(entry)}` : ""}`;

  async function load() {
    entries = (await api.request("testonsave.list")).result;
    draw();
  }

  function draw() {
    const failed = entries.filter(({ settled }) => settled === "failed");
    const running = entries.some(({ state }) => state === "running");
    const unknown = entries.some(({ settled }) => !settled);
    const [tone, text] = failed.length > 0 ? ["failed", `✗ ${api.t("failing", { names: failed.map(({ folder }) => nameOf(folder)).join(", ") })}`] : unknown ? ["unknown", `◌ ${api.t("running")}`] : ["passed", `✓ ${api.t("all_pass")}`];
    status.className = `tests-status ${tone}${running ? " running" : ""}`;
    status.textContent = text;
    api.setStatus(entries.length > 0 ? status : null);
    for (const changed of sections) changed();
    api.refresh();
  }

  async function watchFolder(folder) {
    const before = entries.find((entry) => entry.folder === folder)?.command ?? api.settings.get("command");
    const command = await api.ui.prompt(api.t("prompt", { folder: shortenHome(folder) }), before, { submitLabel: api.t("watch") });
    if (command?.trim()) await api.request("testonsave.start", { folder, command: command.trim() });
  }

  api.registerAction("watch", async ({ focused_pane_cwd: folder }) => {
    if (folder) await watchFolder(folder);
  });

  api.registerSection("dashboard", {
    id: "tests",
    title: api.t("title"),
    order: 10,
    create({ changed, dashboard }) {
      const element = h("div", { class: "tests-list" });
      sections.add(changed);

      function row(entry) {
        const { folder, command, state, settled, output, ms } = entry;
        const button = (label, method) => h("button", { class: "plugin-button", type: "button", onclick: () => api.request(`testonsave.${method}`, { folder }) }, label);
        const summary = dashboard.row(
          `tests:${folder}`,
          `tests-row ${settled ?? ""}`,
          () => dashboard.showPanel(nameOf(folder), folder, h("pre", { class: "tests-output" }, output || api.t("no_output"))),
          h("span", { class: "tests-mark" }, MARKS[state]),
          h("span", { class: "tests-name" }, nameOf(folder), h("code", {}, command)),
          h("span", { class: "tests-time" }, ms ? `${(ms / 1000).toFixed(1)}s` : ""),
          h("span", { class: "tests-line" }, state === "running" ? api.t("running") : lastLine(entry)),
        );
        return h("div", { class: "tests-entry", dataset: { key: folder } }, summary, button(api.t("run"), "run"), button(api.t("stop"), "stop"));
      }

      const render = () => patch(element, entries.length > 0 ? entries.map(row) : [h("p", { class: "tests-empty" }, api.t("empty"))]);
      return { element, render, dispose: () => void sections.delete(changed) };
    },
  });

  api.registerTeamWork({
    id: "tests",
    list(workspaceId) {
      const panes = api.host.snapshot()?.panes.filter((pane) => pane.workspace_id === workspaceId) ?? [];
      return entries
        .filter(({ folder, state }) => state !== "waiting" && panes.some(({ cwd }) => cwd === folder || cwd?.startsWith(`${folder}/`)))
        .map((entry) => ({ id: entry.folder, paneId: null, title: api.t("title"), line: lineOf(entry) }));
    },
  });

  api.host.bridge.onEvent(({ event }) => {
    if (event === "testonsave_changed") void load();
  });
  api.host.bridge.onReconnect(() => void load());
  await load();
}
