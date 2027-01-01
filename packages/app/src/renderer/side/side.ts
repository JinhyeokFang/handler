import { nameOf } from "@handler/shared/talk/home";
import { pickFolderAt } from "../far-panes.js";
import { tr } from "@handler/shared/i18n";
import type { SessionSnapshot, TabSideInfo } from "@handler/shared";
import type { HostApi, InvocationContext, PluginView, PluginViewContext } from "@handler/shared/plugin-api";
import { iconElement } from "../icons.js";
import { contextMenu } from "../layers.js";
import { onPluginSidesChanged, pluginSides } from "../plugin-host.js";
import { iconMarkup } from "../plugin-screens.js";
import { el, errorText, shortenHome } from "../kit/call.js";
import "../kit/ext.css";
import { icon } from "../kit/icons.js";
import { createConsole, type ConsoleView } from "./console.js";
import type { FilesView } from "./files.js";
import { rememberAgents, sidePaneOf, workFolder, workPane } from "./follow.js";
import { backTarget, moveToTab, openSideTab, takeTab } from "./tab.js";
import type { TasksView } from "./tasks.js";
import type { FileViewer } from "./viewer.js";
import { isByFolder, isPlugin, keyOf, makeView, restoreTops, sidesIn, VIEWS, type LiveView, type PluginSideName, type SideHome, type SideView, type ViewName } from "./views.js";
import "./side.css";

const KEEP_FOLDERS = 3;

interface Screen {
  readonly tabId: string;
  readonly element: HTMLElement;
  attach(paneId: string): void;
  detach(paneId: string): void;
  sync(): void;
  showFile(path: string, line: number | null): void;
  layout(): void;
  focus(): void;
  handleKey(event: KeyboardEvent): boolean;
  copySelection(): string | null;
  find(): void;
  holdsFocus(): boolean;
  step(delta: -1 | 1): void;
  sidesChanged(): void;
  save(): Record<string, unknown> | null;
  restore(saved: Record<string, unknown>): void;
  take(live: LiveView | null, state: { key: string; saved: unknown } | null): void;
  release(live: LiveView): void;
  dispose(): void;
}

const screens = new Map<string, Screen>();
let watching = false;

function isMounted(element: HTMLElement): boolean {
  return !!element.closest("#panes") && !!document.getElementById("dash-view")?.classList.contains("hidden");
}

function createScreen(host: HostApi, tabId: string): Screen {
  const root = el("div", "side-root");
  const bar = el("div", "side-bar");
  bar.setAttribute("role", "tablist");
  const stage = el("div", "side-stage");
  root.append(bar, stage);

  let paneId: string | null = null;
  let wanted: { view: ViewName; settled: SessionSnapshot | null } | null = null;
  let current: LiveView | null = null;
  let shown = false;
  let parent: ParentNode | null = null;
  let before: ViewName = "files";
  let working = false;
  let consoleView: ConsoleView | null = null;
  let wantedFile: { path: string; line: number | null } | null = null;
  const views = new Map<string, LiveView>();
  const kept = new Map<string, unknown>();
  const byFolder: string[] = [];
  const scrolled = new Map<Element, [number, number]>();

  const pluginSide = (view: string) => sidesIn(tabId).find((entry) => entry.key === view) ?? null;
  const info = (): TabSideInfo | null => host.snapshot()?.tabs.find((tab) => tab.tab_id === tabId)?.side ?? null;
  const folder = () => info()?.folder ?? workFolder(host.snapshot(), tabId) ?? sidePaneOf(host.snapshot(), tabId)?.cwd ?? host.bridge.home;
  const review = () => (sidePaneOf(host.snapshot(), tabId)?.plugin?.params as { review?: Record<string, unknown> } | null | undefined)?.review ?? null;

  const viewNow = (): ViewName => {
    const saved = (info()?.view ?? "files") as ViewName;
    if (wanted?.view === saved || (wanted?.settled && wanted.settled !== host.snapshot())) wanted = null;
    const view = wanted?.view ?? saved;
    if (isPlugin(before) && !pluginSide(before)) before = "files";
    if ((view === "review" && !review()) || (isPlugin(view) && !pluginSide(view))) return before;
    if (view !== "review") before = view;
    return view;
  };

  const set = async (params: Record<string, unknown>) => {
    const mine = wanted;
    try {
      await host.bridge.request("side.set", { tab_id: tabId, ...params });
      if (mine) mine.settled = host.snapshot();
    } catch (error) {
      if (wanted === mine) wanted = null;
      sync();
      host.notify(tr("side.side_panel"), errorText(error));
    }
  };

  const select = (view: ViewName) => {
    wanted = { view, settled: null };
    sync();
    focusView();
    void set({ view });
  };

  const closeSide = () => void host.bridge.request("side.close", { tab_id: tabId }).catch((error: unknown) => host.notify(tr("side.side_panel"), errorText(error)));

  const endReview = () => {
    wanted = { view: before, settled: null };
    sync();
    for (const key of [...views.keys()]) if (key.startsWith("review ")) discard(key);
    void set({ view: before, review: null });
    focusView();
  };

  const home: SideHome = {
    tabId,
    get paneId() {
      return paneId;
    },
    folder,
    name: () => null,
    close: closeSide,
    endReview: () => endReview(),
    openFile(path, line) {
      wantedFile = { path, line };
      select("folder");
    },
    changed: () => undefined,
  };

  const forget = (live: LiveView) => {
    views.delete(live.key);
    if (byFolder.includes(live.key)) byFolder.splice(byFolder.indexOf(live.key), 1);
    if (current === live) current = null;
    for (const element of scrolled.keys()) if (live.frame.contains(element)) scrolled.delete(element);
  };

  const discard = (key: string) => {
    const old = views.get(key);
    if (!old) return;
    old.view.dispose();
    old.frame.remove();
    forget(old);
  };

  const putAway = (key: string) => {
    const state = views.get(key)?.view.save?.() ?? null;
    discard(key);
    if (state !== null) kept.set(key, state);
  };

  const keepFolder = (key: string) => {
    const kind = key.slice(0, key.indexOf(" "));
    const at = byFolder.indexOf(key);
    if (at >= 0) byFolder.splice(at, 1);
    byFolder.push(key);
    const same = byFolder.filter((other) => other.startsWith(`${kind} `));
    for (const old of same.slice(0, Math.max(0, same.length - KEEP_FOLDERS))) {
      byFolder.splice(byFolder.indexOf(old), 1);
      putAway(old);
    }
  };

  const makeConsole = (): LiveView => {
    const frame = el("div", "side-view off");
    consoleView = createConsole(host, tabId);
    frame.append(consoleView.element);
    return { key: "console", name: "console", frame, view: consoleView, made: null, render: () => undefined, home, tops: [] };
  };

  const liveFor = (view: ViewName, at: string, key: string): LiveView => {
    if (view === "console") return makeConsole();
    if (view === "review") for (const old of [...views.keys()]) if (old.startsWith("review ")) discard(old);
    return makeView(host, view, home, at, review(), kept.get(key) ?? null);
  };

  const moveOut = async () => {
    const view = viewNow();
    const at = folder();
    const live = view === "console" ? null : views.get(keyOf(view, at, review())) ?? null;
    if (live) forget(live);
    else discard("console");
    try {
      await moveToTab(host, tabId, view, at, live, view === "review" ? review() : null);
    } catch (error) {
      if (live) adopt(live);
      sync();
      host.notify(tr("side.couldnt_move_to_a_tab"), errorText(error));
    }
  };

  const adopt = (live: LiveView) => {
    discard(live.key);
    live.home = home;
    live.frame.classList.add("off");
    stage.append(live.frame);
    views.set(live.key, live);
    kept.delete(live.key);
  };

  const paintBar = (view: ViewName, at: string) => {
    const reviewing = !!review();
    const here = new Set<string>(sidesIn(tabId).map(({ key }) => key));
    for (const button of bar.querySelectorAll<HTMLElement>(".side-tab")) {
      const name = button.dataset.view;
      button.classList.toggle("on", name === view);
      button.setAttribute("aria-selected", String(name === view));
      if (name === "review") button.classList.toggle("off", !reviewing);
      else if (button.classList.contains("plugin")) button.classList.toggle("off", !here.has(name!));
    }
    const fixed = !!info()?.folder;
    const name = nameOf(at);
    if (folderName.textContent !== name) folderName.textContent = name;
    folderButton.classList.toggle("fixed", fixed);
    folderButton.classList.toggle("off", view === "files" || view === "tasks" || view === "review");
    folderButton.title = `${shortenHome(at)}${fixed ? ` · ${tr("side.pinned_folder")}` : ""}`;
  };

  function sync(): void {
    if (!info() && !sidePaneOf(host.snapshot(), tabId)) return;
    const view = viewNow();
    const at = folder();
    paintBar(view, at);
    const visible = isMounted(root);
    if (visible && root.parentNode !== null && root.closest(".pane") !== parent) {
      parent = root.closest(".pane");
      for (const [element, [top, left]] of scrolled) {
        if (element.scrollTop === 0 && top > 0) element.scrollTop = top;
        if (element.scrollLeft === 0 && left > 0) element.scrollLeft = left;
      }
    }
    if (!visible) {
      if (shown) current?.view.shown?.(false);
      shown = false;
      return;
    }
    const key = keyOf(view, at, review());
    let next = views.get(key);
    if (!next) {
      next = liveFor(view, at, key);
      stage.append(next.frame);
      views.set(key, next);
      kept.delete(key);
    }
    if (isByFolder(view)) keepFolder(key);
    const switched = current?.key !== key;
    if (switched) {
      if (current) {
        const hadFocus = current.frame.contains(document.activeElement) || current.view.holdsFocus?.();
        current.frame.classList.add("off");
        if (shown) current.view.shown?.(false);
        if (hadFocus) root.focus();
      }
      current = next;
      next.frame.classList.remove("off");
    }
    const was = working;
    working = workPane(host.snapshot(), tabId)?.agent_status === "working";
    const finished = was && !working && shown && !switched && isByFolder(view);
    if (view === "folder" && wantedFile) {
      (next.view as FileViewer).openFile(wantedFile.path, wantedFile.line);
      wantedFile = null;
    }
    if (view === "console") consoleView?.sync(info() ?? { view, folder: null, console_pane_id: null, console_cwd: null, console_busy: false }, at);
    if (switched || !shown) {
      shown = true;
      next.view.shown?.(true);
      if (next.tops.length) restoreTops(next);
      next.view.layout?.();
      if (switched && root.closest(".pane.focused") && root.contains(document.activeElement)) next.view.focus();
    } else if (view === "tasks") (next.view as TasksView).sync();
    next.render();
    if (finished) next.view.shown?.(true);
  }

  const focusView = () => {
    if (current) current.view.focus();
    else root.focus();
  };

  const tabButton = (view: ViewName, label: string, image: Element): HTMLElement => {
    const button = el("button", `side-tab${view === "review" ? " off" : ""}`);
    button.type = "button";
    button.dataset.view = view;
    button.setAttribute("role", "tab");
    button.title = label;
    button.append(image, el("span", "side-tab-label", label));
    button.addEventListener("click", () => select(view));
    return button;
  };
  const grow = el("span", "side-grow");
  const drawPluginTabs = () => {
    bar.querySelectorAll(".side-tab.plugin").forEach((button) => button.remove());
    for (const { key, side } of pluginSides()) {
      const button = tabButton(key as PluginSideName, side.title, iconElement(iconMarkup(side.icon), "side-tab-icon"));
      button.classList.add("plugin");
      grow.before(button);
    }
  };
  bar.append(...VIEWS.map(({ view, label, icon: name }) => tabButton(view, label, icon(name))));
  const folderButton = el("button", "side-folder");
  folderButton.type = "button";
  const folderName = el("span", "side-folder-name");
  folderButton.append(icon("folder"), folderName, icon("chevronDown"));
  folderButton.addEventListener("click", () => {
    const box = folderButton.getBoundingClientRect();
    contextMenu(box.left, box.bottom + 4, [
      { label: tr("side.follow_the_claude_panes_folder"), checked: !info()?.folder, action: () => void set({ folder: null }) },
      { label: "", separator: true },
      {
        label: tr("side.choose_folder"),
        action: () =>
          void pickFolderAt(folder()).then((picked) => {
            if (picked) void set({ folder: picked });
          }),
      },
    ]);
  });
  const closeButton = el("button", "side-close");
  closeButton.type = "button";
  closeButton.title = tr("side.close_side_panel");
  closeButton.setAttribute("aria-label", tr("side.close_side_panel"));
  closeButton.append(icon("close"));
  closeButton.addEventListener("click", closeSide);
  const moveButton = el("button", "side-close");
  moveButton.type = "button";
  moveButton.title = tr("side.move_to_a_tab");
  moveButton.setAttribute("aria-label", tr("side.move_to_a_tab"));
  moveButton.dataset.move = "";
  moveButton.append(icon("toTab"));
  moveButton.addEventListener("click", () => void moveOut());
  bar.append(grow, folderButton, moveButton, closeButton);
  drawPluginTabs();

  root.tabIndex = -1;
  root.addEventListener(
    "scroll",
    (event) => {
      const element = event.target as Element;
      if (shown && !element.closest(".xterm")) scrolled.set(element, [element.scrollTop, element.scrollLeft]);
    },
    true,
  );

  return {
    tabId,
    element: root,
    attach(id) {
      paneId = id;
    },
    detach(id) {
      if (paneId !== id) return;
      paneId = null;
      if (shown) current?.view.shown?.(false);
      shown = false;
      parent = null;
      root.remove();
    },
    sync,
    showFile(path, line) {
      wantedFile = { path, line };
      sync();
    },
    layout() {
      sync();
      if (shown) current?.view.layout?.();
    },
    focus() {
      sync();
      focusView();
    },
    handleKey(event) {
      return current?.view.handleKey?.(event) ?? false;
    },
    copySelection() {
      return current?.view.copySelection?.() ?? null;
    },
    find() {
      current?.view.find?.();
    },
    holdsFocus() {
      return current?.view.holdsFocus?.() ?? false;
    },
    step(delta) {
      if (current?.name === "files") (current.view as FilesView).step(delta);
    },
    sidesChanged() {
      const focused = root.contains(document.activeElement);
      drawPluginTabs();
      for (const { name, made } of [...views.values()]) if (isPlugin(name) && pluginSide(name)?.side !== made) putAway(name);
      sync();
      if (focused && !root.contains(document.activeElement)) focusView();
    },
    save() {
      const state: Record<string, unknown> = Object.fromEntries(kept);
      for (const [key, { view }] of views) {
        const now = view.save?.() ?? null;
        if (now !== null) state[key] = now;
      }
      return Object.keys(state).length > 0 ? state : null;
    },
    restore(saved) {
      for (const [key, state] of Object.entries(saved)) {
        if (JSON.stringify(views.get(key)?.view.save?.() ?? null) === JSON.stringify(state)) continue;
        discard(key);
        kept.set(key, state);
      }
    },
    take(live, state) {
      if (live) adopt(live);
      else if (state) kept.set(state.key, state.saved);
    },
    release: forget,
    dispose() {
      for (const key of [...views.keys()]) discard(key);
      root.remove();
    },
  };
}

export async function moveToSide(host: HostApi, paneId: string): Promise<void> {
  const snapshot = host.snapshot();
  const target = backTarget(snapshot, paneId);
  if (!target) return;
  const taken = takeTab(snapshot, paneId);
  if (!taken) return void (await host.bridge.request("side.back", { pane_id: paneId, tab_id: target }));
  const { live, kept, params, giveBack } = taken;
  const { view, review } = params;
  const follows = snapshot?.tabs.find((tab) => tab.tab_id === target)?.side?.folder ?? workFolder(snapshot, target);
  const screen = screenOf(host, target);
  const same = live && (isByFolder(view) || view === "review" || live.home.tabId === target);
  screen.take(same ? live : null, { key: keyOf(view, kept.folder, review ?? null), saved: kept.state });
  try {
    await host.bridge.request("side.back", { pane_id: paneId, tab_id: target, ...(isByFolder(view) && follows !== kept.folder ? { folder: kept.folder } : {}), ...(review ? { review } : {}) });
  } catch (error) {
    if (live && same) screen.release(live);
    giveBack();
    throw error;
  }
  if (live && !same) live.view.dispose();
}

function watch(host: HostApi): void {
  if (watching) return;
  watching = true;
  onPluginSidesChanged(() => screens.forEach((screen) => screen.sidesChanged()));
  host.onSnapshot((snapshot) => {
    rememberAgents(snapshot);
    for (const screen of [...screens.values()]) {
      if (snapshot.tabs.some((tab) => tab.tab_id === screen.tabId)) screen.sync();
      else {
        screen.dispose();
        screens.delete(screen.tabId);
      }
    }
  });
}

function screenOf(host: HostApi, tabId: string): Screen {
  watch(host);
  const found = screens.get(tabId) ?? createScreen(host, tabId);
  screens.set(tabId, found);
  return found;
}

export function createSide(ctx: PluginViewContext): PluginView {
  const element = el("div", "side-pane");
  const paneId = ctx.paneId ?? "";
  let screen: Screen | null = null;
  let saved = ctx.saved as Record<string, unknown> | null;
  const join = (tabId: string) => {
    if (screen?.tabId === tabId) return;
    screen?.detach(paneId);
    screen = screenOf(ctx.host, tabId);
    if (saved) screen.restore(saved);
    saved = null;
    screen.attach(paneId);
    element.replaceChildren(screen.element);
  };
  const tabId = ctx.host.snapshot()?.panes.find((pane) => pane.pane_id === ctx.paneId)?.tab_id;
  if (tabId) join(tabId);
  return {
    element,
    update(pane) {
      join(pane.tab_id);
    },
    layout: () => screen?.layout(),
    focus: () => screen?.focus(),
    handleKey: (event) => screen?.handleKey(event) ?? false,
    copySelection: () => screen?.copySelection() ?? null,
    find: () => screen?.find(),
    holdsFocus: () => screen?.holdsFocus() ?? false,
    save: () => screen?.save() ?? saved,
    dispose() {
      screen?.detach(paneId);
      element.remove();
    },
  };
}

export async function openSide(host: HostApi, tabId: string | null, params: Record<string, unknown>): Promise<void> {
  const snapshot: SessionSnapshot | null = host.snapshot();
  if (snapshot) rememberAgents(snapshot);
  const opened = snapshot?.tabs.find((tab) => tab.tab_id === tabId)?.side;
  const first = tabId && !opened ? sidesIn(tabId).find(({ side }) => side.first)?.key : undefined;
  await host.bridge.request("side.open", { ...(tabId ? { tab_id: tabId } : {}), ...(first ? { view: first } : {}), ...params });
}

export async function toggleView(context: InvocationContext, host: HostApi, view: SideView): Promise<void> {
  const snapshot = host.snapshot();
  const side = sidePaneOf(snapshot, context.tab_id);
  const now = snapshot?.tabs.find((tab) => tab.tab_id === context.tab_id)?.side?.view;
  if (side && side.pane_id === context.focused_pane_id && now === view) await host.bridge.request("side.close", { tab_id: context.tab_id });
  else await openSide(host, context.tab_id, { view, focus: true });
}

export async function showView(context: InvocationContext, host: HostApi, view: SideView): Promise<void> {
  await openSide(host, context.tab_id, { view, focus: true });
}

export async function openFile(host: HostApi, tabId: string, path: string, line: number | null = null): Promise<void> {
  await openSide(host, tabId, { view: "folder", focus: true });
  screenOf(host, tabId).showFile(path, line);
}

export async function stepView(context: InvocationContext, host: HostApi, delta: 1 | -1): Promise<void> {
  const snapshot = host.snapshot();
  const now = snapshot?.tabs.find((tab) => tab.tab_id === context.tab_id)?.side?.view ?? "files";
  const params = sidePaneOf(snapshot, context.tab_id)?.plugin?.params as { review?: unknown } | null | undefined;
  const order = [...VIEWS.map(({ view }) => view as string).filter((view) => view !== "review" || !!params?.review), ...sidesIn(context.tab_id).map(({ key }) => key)];
  const next = order[(Math.max(0, order.indexOf(now)) + delta + order.length) % order.length]!;
  await openSide(host, context.tab_id, { view: next, focus: true });
}

export function stepFile(context: InvocationContext, host: HostApi, delta: 1 | -1): Promise<void> {
  const screen = screens.get(context.tab_id ?? "");
  const now = host.snapshot()?.tabs.find((tab) => tab.tab_id === context.tab_id)?.side?.view;
  if (screen && now === "files" && sidePaneOf(host.snapshot(), context.tab_id)) {
    screen.step(delta);
    return Promise.resolve();
  }
  return openSide(host, context.tab_id, { view: "files" });
}
