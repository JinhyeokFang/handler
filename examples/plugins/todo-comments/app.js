export function activate(api) {
  const { h, icon, patch, errorText } = api.ui;

  function createSide({ folder }) {
    const element = h("div", { class: "todo-side" });
    let answer = null;
    let problem = "";
    let only = null;
    let seen = "";

    async function load() {
      seen = folder();
      try {
        answer = await api.call("find", { folder: seen });
        problem = answer.repository ? "" : api.t("no_repository");
      } catch (error) {
        problem = errorText(error);
      }
      draw();
    }

    function chip(word, count) {
      const choose = () => {
        only = only === word ? null : word;
        draw();
      };
      return h("button", { class: `todo-chip${only === word ? " chosen" : ""}`, type: "button", onclick: choose }, `${word ?? api.t("all")} ${count}`);
    }

    function row({ path, line, word, text }) {
      return h(
        "button",
        { class: "todo-row", type: "button", onclick: () => api.ui.openFile(path, line) },
        h("span", { class: `todo-word todo-${word.toLowerCase()}` }, word),
        h("span", { class: "todo-text" }, text || "—"),
        h("span", { class: "todo-line" }, String(line)),
      );
    }

    function draw() {
      const rows = answer?.rows ?? [];
      const { counts = {}, total = 0 } = answer ?? {};
      const shown = rows.filter(({ word }) => !only || word === only);
      const files = [...Map.groupBy(shown, ({ file }) => file)];
      const refresh = h("button", { class: "todo-refresh", type: "button", title: api.t("refresh"), onclick: load }, icon("reload"));
      patch(element, [
        h("header", { class: "todo-head" }, chip(null, total), ...Object.entries(counts).map(([word, count]) => chip(word, count)), refresh),
        problem ? h("p", { class: "todo-empty" }, problem) : null,
        !problem && answer && rows.length === 0 ? h("p", { class: "todo-empty" }, api.t("none")) : null,
        total > rows.length ? h("p", { class: "todo-empty" }, api.t("more", { shown: rows.length, total })) : null,
        h("div", { class: "todo-list" }, ...files.map(([file, entries]) => h("section", {}, h("h3", { class: "todo-file" }, file), ...entries.map(row)))),
      ]);
    }

    const offSettings = api.settings.onChange(load);
    draw();
    return {
      element,
      render: () => void (folder() !== seen && load()),
      shown: (visible) => void (visible && load()),
      dispose: offSettings,
    };
  }

  api.registerSideView({ id: "list", title: api.t("title"), icon: "file", create: createSide });
  api.registerAction("open", () => api.ui.openSideView("list"));

  api.registerSearch({
    id: "todo",
    title: api.t("title"),
    async search(query) {
      const now = api.host.snapshot();
      const folder = now?.panes.find(({ pane_id }) => pane_id === now.focused_pane_id)?.cwd;
      if (!folder) return [];
      const { rows, total } = await api.call("find", { folder, query });
      return { total, items: rows.map(({ path, file, line, word, text }) => ({ id: `${path}:${line}`, title: text || word, where: `${file}:${line}`, note: word, file: { path, line } })) };
    },
    open: ({ file }) => api.ui.openFile(file.path, file.line),
  });
}
