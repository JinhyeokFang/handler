import { folderOf } from "@handler/shared/talk/home";
import { formatTime, tr } from "@handler/shared/i18n";
import type { AgentUiBackgroundKind, AgentUiPlanItem, AgentUiTask, AgentUiTaskOutputResult, AgentUiWork, AgentUiWorkResult, AgentWorkEvent, PaneInfo } from "@handler/shared";
import { backgroundText } from "@handler/shared/agent-pane";
import { AGENT_UI_EVENTS, AGENT_UI_METHODS } from "../panes/agent/constants.js";
import { lasted } from "../panes/agent/times.js";
import { TodoPanel, type TodoList } from "../panes/agent/todos.js";
import { ago, shownStatus, waited } from "../dashboard-model.js";
import { bridge } from "../bridge.js";
import { fileItem, madeOf, onMade, pullItem, pullState, refreshMade, screenItem, type MadeItem } from "../made.js";
import { extension, OPENED_OUTSIDE, openFileViewer, VIEWED } from "../panes/agent/viewer.js";
import { on, patch } from "../patch.js";
import { isSeen } from "../seen.js";
import { guarded, isEarly, onTaskSectionsChanged, pluginTaskSections, reportPluginError, type PluginView, type PluginViewContext } from "../plugin-host.js";
import type { PluginTaskSection, PluginTaskView } from "@handler/shared/plugin-api";
import { el, errorText, keyName, shortenHome } from "../kit/call.js";
import { icon, statusIcon } from "../kit/icons.js";
import { ansiToFragment } from "../kit/ansi.js";
import { workPane } from "./follow.js";

interface TaskPart {
  value: PluginTaskSection;
  early: boolean;
  view: PluginTaskView;
}

export interface TasksView extends PluginView {
  sync(): void;
}

const TICK_MS = 1000;
const FIRST_FILES = 3;
const EMPTY: AgentUiWork = { plan: [], tasks: [], todos: 0 };
const KIND_LABEL: Record<AgentUiBackgroundKind, string> = { shell: tr("side.command"), agent: tr("side.subagent"), workflow: tr("side.workflow"), monitor: tr("side.monitor"), other: tr("side.task") };
const STATUS_LABEL: Record<AgentUiTask["status"], string> = { working: tr("side.running"), blocked: tr("side.needs_approval"), done: tr("side.succeeded"), error: tr("side.failed"), stopped: tr("side.stopped") };

const STOPS = ".tk-row, .tk-fold, .tk-session, .tk-evidence, .tk-stop, .ag-todos-more, .ag-todos-input";

const isLive = (task: AgentUiTask) => task.status === "working" || task.status === "blocked";

function taskTime(task: AgentUiTask): string {
  return task.started_at ? lasted(Math.max(0, Math.floor(((task.ended_at ? Date.parse(task.ended_at) : Date.now()) - Date.parse(task.started_at)) / 1000))) : "";
}

function clock(at: string): string {
  return formatTime(new Date(at));
}

function taskIcon(task: AgentUiTask): SVGSVGElement {
  if (task.status === "error") return icon("error", "hx-st-blocked");
  if (task.status === "stopped") return icon("none", "hx-st-none");
  return statusIcon(task.status);
}

function plainOutput(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/[^\n]*\r(?=[^\n])/g, "");
}

function button(className: string, run: () => void, ...children: (Node | string)[]): HTMLButtonElement {
  const node = el("button", className);
  node.type = "button";
  node.append(...children);
  on(node, "click", run);
  return node;
}

function section(key: string, title: string, note: string, ...children: Node[]): HTMLElement {
  const node = el("section", "tk-section");
  node.dataset.key = key;
  const head = el("h3", "tk-title", title);
  if (note) head.append(el("span", "tk-note", note));
  node.append(head, ...children);
  return node;
}

export function createTasks(ctx: PluginViewContext, tabId: string, openFile: (path: string) => void, tabName: () => string | null): TasksView {
  const { host } = ctx;
  const root = el("div", "hx-root side-tasks");
  root.tabIndex = -1;
  const head = el("div", "tk-head");
  const body = el("div", "tk-body");
  root.append(head, body);

  const works = new Map<string, AgentUiWork>();
  const opened = new Set<string>();
  const outputs = new Map<string, { text: string; note: string }>();
  const reading = new Set<string>();
  const painted = new WeakMap<Element, string>();
  let all = false;
  let showDone = false;
  let showEnded = false;
  let showFiles = false;
  let fileViewer: HTMLElement | null = null;
  let visible = false;
  let paneId: string | null = null;
  let timer = 0;

  const call = (method: string, params: Record<string, unknown> = {}): Promise<unknown> => host.bridge.request(method, { pane_id: paneId, ...params });
  const showError = (error: unknown) => host.notify(tr("side.task"), errorText(error));
  const todos = new TodoPanel({ call, showError }, true);
  const mine = el("section", "tk-section tk-mine");
  mine.dataset.key = "mine";
  mine.dataset.own = "mine";
  mine.append(todos.element);

  let parts: TaskPart[] = [];

  const arrangeParts = () => {
    const entries = pluginTaskSections();
    for (const part of parts) if (!entries.some(({ value }) => value === part.value)) part.view.dispose?.();
    parts = entries.flatMap(({ pluginId, value }) => {
      const known = parts.find((part) => part.value === value);
      if (known) return [known];
      try {
        const view = guarded(pluginId, value.create({ host, tabId, root, changed: () => render() }));
        view.follow(paneId);
        return [{ value, early: isEarly(value.order), view }];
      } catch (error) {
        reportPluginError(pluginId, `task section ${value.id}`, error);
        return [];
      }
    });
    render();
  };

  const partNodes = (early: boolean): Node[] => parts.flatMap((part) => (part.early === early ? (part.view.nodes() ?? []) : []));

  const noClaude = () => {
    const name = tabName();
    return name === null ? tr("side.this_tab_has_no_claude_panes") : tr("side.the_tab_has_no_claude_panes", { name });
  };

  const claudePane = (): PaneInfo | null => {
    const pane = workPane(host.snapshot(), tabId);
    return pane?.kind === "agent" ? pane : null;
  };

  const load = async () => {
    try {
      const { panes } = (await host.bridge.request(AGENT_UI_METHODS.work)) as unknown as AgentUiWorkResult;
      works.clear();
      for (const { pane_id, work } of panes) works.set(pane_id, work);
      render();
    } catch (error) {
      showError(error);
    }
  };

  const outputKey = (task: AgentUiTask) => `${paneId} ${task.id}`;

  const readOutput = async (task: AgentUiTask) => {
    const key = outputKey(task);
    if (reading.has(key)) return;
    reading.add(key);
    try {
      const { output, truncated } = (await call(AGENT_UI_METHODS.taskOutput, { task_id: task.id })) as AgentUiTaskOutputResult;
      outputs.set(key, { text: plainOutput(output), note: truncated ? tr("side.end_of_output") : "" });
    } catch (error) {
      if (!outputs.get(key)?.text) outputs.set(key, { text: "", note: errorText(error) });
    } finally {
      reading.delete(key);
    }
    paintOutputs();
  };

  const readOpened = (liveOnly: boolean) => {
    if (all || !paneId) return;
    for (const task of works.get(paneId)?.tasks ?? []) if (task.has_output && opened.has(outputKey(task)) && (!liveOnly || isLive(task))) void readOutput(task);
  };

  const paintOutputs = () => {
    for (const box of body.querySelectorAll<HTMLElement>(".tk-output")) {
      const { text, note } = outputs.get(box.dataset.own!) ?? { text: "", note: tr("side.loading") };
      const shown = text || (note && note !== tr("side.end_of_output") ? note : tr("side.no_output_yet"));
      if (painted.get(box) === shown) continue;
      const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
      painted.set(box, shown);
      box.classList.toggle("empty", !text);
      box.replaceChildren(ansiToFragment(shown));
      if (atEnd) box.scrollTop = box.scrollHeight;
    }
  };

  const stop = async (task: AgentUiTask) => {
    const target = paneId;
    if (!(await host.bridge.confirm(tr("side.stop_this_task"), [`${KIND_LABEL[task.kind]} · ${task.name}`, task.command !== task.name ? task.command : null].filter(Boolean).join("\n\n"), tr("side.stop")))) return;
    await call(AGENT_UI_METHODS.control, { pane_id: target, op: "stopTask", args: [task.id] }).catch(showError);
  };

  const block = (key: string, label: string, text: string, className = ""): HTMLElement => {
    const node = el("div", "tk-block");
    node.dataset.key = key;
    node.append(el("div", "tk-label", label), el("pre", `tk-text ${className}`.trim(), text));
    return node;
  };

  const detail = (task: AgentUiTask): HTMLElement => {
    const key = outputKey(task);
    const box = el("div", "tk-detail");
    box.append(el("div", "tk-meta", [KIND_LABEL[task.kind], task.helper, STATUS_LABEL[task.status], task.exit_code !== null ? tr("side.exit_code", { exitCode: task.exit_code }) : null, task.started_at ? tr("side.started", { clock: clock(task.started_at) }) : null].filter(Boolean).join(" · ")));
    if (task.command) box.append(block("command", tr("side.command"), task.command, "tk-code"));
    if (task.prompt) box.append(block("prompt", tr("side.assigned_work"), task.prompt));
    if (task.tool || task.tool_uses !== null) {
      const now = [task.tool, task.target].filter(Boolean).join(" ");
      box.append(block("tool", `${isLive(task) ? tr("side.current_tool") : tr("side.last_tool")}${task.tool_uses !== null ? ` · ${tr("side.tool_total", { count: task.tool_uses })}` : ""}`, now || tr("side.none"), "tk-code"));
    }
    if (task.note) box.append(block("note", isLive(task) ? tr("side.doing_now") : tr("side.reason"), task.note));
    if (task.text) box.append(block("text", tr("side.last_text"), task.text));
    if (task.has_output) {
      const node = el("div", "tk-block");
      node.dataset.key = "output";
      const pre = el("pre", "tk-text tk-code tk-output");
      pre.dataset.own = key;
      node.append(el("div", "tk-label", outputs.get(key)?.note === tr("side.end_of_output") ? tr("side.output_end") : tr("side.output")), pre);
      box.append(node);
    }
    if (task.can_stop) box.append(button("hx-button tk-stop", () => void stop(task), tr("side.stop")));
    return box;
  };

  const taskRow = (task: AgentUiTask): HTMLElement => {
    const key = outputKey(task);
    const open = opened.has(key);
    const node = el("div", `tk-task tk-${task.status}${open ? " open" : ""}`);
    node.dataset.key = key;
    const name = el("span", "tk-name", task.name || task.command || KIND_LABEL[task.kind]);
    name.title = task.command ?? task.name;
    const state = task.status === "working" ? "" : task.exit_code ? tr("side.failed_code", { exitCode: task.exit_code }) : STATUS_LABEL[task.status];
    const row = button(
      "tk-row",
      () => {
        if (open) opened.delete(key);
        else opened.add(key);
        render();
        if (!open && task.has_output) void readOutput(task);
      },
      icon("chevronRight", "tk-chevron"),
      taskIcon(task),
      name,
      el("span", "tk-state", [state, taskTime(task)].filter(Boolean).join(" · ")),
    );
    row.setAttribute("aria-expanded", String(open));
    node.append(row);
    if (open) node.append(detail(task));
    return node;
  };

  const fold = (key: string, label: string, open: boolean, toggle: () => void): HTMLElement => {
    const node = button(`tk-fold${open ? " open" : ""}`, toggle, icon("chevronRight", "tk-chevron"), label);
    node.dataset.key = key;
    node.setAttribute("aria-expanded", String(open));
    return node;
  };

  const planRow = (item: AgentUiPlanItem): HTMLElement => {
    const node = el("div", `tk-plan tk-plan-${item.status}`);
    node.dataset.key = `plan ${item.id}`;
    node.append(item.status === "in_progress" ? statusIcon("working") : item.status === "completed" ? icon("done", "hx-st-done") : icon("ring", "hx-st-none"), el("span", "tk-plan-text", item.status === "in_progress" ? item.active : item.text));
    return node;
  };

  const planSection = (plan: AgentUiPlanItem[]): HTMLElement => {
    const done = plan.filter((item) => item.status === "completed");
    const rows: Node[] = [...plan.filter((item) => item.status === "in_progress"), ...plan.filter((item) => item.status === "pending")].map(planRow);
    if (done.length > 0) {
      rows.push(
        fold("done", tr("side.finished_task", { count: done.length }), showDone, () => {
          showDone = !showDone;
          render();
        }),
        ...(showDone ? done.map(planRow) : []),
      );
    }
    return section("plan", tr("side.claude_to_dos"), `${done.length}/${plan.length}`, ...rows);
  };

  const taskSection = (tasks: AgentUiTask[]): HTMLElement => {
    const live = tasks.filter(isLive);
    const ended = tasks.filter((task) => !isLive(task)).sort((a, b) => (b.ended_at ?? "").localeCompare(a.ended_at ?? ""));
    const rows: Node[] = live.map(taskRow);
    if (ended.length > 0) {
      rows.push(
        fold("ended", tr("side.recently_finished_task", { count: ended.length }), showEnded, () => {
          showEnded = !showEnded;
          render();
        }),
        ...(showEnded ? ended.map(taskRow) : []),
      );
    }
    return section("tasks", tr("side.background_tasks"), live.length > 0 ? tr("side.running_2", { count: live.length }) : "", ...rows);
  };

  const lines = (key: string, label: string, items: string[]): HTMLElement[] => {
    if (items.length === 0) return [];
    const node = el("div", "tk-block");
    node.dataset.key = key;
    const list = el("ul", "tk-list");
    list.append(...items.map((item) => el("li", "", item)));
    node.append(el("div", "tk-label", label), list);
    return [node];
  };

  const closeFileViewer = () => {
    fileViewer?.remove();
    fileViewer = null;
    root.focus();
  };

  const openMade = ({ kind, target }: MadeItem) => {
    if (kind !== "file") return host.bridge.openExternal(target);
    if (VIEWED.has(extension(target))) {
      fileViewer?.remove();
      fileViewer = openFileViewer(bridge, root, target, closeFileViewer);
      return;
    }
    if (!OPENED_OUTSIDE.has(extension(target))) return openFile(target);
    host.bridge
      .openPath(target, null, null)
      .then((error) => (error ? Promise.reject(new Error(error)) : undefined))
      .catch(showError);
  };

  const madeRow = (item: MadeItem, about: string, state: string): HTMLElement => {
    const text = el("span", "tk-session-body");
    text.append(el("span", "tk-session-tab", item.label), el("span", "tk-session-line", about));
    const node = button("tk-session", () => openMade(item), icon(item.kind === "screen" ? "globe" : item.kind === "pull" ? "pull" : "file"), text, el("span", "tk-state", state));
    node.title = tr("side.click_to_open", { target: item.target });
    node.dataset.key = `made ${item.target}`;
    return node;
  };

  const madeSection = (): HTMLElement[] => {
    const made = madeOf(paneId);
    if (!made) return [];
    const rows: Node[] = [
      ...made.screens.map((screen) => madeRow(screenItem(screen), screenItem(screen).about, tr("side.screen_running"))),
      ...made.pulls.map((pull) => madeRow(pullItem(pull), [pull.title, pull.by?.tab].filter(Boolean).join(" · "), pullState(pull))),
      ...made.files.slice(0, showFiles ? undefined : FIRST_FILES).map((file) => madeRow(fileItem(file), shortenHome(folderOf(file.path)), ago(file.at, Date.now()))),
    ];
    if (made.files.length > FIRST_FILES) {
      rows.push(
        fold("files", showFiles ? tr("side.show_fewer_files") : tr("side.more_file", { count: made.files.length - FIRST_FILES }), showFiles, () => {
          showFiles = !showFiles;
          render();
        }),
      );
    }
    return [section("made", tr("side.made_here"), "", ...rows)];
  };

  const tabNodes = (): Node[] => {
    if (!paneId) return [el("p", "tk-empty", noClaude())];
    const { plan, tasks } = works.get(paneId) ?? EMPTY;
    return [...madeSection(), ...partNodes(true), ...(plan.length > 0 ? [planSection(plan)] : []), ...(tasks.length > 0 ? [taskSection(tasks)] : [el("p", "tk-empty", tr("side.no_background_tasks"))]), ...partNodes(false), mine];
  };

  const sessionRow = (pane: PaneInfo, label: string, work: AgentUiWork): HTMLElement | null => {
    const running = work.tasks.filter((task) => task.status === "working" || task.status === "blocked");
    if (work.plan.length === 0 && running.length === 0 && work.todos === 0) return null;
    const now = work.plan.find((item) => item.status === "in_progress");
    const next = work.plan.find((item) => item.status === "pending");
    const behind = backgroundText(running.map(({ name, kind }) => ({ name, kind })));
    const line = now?.active ?? (next ? tr("side.next", { text: next.text }) : work.plan.length > 0 ? tr("side.all_to_dos_are_done") : (behind ?? tr("side.of_my_to_dos", { todos: work.todos })));
    const done = work.plan.filter((item) => item.status === "completed").length;
    const text = el("span", "tk-session-body");
    text.append(el("span", "tk-session-tab", label), el("span", "tk-session-line", line));
    if (behind && behind !== line) text.append(el("span", "tk-session-line", behind));
    const node = button("tk-session", () => void host.focusPane(pane.pane_id), statusIcon(shownStatus(pane)), text, el("span", "tk-state", work.plan.length > 0 ? `${done}/${work.plan.length}` : ""));
    node.dataset.key = pane.pane_id;
    return node;
  };

  const allNodes = (): Node[] => {
    const snapshot = host.snapshot();
    const out: Node[] = [];
    for (const workspace of snapshot?.workspaces ?? []) {
      const rows = snapshot!.tabs
        .filter((tab) => tab.workspace_id === workspace.workspace_id)
        .flatMap((tab) => snapshot!.panes.filter((pane) => pane.tab_id === tab.tab_id && works.has(pane.pane_id)).map((pane) => sessionRow(pane, tab.label === String(tab.number) ? "Claude" : tab.label, works.get(pane.pane_id)!)))
        .filter((row) => row !== null);
      if (rows.length > 0) out.push(section(workspace.workspace_id, workspace.label, "", ...rows));
    }
    return out.length > 0 ? out : [el("p", "tk-empty", tr("side.no_sessions_have_to_dos_or"))];
  };

  const show = (value: boolean) => {
    all = value;
    render();
    readOpened(false);
  };

  const step = (delta: 1 | -1) => {
    const stops = [...body.querySelectorAll<HTMLElement>(STOPS)];
    const at = stops.findIndex((stop) => stop === document.activeElement || (stop.matches(".tk-row") && stop.parentElement!.contains(document.activeElement)));
    const next = at < 0 ? (delta > 0 ? 0 : stops.length - 1) : at + delta;
    stops[next]?.focus();
  };

  const handleKey = (event: KeyboardEvent): boolean => {
    if (fileViewer || parts.some(({ view }) => view.covering?.())) return false;
    const key = keyName(event);
    if (key === "down" || key === "j") step(1);
    else if (key === "up" || key === "k") step(-1);
    else if (key === "a") show(!all);
    else if (key === "q") ctx.close();
    else return false;
    return true;
  };

  root.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing) return;
    if (fileViewer) {
      event.preventDefault();
      event.stopPropagation();
      closeFileViewer();
    } else if (parts.some(({ view }) => view.back?.())) {
      event.preventDefault();
      event.stopPropagation();
    } else if (!root.contains(document.activeElement)) root.focus();
  });

  function render(): void {
    if (!visible) return;
    const scope = (label: string, value: boolean) => {
      const node = button(`tk-scope${all === value ? " on" : ""}`, () => show(value), label);
      node.setAttribute("aria-pressed", String(all === value));
      node.dataset.key = label;
      return node;
    };
    patch(head, [scope(tabName() ?? tr("side.this_tab"), false), scope(tr("side.all_sessions"), true)]);
    patch(body, all ? allNodes() : tabNodes());
    paintOutputs();
  }

  function sync(): void {
    const next = claudePane()?.pane_id ?? null;
    if (next !== paneId) {
      paneId = next;
      if (paneId) void todos.load();
      for (const { view } of parts) view.follow(paneId);
    }
    render();
  }

  const offEvent = host.bridge.onEvent(({ event, data }) => {
    if (event === AGENT_UI_EVENTS.work) {
      const { pane_id, work } = data as unknown as AgentWorkEvent;
      works.set(pane_id, work);
      if (all || pane_id === paneId) render();
    } else if (event === AGENT_UI_EVENTS.todos) {
      const { pane_id, list } = data as unknown as { pane_id: string; list: TodoList };
      if (pane_id === paneId) todos.setList(list);
    }
  });
  const offReconnect = host.bridge.onReconnect(() => {
    void load();
    if (paneId) void todos.load();
  });
  const offMade = onMade(render);
  const offParts = onTaskSectionsChanged(arrangeParts);
  arrangeParts();
  void load();

  return {
    element: root,
    sync,
    focus: () => root.focus(),
    handleKey,
    copySelection() {
      const selection = getSelection();
      return selection && root.contains(selection.anchorNode) ? selection.toString() || null : null;
    },
    shown(next) {
      visible = next;
      window.clearInterval(timer);
      if (!next) return;
      refreshMade();
      sync();
      readOpened(false);
      timer = window.setInterval(() => {
        if (!isSeen()) return;
        refreshMade();
        if (!all) {
          for (const { view } of parts) view.refresh?.();
        }
        render();
        readOpened(true);
      }, TICK_MS);
    },
    dispose() {
      window.clearInterval(timer);
      offParts();
      for (const { view } of parts) view.dispose?.();
      offEvent();
      offMade();
      offReconnect();
      root.remove();
    },
  };
}
