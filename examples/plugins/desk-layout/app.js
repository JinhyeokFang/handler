import { arrange, pick } from "./places.js";

export function activate(api) {
  const { h, icon } = api.ui;
  const { host } = api;

  function tool(name, label, run, more = "") {
    return h("button", { class: `desk-button ${more}`, type: "button", title: label, "aria-label": label, onclick: run }, icon(name));
  }

  api.registerLayout({
    id: "desk",
    title: api.t("title"),
    create({ mountPane }) {
      const team = h("h1", { class: "desk-team" });
      const top = h(
        "header",
        { class: "desk-top" },
        tool("chevronLeft", api.t("before"), () => api.runAction("previous_workspace")),
        team,
        tool("chevronRight", api.t("after"), () => api.runAction("next_workspace")),
        h("span", { class: "desk-gap" }),
        tool("plus", api.t("new_tab"), () => api.runAction("new_tab")),
        tool("search", api.t("search"), () => api.runAction("search")),
        tool("dashboard", api.t("dashboard"), () => api.ui.openDashboard(), "to-dashboard"),
        tool("settings", api.t("settings"), () => api.runAction("settings")),
        tool("sidebar", api.t("plain"), () => api.runAction("handler.layout.toggle")),
      );
      const surface = h("div", { class: "desk-surface" });
      const element = h("div", { class: "desk" }, surface, top);
      const sheets = new Map();

      function sheetOf(paneId) {
        const known = sheets.get(paneId);
        if (known) return known;
        const mount = mountPane(paneId);
        const box = h("div", { class: "desk-sheet", dataset: { key: paneId } }, mount.element);
        box.addEventListener("click", () => box.classList.contains("small") && void host.focusPane(paneId));
        surface.append(box);
        const sheet = { box, mount };
        sheets.set(paneId, sheet);
        return sheet;
      }

      function place(box, { left, top: from, width, height }, { x, y, scale, tilt }) {
        Object.assign(box.style, { left: `${left}px`, top: `${from}px`, width: `${width}px`, height: `${height}px`, transform: `translate(${x}px, ${y}px) rotate(${tilt}deg) scale(${scale})` });
      }

      function render() {
        const now = host.snapshot();
        if (!now || element.clientWidth === 0) return;
        const own = now.panes.filter((pane) => pane.workspace_id === now.focused_workspace_id && !pane.popup_id);
        const middle = now.focused_pane_id;
        const others = pick(own, middle);
        const wanted = new Set([...(middle ? [middle] : []), ...others.map((pane) => pane.pane_id)]);
        team.textContent = now.workspaces.find((each) => each.workspace_id === now.focused_workspace_id)?.label ?? "";

        for (const [paneId, { box, mount }] of [...sheets]) {
          if (wanted.has(paneId)) continue;
          sheets.delete(paneId);
          mount.dispose();
          box.remove();
        }

        const places = arrange(element.clientWidth, element.clientHeight, others.length);
        for (const paneId of wanted) {
          const at = others.findIndex((pane) => pane.pane_id === paneId);
          const { box, mount } = sheetOf(paneId);
          box.classList.toggle("middle", at < 0);
          box.classList.toggle("small", at >= 0);
          mount.element.inert = at >= 0;
          place(box, places.middle, at < 0 ? { x: 0, y: 0, scale: 1, tilt: 0 } : places.around[at]);
        }
      }

      const watching = new ResizeObserver(render);
      watching.observe(element);
      return { element, render, dispose: () => watching.disconnect() };
    },
  });
}
