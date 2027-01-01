export function activate(api) {
  const { h, patch, errorText } = api.ui;
  const ages = new Intl.RelativeTimeFormat(api.language, { numeric: "auto" });

  function ageOf(at) {
    const days = Math.floor((Date.now() / 1000 - at) / 86_400);
    return days < 60 ? ages.format(-days, "day") : ages.format(-Math.floor(days / 30), "month");
  }

  function createSweep({ params, close }) {
    const element = h("div", { class: "sweep", tabindex: "-1" });
    const { folder } = params;
    const chosen = new Set();
    let base = "";
    let branches = null;
    let deleted = [];
    let problem = "";
    let busy = false;

    async function load() {
      try {
        const found = await api.call("list", { folder });
        base = found.base;
        branches = found.repository ? found.branches : null;
        chosen.clear();
        for (const { name, merged } of found.branches) if (merged) chosen.add(name);
        problem = found.repository ? "" : api.t("no_repository");
      } catch (error) {
        branches = null;
        problem = errorText(error);
      }
      draw();
    }

    async function alone(run) {
      if (busy) return;
      busy = true;
      draw();
      try {
        await run();
      } finally {
        busy = false;
        draw();
      }
    }

    async function change(method, values, asked) {
      const said = await api.call(method, { folder, ...values }).then(() => "", errorText);
      await load();
      const there = new Set((branches ?? []).map(({ name }) => name));
      const names = new Set(asked.map(({ name }) => name));
      deleted = [...deleted.filter(({ name }) => !names.has(name)), ...asked.filter(({ name }) => !there.has(name))];
      problem = [said, problem].filter(Boolean).join("\n");
    }

    async function sweep() {
      const asked = branches.filter(({ name }) => chosen.has(name));
      const unmerged = asked.filter(({ merged }) => !merged);
      if (unmerged.length > 0 && !(await api.ui.confirm(api.t("confirm", { count: unmerged.length, base }), unmerged.map(({ name }) => name).join("\n"), api.t("delete_anyway")))) return;
      await change("delete", { names: asked.map(({ name }) => name) }, asked);
    }

    function row({ name, at, subject, merged, gone }) {
      const toggle = () => {
        if (!chosen.delete(name)) chosen.add(name);
        draw();
      };
      return h(
        "label",
        { class: "sweep-row" },
        h("input", { type: "checkbox", checked: chosen.has(name) ? "" : undefined, disabled: busy ? "" : undefined, onchange: toggle }),
        h("span", { class: "sweep-name" }, name),
        h("span", { class: `sweep-mark${merged ? " merged" : ""}` }, merged ? api.t("merged") : gone ? api.t("gone") : api.t("unmerged")),
        h("span", { class: "sweep-subject" }, subject),
        h("span", { class: "sweep-when" }, ageOf(at)),
      );
    }

    function draw() {
      const undo = deleted.length > 0 ? h("button", { class: "plugin-button", type: "button", disabled: busy ? "" : undefined, onclick: () => alone(() => change("restore", { branches: deleted }, deleted)) }, api.t("undo", { count: deleted.length })) : null;
      patch(element, [
        h("header", { class: "sweep-head" }, h("h2", {}, api.t("title")), h("span", {}, api.ui.shortenHome(folder))),
        problem ? h("p", { class: "sweep-note" }, problem) : null,
        branches?.length === 0 ? h("p", { class: "sweep-note" }, api.t("none")) : null,
        h("div", { class: "sweep-list" }, ...(branches ?? []).map(row)),
        h("footer", { class: "sweep-foot" },
          undo,
          h("button", { class: "plugin-button", type: "button", onclick: close }, api.t("close")),
          h("button", { class: "plugin-button sweep-go", type: "button", disabled: busy || !branches || chosen.size === 0 ? "" : undefined, onclick: () => alone(sweep) }, api.t("delete", { count: chosen.size }))),
      ]);
    }

    draw();
    void load();
    return { element, focus: () => element.focus(), dispose: () => element.remove() };
  }

  const open = (folder) => api.request("plugin.pane.open", { plugin_id: api.id, entrypoint: "sweep", params: { folder } });

  api.registerView("sweep", createSweep);
  api.registerAction("open", async ({ focused_pane_cwd: folder }) => {
    if (folder) await open(folder);
  });
  api.registerTabMenu({
    id: "sweep",
    items(tabId) {
      const folder = api.host.snapshot()?.panes.find((pane) => pane.tab_id === tabId)?.cwd;
      return folder ? [{ label: api.t("menu"), action: () => void open(folder) }] : [];
    },
  });
}
