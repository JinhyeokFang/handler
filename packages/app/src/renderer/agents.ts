import { tr } from "@handler/shared/i18n";
import { agentDisplayName } from "@handler/shared/agent-names";
import type { AgentUiProvider, AgentUiProvidersResult } from "@handler/shared";
import { bridge } from "./bridge.js";
import { bridgeOf } from "./far-panes.js";
import { h, layerOfKind, pushLayer } from "./layers.js";
import { on, patch } from "./patch.js";
import { prefs } from "./prefs.js";
import { store } from "./store.js";

const RANK: Record<AgentUiProvider["view"], number> = { chat: 0, terminal: 1, missing: 2 };
const LAST_KEY = "handler.lastAgent";

export async function loadAgents(near: string | null | undefined): Promise<AgentUiProvider[]> {
  const place = near ?? store.focusedWorkspace()?.workspace_id;
  const { providers } = (await (place ? bridgeOf(place) : bridge).request("agent.ui.providers", {})) as unknown as AgentUiProvidersResult;
  return providers.sort((a, b) => RANK[a.view] - RANK[b.view]);
}

export function defaultAgent(workspaceId?: string | null): string {
  const team = workspaceId ? store.workspace(workspaceId) : store.focusedWorkspace();
  return team?.settings?.agent ?? store.config.agents.default;
}

export function lastAgent(): string | null {
  return prefs.getItem(LAST_KEY);
}

export function rememberAgent(agent: string): void {
  prefs.setItem(LAST_KEY, agent);
}

function detail({ view, adapter }: AgentUiProvider): string {
  if (view === "chat") return tr("agents.opens_as_chat");
  if (view === "missing") return tr("agents.not_installed");
  return adapter ? tr("agents.opens_in_terminal_until_adapter", { adapter }) : tr("agents.opens_in_terminal");
}

export function showInstallGuide({ agent, install }: Pick<AgentUiProvider, "agent" | "install">): void {
  layerOfKind("install")?.close();
  const close = h("button", { class: "dialog-button", type: "button" }, tr("window.cancel"));
  const guide = h("button", { class: "dialog-button primary", type: "button" }, tr("agents.open_install_guide"));
  const panel = h(
    "div",
    { class: "dialog install-dialog", role: "dialog", "aria-label": tr("agents.is_not_installed", { agent: agentDisplayName(agent) }) },
    h("div", { class: "task-title" }, tr("agents.is_not_installed", { agent: agentDisplayName(agent) })),
    h("p", { class: "install-text" }, tr("agents.install_it_then_open_again")),
    h("p", { class: "install-link" }, install),
    h("div", { class: "dialog-buttons" }, close, guide),
  );
  const open = () => {
    if (/^https?:/i.test(install)) bridge.openExternal(install);
    layer.close();
  };
  on(close, "click", () => layer.close());
  on(guide, "click", open);
  const layer = pushLayer({
    element: panel,
    kind: "install",
    handleKey(event) {
      if (event.key === "Escape") layer.close();
      else if (event.key === "Enter") (document.activeElement === close ? layer.close : open)();
      else return false;
      return true;
    },
  });
  guide.focus();
}

export function chooseAgent(title: string, near?: string, skipped: string | null = null): Promise<AgentUiProvider | null> {
  layerOfKind("agents")?.close();
  return new Promise((resolve) => {
    let all: AgentUiProvider[] = [];
    let shown: AgentUiProvider[] = [];
    let selected = 0;
    let settled = false;
    const search = h("input", { class: "text-field", type: "text", spellcheck: "false", placeholder: tr("agents.search"), "aria-label": tr("agents.search") });
    const list = h("div", { class: "task-folders agent-choices", role: "listbox", "aria-label": title }, h("div", { class: "task-empty" }, tr("agents.looking")));
    const panel = h("div", { class: "dialog task-dialog agents-dialog", role: "dialog", "aria-label": title }, h("div", { class: "task-title" }, title), search, list);
    const finish = (choice: AgentUiProvider | null) => {
      if (settled) return;
      settled = true;
      layer.close();
      resolve(choice);
    };
    const paint = () => {
      const rows = shown.map((provider, index) => {
        const row = h(
          "button",
          { class: `task-folder${index === selected ? " selected" : ""}${provider.view === "missing" ? " missing" : ""}`, dataset: { key: provider.agent }, type: "button", role: "option", tabindex: "-1", "aria-selected": String(index === selected) },
          h("span", { class: "task-folder-name" }, provider.name),
          h("span", { class: "task-folder-path" }, detail(provider)),
        );
        on(row, "click", () => finish(provider));
        return row;
      });
      patch(list, rows.length > 0 ? rows : [h("div", { class: "task-empty" }, tr("window.no_results"))]);
      list.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
    };
    const filter = () => {
      const words = search.value.trim().toLowerCase();
      shown = all.filter(({ agent, name }) => `${agent} ${name}`.toLowerCase().includes(words));
      selected = 0;
      paint();
    };
    search.addEventListener("input", filter);
    const layer = pushLayer({
      element: panel,
      kind: "agents",
      onClose: () => finish(null),
      handleKey(event) {
        if (event.isComposing || event.keyCode === 229) return false;
        if (event.key === "Escape") finish(null);
        else if (event.key === "Enter") shown[selected] && finish(shown[selected]!);
        else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && shown.length > 0) {
          selected = (selected + (event.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length;
          paint();
        } else return false;
        return true;
      },
    });
    search.focus();
    loadAgents(near).then(
      (agents) => {
        all = agents.filter(({ agent }) => agent !== skipped);
        filter();
      },
      (error: Error) => patch(list, [h("div", { class: "task-empty" }, error.message)]),
    );
  });
}

export async function openAgent(agent: string, params: Record<string, unknown>): Promise<void> {
  const near = (params.workspace_id ?? params.target_pane_id) as string | undefined;
  const provider = (await loadAgents(near)).find((item) => item.agent === agent);
  if (!provider) return;
  if (provider.view === "missing") return showInstallGuide(provider);
  if (agent !== defaultAgent(store.pane(near)?.workspace_id ?? near)) rememberAgent(agent);
  await bridge.request("agent.ui.open", { agent, focus: true, ...params });
}
