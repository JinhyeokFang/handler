import { folderOf } from "@handler/shared/talk/home";
import { tr } from "@handler/shared/i18n";
import type { AgentUiFolder, AgentUiFoldersResult } from "@handler/shared";
import { errorText } from "./kit/call.js";
import { agentDisplayName } from "@handler/shared/agent-names";
import { defaultAgent, loadAgents } from "./agents.js";
import { bridge as ownBridge } from "./bridge.js";
import { bridgeOf } from "./far-panes.js";
import { passedText } from "./message-send.js";
import { shortenHome } from "./home.js";
import { h, layerOfKind, pushLayer } from "./layers.js";
import { on, patch } from "./patch.js";
import { pluginNewTaskOptions, reportPluginError } from "./plugin-host.js";
import { store } from "./store.js";

export interface TaskPlace {
  placement: "tab" | "workspace" | "split";
  workspaceId?: string;
  targetPaneId?: string;
  direction?: "right" | "down";
}

const LOOKUP_MS = 250;
let unsent = "";

function parentOf(path: string): string {
  return folderOf(shortenHome(path)) || "/";
}

export function openTaskDialog(place: TaskPlace): void {
  layerOfKind("task")?.close();
  const team = store.workspace(place.workspaceId) ?? store.workspace(store.pane(place.targetPaneId)?.workspace_id) ?? store.focusedWorkspace();
  const current = store.workspace(place.workspaceId)?.settings?.cwd ?? store.paneCwd(place.targetPaneId ?? store.focusedPaneId());
  const bridge = team ? bridgeOf(team.workspace_id) : ownBridge;
  let folders: AgentUiFolder[] = [];
  let shown: AgentUiFolder[] = [];
  let selected: AgentUiFolder | null = null;
  let useWorktree = false;
  let starting = false;
  let closed = false;
  let asked = 0;
  let timer = 0;

  const own = defaultAgent(team?.workspace_id);
  const prompt = h("textarea", { class: "text-field task-prompt", rows: "4", placeholder: tr("window.tell_agent_what_to_do", { agent: agentDisplayName(own) }), "aria-label": tr("window.first_prompt") });
  prompt.value = unsent;
  const search = h("input", { class: "text-field", type: "text", spellcheck: "false", placeholder: tr("window.search_by_name_or_enter_a"), "aria-label": tr("window.search_folders") });
  const pick = h("button", { class: "dialog-button", type: "button" }, tr("window.choose_folder"));
  const list = h("div", { class: "task-folders", role: "listbox", "aria-label": tr("window.folder") }, h("div", { class: "task-empty" }, tr("window.loading_recent_folders")));
  const toggle = h("input", { type: "checkbox" });
  const toggleText = h("span", {}, tr("window.start_in_a_new_worktree"));
  const branch = h("input", { class: "text-field task-branch", type: "text", spellcheck: "false", placeholder: tr("window.branch_name_automatic_if_empty"), "aria-label": tr("window.branch_name") });
  const agent = h("select", { class: "st-select", "aria-label": tr("agents.agent") }, h("option", { value: own }, agentDisplayName(own)));
  const agentRow = h("label", { class: "task-option", hidden: "" }, h("span", {}, tr("agents.agent")), agent);
  const heading = h("div", { class: "task-title" }, tr("window.new_agent_task", { agent: agentDisplayName(own) }));
  const problem = h("div", { class: "task-error" });
  const options = pluginNewTaskOptions().flatMap(({ pluginId, value }) => {
    try {
      return [value.create({ settings: { ...team?.settings }, agent: () => agent.value, changed: () => (problem.textContent = "") })];
    } catch (error) {
      reportPluginError(pluginId, `new task ${value.id}`, error);
      return [];
    }
  });
  const cancel = h("button", { class: "dialog-button", type: "button" }, tr("window.cancel"));
  const start = h("button", { class: "dialog-button primary", type: "button" }, tr("window.start"));
  const panel = h(
    "div",
    { class: "dialog task-dialog", role: "dialog", "aria-label": tr("window.new_agent_task", { agent: agentDisplayName(own) }) },
    heading,
    agentRow,
    h("div", { class: "task-label" }, tr("window.first_prompt")),
    prompt,
    h("div", { class: "task-label" }, tr("window.folder")),
    h("div", { class: "task-search" }, search, pick),
    list,
    h("label", { class: "task-worktree" }, toggle, toggleText),
    branch,
    ...options.map(({ element }) => element),
    problem,
    h("div", { class: "dialog-buttons" }, cancel, start),
  );

  const canWorktree = () => !!selected?.repo && !selected.worktree;
  const paint = () => {
    patch(
      list,
      shown.length > 0
        ? shown.map((folder) => {
            const row = h(
              "button",
              { class: `task-folder${folder.path === selected?.path ? " selected" : ""}`, dataset: { key: folder.path }, type: "button", role: "option", tabindex: "-1", "aria-selected": String(folder.path === selected?.path), title: folder.path },
              h("span", { class: "task-folder-name" }, folder.name),
              h("span", { class: "task-folder-path" }, parentOf(folder.path)),
              folder.worktree ? h("span", { class: "task-folder-tag" }, "worktree") : null,
            );
            on(row, "click", () => choose(folder));
            on(row, "dblclick", () => void launch());
            return row;
          })
        : [h("div", { class: "task-empty" }, tr("window.no_results"))],
    );
    list.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
    toggle.disabled = !canWorktree();
    toggle.checked = useWorktree && canWorktree();
    toggleText.textContent = !selected || canWorktree() ? tr("window.start_in_a_new_worktree_opens") : selected.worktree ? tr("window.this_is_already_a_worktree_folder") : tr("window.this_isnt_a_git_repository_so");
    branch.hidden = !toggle.checked;
    start.disabled = !selected || starting;
  };
  const choose = (folder: AgentUiFolder) => {
    selected = folder;
    paint();
  };
  const filter = () => {
    const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    shown = folders.filter((folder) => words.every((word) => folder.path.toLowerCase().includes(word)));
    if (!selected || !shown.includes(selected)) selected = shown[0] ?? null;
    paint();
  };
  const load = async (cwd: string | null, picked: boolean) => {
    const turn = ++asked;
    try {
      const result = (await bridge.request("agent.ui.recent_folders", cwd ? { cwd } : {})) as unknown as AgentUiFoldersResult;
      if (closed || turn !== asked) return;
      if (picked) {
        const found = result.folders.find((folder) => folder.path === result.cwd);
        if (!found) return;
        folders = [found, ...folders.filter((folder) => folder.path !== found.path)];
        shown = [found];
        choose(found);
        return;
      }
      folders = result.folders;
      filter();
    } catch (error) {
      if (!closed && turn === asked) problem.textContent = errorText(error);
    }
  };
  const move = (delta: number) => {
    if (shown.length === 0) return;
    const index = selected ? shown.indexOf(selected) : -1;
    choose(shown[(index + delta + shown.length) % shown.length]!);
  };
  const launch = async () => {
    if (!selected || starting) return;
    const text = prompt.value.trim();
    const claude = agent.value === "claude";
    const missing = options.map((option) => option.problem?.(text) ?? null).find(Boolean);
    if (missing) {
      problem.textContent = missing;
      prompt.focus();
      return;
    }
    starting = true;
    problem.textContent = "";
    paint();
    const chosen = Object.assign({}, ...options.map((option) => option.values(text)));
    try {
      const first = text ? await passedText(null, text) : "";
      if (toggle.checked) {
        const created = (await bridge.request("worktree.create", { cwd: selected.path, branch: branch.value.trim() || null, focus: true })) as unknown as { root_pane: { pane_id: string } };
        await bridge.request("agent.ui.convert", { pane_id: created.root_pane.pane_id, agent: agent.value, argv: first ? (claude ? ["--", first] : [first]) : [], typed: true, ...chosen });
      } else {
        await bridge.request("agent.ui.open", {
          agent: agent.value,
          placement: place.placement,
          ...(place.placement === "tab" && place.workspaceId ? { workspace_id: place.workspaceId } : {}),
          ...(place.placement === "split" ? { target_pane_id: place.targetPaneId ?? store.focusedPaneId(), direction: place.direction ?? "right" } : {}),
          cwd: selected.path,
          focus: true,
          ...(first ? { prompt: first, typed: true } : {}),
          ...chosen,
        });
      }
      prompt.value = "";
      layer.close();
    } catch (error) {
      problem.textContent = errorText(error);
      starting = false;
      paint();
    }
  };

  search.addEventListener("input", () => {
    window.clearTimeout(timer);
    asked += 1;
    problem.textContent = "";
    filter();
    const typed = search.value.trim();
    if (/^[~/]/.test(typed)) timer = window.setTimeout(() => void load(typed, true), LOOKUP_MS);
  });
  toggle.addEventListener("change", () => {
    useWorktree = toggle.checked;
    paint();
    if (useWorktree) branch.focus();
  });
  agent.addEventListener("change", () => {
    const name = agent.selectedOptions[0]!.text;
    heading.textContent = tr("window.new_agent_task", { agent: name });
    prompt.placeholder = tr("window.tell_agent_what_to_do", { agent: name });
    for (const option of options) option.update?.();
  });
  pick.addEventListener("click", () => {
    void bridge.pickFolder(selected?.path ?? current).then((path) => {
      if (!path || closed) return;
      search.value = "";
      void load(path, true);
    });
  });
  cancel.addEventListener("click", () => layer.close());
  start.addEventListener("click", () => void launch());

  const layer = pushLayer({
    element: panel,
    kind: "task",
    onClose: () => {
      closed = true;
      unsent = prompt.value;
      window.clearTimeout(timer);
      for (const option of options) option.dispose?.();
    },
    handleKey(event) {
      if (event.isComposing || event.keyCode === 229) return false;
      const target = event.target as HTMLElement | null;
      if (event.key === "Escape") {
        layer.close();
        return true;
      }
      if (event.key === "Tab") {
        const stops = [agent, prompt, search, pick, toggle, branch, ...options.map(({ field }) => field), cancel, start].filter((el) => !el.closest("[hidden]") && !(el as HTMLButtonElement).disabled);
        const index = stops.indexOf(document.activeElement as HTMLElement);
        stops[(index + (event.shiftKey ? -1 : 1) + stops.length) % stops.length]!.focus();
        return true;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        if (target instanceof HTMLSelectElement) return false;
        if (target === pick || target === cancel) target.click();
        else void launch();
        return true;
      }
      if (event.key === " " && (target instanceof HTMLButtonElement || target === toggle)) {
        target!.click();
        return true;
      }
      if (target === search && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        move(event.key === "ArrowDown" ? 1 : -1);
        return true;
      }
      return false;
    },
  });
  paint();
  requestAnimationFrame(() => {
    prompt.focus();
    prompt.setSelectionRange(prompt.value.length, prompt.value.length);
  });
  void load(current, false);
  loadAgents(team?.workspace_id).then(
    (agents) => {
      const chats = agents.filter((item) => item.view === "chat" && item.agent !== own);
      if (closed || chats.length === 0) return;
      agent.append(...chats.map(({ agent: id, name }) => h("option", { value: id }, name)));
      agentRow.hidden = false;
    },
    (error: Error) => console.warn("agent.ui.providers failed", error),
  );
}
