import { tr } from "@handler/shared/i18n";
import { prefs } from "./prefs.js";
import { h, pushLayer, type Layer } from "./layers.js";
import { workingLabels } from "./keys.js";
import { namedActions, pluginTabEntries, resolveActionId } from "./plugin-host.js";
import { iconMarkup } from "./plugin-screens.js";
import { newTabViews } from "./side/tab.js";
import { store } from "./store.js";
import { ICONS, iconElement } from "./icons.js";
import { agentDisplayName } from "@handler/shared/agent-names";
import { defaultAgent, lastAgent } from "./agents.js";

export type PaneKindChoice = { kind: "terminal" | "agent" | "claude" } | { agent: string | null } | { task: true } | { command: number } | { view: string };

interface Option {
  key: string;
  label: string;
  detail: string;
  image: Element;
  choice: PaneKindChoice;
}

interface View {
  view: string;
  label: string;
  image: Element;
  key: string;
  detail: string;
}

const LAST_KEY = "handler.lastPaneKind";
let open: Layer | null = null;

function lastKind(): "terminal" | "agent" {
  return ["agent", "claude"].includes(prefs.getItem(LAST_KEY) ?? "") ? "agent" : "terminal";
}

function viewsFor(tabId: string): View[] {
  const entries = pluginTabEntries().map(({ key, tab }) => ({ view: key, label: tab.title, image: iconElement(iconMarkup(tab.icon)), key: tab.key ?? "", detail: tab.detail ?? "" }));
  return [...entries, ...newTabViews(tabId)];
}

function withKeys(views: View[], taken: string[]): View[] {
  const used = new Set(taken);
  const wanted = views.map((view) => {
    const key = view.key && !used.has(view.key) ? view.key : "";
    used.add(key);
    return { ...view, key };
  });
  return wanted.map((view) => {
    if (view.key) return view;
    const key = [...`${view.view.split("/").at(-1)}abcdefghijklmnopqrstuvwxyz`.toUpperCase()].find((letter) => /[A-Z]/.test(letter) && !used.has(letter)) ?? "";
    used.add(key);
    return { ...view, key };
  });
}

const COLUMNS = 2;

export function choosePaneKind(opts: { anchor: HTMLElement | null; title: string; commands: boolean; viewsFor?: string; workspaceId?: string }): Promise<PaneKindChoice | null> {
  const setting = store.config.ui.new_pane_kind;
  if (setting !== "ask") {
    if (!opts.commands) return Promise.resolve({ kind: setting });
  }
  open?.close();
  const own = defaultAgent(opts.workspaceId);
  const options: Option[] = [
    { key: "T", label: tr("window.terminal"), detail: tr("window.open_a_shell_in_the_current"), image: iconElement(ICONS.terminal), choice: { kind: "terminal" } },
    { key: "C", label: agentDisplayName(own), detail: tr("window.start_a_new_session_in_the"), image: iconElement(ICONS.sparkle), choice: { kind: "agent" } },
    { key: "N", label: tr("window.give_claude_a_task", { agent: agentDisplayName(own) }), detail: tr("window.choose_a_folder_first_prompt_and"), image: iconElement(ICONS.sparkle), choice: { task: true } },
  ];
  const recent = lastAgent();
  if (recent && recent !== own) options.push({ key: "G", label: agentDisplayName(recent), detail: tr("window.start_a_new_session_in_the"), image: iconElement(ICONS.sparkle), choice: { agent: recent } });
  options.push({ key: "A", label: tr("window.other_agents"), detail: tr("window.other_agents_detail"), image: iconElement(ICONS.sparkle), choice: { agent: null } });
  const firstView = options.length;
  if (opts.viewsFor !== undefined) options.push(...withKeys(viewsFor(opts.viewsFor), [...options.map(({ key }) => key)]).map(({ view, ...rest }) => ({ ...rest, choice: { view } })));
  const lastView = options.length;
  if (opts.commands) {
    const titles = new Map(namedActions().map(({ id, title }) => [id, title]));
    (store.keymap?.commands ?? []).slice(0, 7).forEach(({ command, bindings }, index) => {
      const known = command.type === "plugin_action" ? titles.get(resolveActionId(command.command)) : undefined;
      options.push({ key: String(index + 3), label: known ?? command.description ?? command.command, detail: workingLabels(store.keymap!, bindings).join(" / "), image: iconElement(ICONS.more), choice: { command: index } });
    });
  }
  let selected = Math.max(0, options.findIndex((o) => "kind" in o.choice && o.choice.kind === lastKind()));
  return new Promise((resolve) => {
    let settled = false;
    const finish = (choice: PaneKindChoice | null) => {
      if (settled) return;
      settled = true;
      if (choice && "kind" in choice) prefs.setItem(LAST_KEY, choice.kind);
      open?.close();
      resolve(choice);
    };
    const menu = h("div", { class: `launcher${opts.anchor ? "" : " centered"}` }, h("div", { class: "launcher-title" }, opts.title));
    if (opts.anchor) {
      const rect = opts.anchor.getBoundingClientRect();
      Object.assign(menu.style, { left: `${Math.max(8, Math.min(rect.left, window.innerWidth - 340))}px`, top: `${rect.bottom + 6}px` });
    }
    const grid = h("div", { class: "launcher-views" });
    const isView = (index: number) => index >= firstView && index < lastView;
    const rows = options.map((option, index) => {
      if (index === firstView && firstView < lastView) menu.append(h("div", { class: "launcher-title" }, tr("window.screens")), grid);
      const row = h(
        "button",
        { class: "launcher-row", title: option.detail || option.label, dataset: { choice: "view" in option.choice ? option.choice.view : "" } },
        h("span", { class: "launcher-key" }, option.key),
        h("span", { class: "launcher-icon" }, option.image),
        h("span", { class: "launcher-text" }, h("span", { class: "launcher-label" }, option.label), isView(index) ? null : h("span", { class: "launcher-detail" }, option.detail)),
      );
      row.addEventListener("click", () => finish(option.choice));
      row.addEventListener("mousemove", (event) => {
        if (selected === index || (event.movementX === 0 && event.movementY === 0)) return;
        selected = index;
        paint();
      });
      (isView(index) ? grid : menu).append(row);
      return row;
    });
    menu.append(h("div", { class: "launcher-hint" }, `↑↓ Enter · ${options.slice(0, firstView).map((option) => option.key).join(" / ")} · Esc`));
    const paint = () => rows.forEach((row, index) => {
      row.classList.toggle("selected", index === selected);
      if (index === selected) row.scrollIntoView({ block: "nearest" });
    });
    const go = (by: number) => {
      const next = isView(selected) && isView(selected + by * COLUMNS) ? selected + by * COLUMNS : isView(selected) ? (by > 0 ? lastView : firstView - 1) : selected + by;
      selected = (next + options.length) % options.length;
    };
    paint();
    open = pushLayer({
      element: menu,
      kind: "launcher",
      onClose: () => {
        open = null;
        finish(null);
      },
      handleKey: (event) => {
        if (event.key === "Escape") finish(null);
        else if (event.key === "ArrowDown") go(1);
        else if (event.key === "ArrowUp") go(-1);
        else if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && isView(selected)) selected = Math.max(firstView, Math.min(lastView - 1, selected + (event.key === "ArrowRight" ? 1 : -1)));
        else if (event.key === "Enter") finish(options[selected]!.choice);
        else {
          const letter = /^Key([A-Z])$/.exec(event.code)?.[1] ?? /^Digit([1-9])$/.exec(event.code)?.[1];
          const match = letter && !event.metaKey && !event.ctrlKey && !event.altKey ? options.find((o) => o.key === letter) : undefined;
          if (!match) return true;
          finish(match.choice);
          return true;
        }
        paint();
        return true;
      },
    });
    open.element.classList.add("launcher-backdrop");
    if (!opts.anchor) open.element.classList.add("centered");
  });
}
