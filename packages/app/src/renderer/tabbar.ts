import { tr } from "@handler/shared/i18n";
import { pickSessionFolder } from "./folders.js";
import type { TabBarRightEntry, TabInfo } from "@handler/shared";
import { errorText } from "./kit/call.js";
import { sidePaneOf } from "./side/follow.js";
import { openFile } from "./side/side.js";
import { backTarget } from "./side/tab.js";
import { closedTabs, closeTab, openTabWindow, newTab, renameTab, reopenTab, runAction, toSide, type ClosedTab } from "./actions.js";
import { hereOnly } from "./far-panes.js";
import { bridge, type ActiveContext } from "./bridge.js";
import { canClonePane, isClaudePane, openCloneDialog } from "./clone.js";
import { contextMenu, h, showToast, type MenuItem } from "./layers.js";
import { host, pluginTabMenuItems, tabBarPluginItems } from "./plugin-host.js";
import { focusCurrentPane, offerTiles } from "./panes-view.js";
import { on, patch } from "./patch.js";
import { part, steadyPart } from "./parts.js";
import { store, teamColor } from "./store.js";
import { teamName } from "./team-name.js";
import { groupOf, joinPlan, moveTabs, partTabs, shownTabs, swapPlan, tabUnits, takeOut } from "./tab-pairs.js";
import { ago, STATUS_LABEL, tabMark } from "./dashboard-model.js";
import { ICONS, iconElement, statusElement } from "./icons.js";

let bar: HTMLElement;
let dragTab: string | null = null;
let closeTiles: () => void = () => undefined;
let shownTab = "";
let hiddenLeft = 0;
let hiddenRight = 0;
let overflow = false;
const segmentValues = new Map<number, string | null>();
let timers: ReturnType<typeof setTimeout>[] = [];
let generation = 0;
let configKey = "";

const DROP_EDGE = 0.3;

export function initTabBar(element: HTMLElement): void {
  bar = element;
  new ResizeObserver(() => requestAnimationFrame(renderTabBar)).observe(bar);
  bar.addEventListener("dragover", (event) => {
    if (!dragTab) return;
    clearDropMarks();
    const spot = dropSpot(event);
    if (!spot) return;
    event.preventDefault();
    spot.item.classList.add(spot.mark);
  });
  bar.addEventListener("dragleave", (event) => {
    if (!bar.contains(event.relatedTarget as Node | null)) clearDropMarks();
  });
  bar.addEventListener("drop", (event) => {
    const spot = dropSpot(event);
    if (!dragTab) return;
    event.preventDefault();
    const tabId = dragTab;
    endTabDrag();
    spot?.drop(tabId);
  });
}

function tabZoomed(tabId: string): boolean {
  return store.layout(tabId)?.zoomed ?? false;
}

function activeContext(): ActiveContext {
  const ws = store.focusedWorkspace();
  const tab = store.focusedTab();
  const pane = store.focusedPaneId();
  return { workspace_id: ws?.workspace_id ?? null, tab_id: tab?.tab_id ?? null, pane_id: pane, pane_cwd: store.paneCwd(pane) };
}

function strftime(format: string, date: Date): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return format.replace(/%([a-zA-Z%])/g, (_, c: string) => {
    switch (c) {
      case "H":
        return pad(date.getHours());
      case "M":
        return pad(date.getMinutes());
      case "S":
        return pad(date.getSeconds());
      case "Y":
        return String(date.getFullYear());
      case "y":
        return pad(date.getFullYear() % 100);
      case "m":
        return pad(date.getMonth() + 1);
      case "d":
        return pad(date.getDate());
      case "e":
        return String(date.getDate()).padStart(2, " ");
      case "I":
        return pad(((date.getHours() + 11) % 12) + 1);
      case "p":
        return date.getHours() < 12 ? "AM" : "PM";
      case "a":
        return days[date.getDay()]!;
      case "b":
        return months[date.getMonth()]!;
      case "%":
        return "%";
      default:
        return `%${c}`;
    }
  });
}

const MOST_SHOWN = 80;

function entries(): TabBarRightEntry[] {
  return store.config.ui.tab_bar_right.slice(0, 16);
}

export function configureTabBarStatus(): void {
  const key = JSON.stringify([store.config.ui.tab_bar_right, store.config.ui.tab_bar_right_separator]);
  if (key === configKey) return;
  configKey = key;
  generation++;
  const mine = generation;
  for (const timer of timers) clearTimeout(timer);
  timers = [];
  segmentValues.clear();
  entries().forEach((entry, index) => {
    if (entry.type === "datetime") {
      if (!entry.format) return;
      const tick = () => {
        if (mine !== generation) return;
        const text = strftime(entry.format, new Date());
        if (segmentValues.get(index) !== text) {
          segmentValues.set(index, text);
          renderTabBar();
        }
        timers.push(setTimeout(tick, 1000 - (Date.now() % 1000)));
      };
      tick();
    } else if (entry.type === "command") {
      if (!entry.command.trim() || entry.interval_seconds < 1 || entry.interval_seconds > 31_536_000 || entry.timeout_seconds < 1 || entry.timeout_seconds > 3600) return;
      segmentValues.set(index, null);
      const run = async () => {
        if (mine !== generation) return;
        const said = await bridge.runStatus(entry.command, entry.timeout_seconds, hereOnly(activeContext()));
        const value = said && [...said].slice(0, MOST_SHOWN).join("");
        if (mine !== generation) return;
        if (segmentValues.get(index) !== value) {
          segmentValues.set(index, value);
          renderTabBar();
        }
        timers.push(setTimeout(run, entry.interval_seconds * 1000));
      };
      void run();
    }
  });
}

function statusSegments(): { text: string; title?: string; onClick?: () => void }[] {
  const out: { text: string; title?: string; onClick?: () => void }[] = [];
  entries().forEach((entry, index) => {
    if (entry.type === "zoom") {
      if (store.layout(store.focusedTab()?.tab_id)?.zoomed) out.push({ text: tr("window.zoomed") });
    } else if (entry.type === "hostname") {
      const name = store.configPayload?.hostname ?? "";
      if (name) out.push({ text: name });
    } else if (entry.type === "text") {
      const text = entry.text.replace(/[\x00-\x1f\x7f-\x9f]/g, "");
      if (text) out.push({ text });
    } else {
      const value = segmentValues.get(index);
      if (value) out.push({ text: value });
    }
  });
  for (const item of tabBarPluginItems()) out.push(item);
  return out;
}

function closedMenu(closed: ClosedTab[], x: number, y: number): void {
  const now = Date.now();
  contextMenu(x, y, closed.slice(0, 15).map((tab) => ({ label: `${[tab.team, tab.name].filter(Boolean).join(" · ")} — ${ago(tab.at, now)}`, action: () => void reopenTab(tab.closed_id) })));
}

async function tabMenu(tabId: string, x: number, y: number): Promise<void> {
  const [more, closed] = await Promise.all([pluginTabMenuItems(tabId), closedTabs().catch((): ClosedTab[] => [])]);
  const paneId = store.layout(tabId)?.focused_pane_id;
  const clone: MenuItem[] = [];
  if (canClonePane(paneId)) clone.push({ label: tr("window.duplicate_session_2"), action: () => openCloneDialog({ paneId }) });
  if (paneId && isClaudePane(paneId)) clone.push({ label: tr("window.change_session_folder"), action: () => void pickSessionFolder(paneId) });
  const reopen: MenuItem[] = closed.length > 0 ? [{ label: tr("window.reopen_closed_tab"), action: () => void reopenTab() }, { label: tr("window.closed_tabs"), action: () => closedMenu(closed, x, y) }] : [];
  const part: MenuItem[] = groupOf(tabId) ? [{ label: tr("window.unsplit"), action: () => partTabs(tabId) }] : [];
  contextMenu(x, y, [
    ...more,
    { label: tr("window.new_tab"), action: () => newTab(store.tab(tabId)?.workspace_id) },
    { label: tr("window.open_in_a_new_window"), action: () => openTabWindow(tabId) },
    { label: tr("window.rename"), action: () => renameTab(tabId) },
    ...part,
    ...(paneId && backTarget(store.snapshot, paneId) ? [{ label: tr("window.move_to_the_side_panel"), action: () => toSide(paneId) }] : []),
    ...clone,
    { label: tr("window.close"), action: () => closeTab(tabId) },
    ...reopen,
  ]);
}

function leftWindow({ clientX, clientY }: DragEvent): boolean {
  return clientX < 0 || clientY < 0 || clientX > window.innerWidth || clientY > window.innerHeight;
}

function clearDropMarks(): void {
  bar.querySelectorAll(".drop-before,.drop-after,.drop-join").forEach((el) => el.classList.remove("drop-before", "drop-after", "drop-join"));
}

function startTabDrag(tabId: string): void {
  dragTab = tabId;
  setTimeout(() => {
    if (dragTab === tabId) closeTiles = offerTiles(tabId);
  });
}

function endTabDrag(): void {
  dragTab = null;
  closeTiles();
  closeTiles = () => undefined;
  clearDropMarks();
  focusCurrentPane();
}

interface DropSpot {
  item: HTMLElement;
  mark: "drop-before" | "drop-after" | "drop-join";
  drop(tabId: string): void;
}

function dropSpot(event: DragEvent): DropSpot | null {
  const target = event.target as HTMLElement;
  const dragged = store.tab(dragTab);
  if (!dragged) return null;
  const own = groupOf(dragged.tab_id);
  const units = tabUnits(store.tabsOf(dragged.workspace_id));
  const moveTo = (before: string | null) => (tabId: string) => {
    if (own) takeOut(tabId);
    moveTabs([tabId], before);
  };
  const item = target.closest<HTMLElement>(".tab-item");
  if (!item) {
    const items = bar.querySelectorAll<HTMLElement>(".tab-item");
    return own && !target.closest(".tab-pair") && items.length > 0 ? { item: items[items.length - 1]!, mark: "drop-after", drop: moveTo(null) } : null;
  }
  const tabId = item.dataset.tabId!;
  if (tabId === dragged.tab_id) return null;
  const at = units.findIndex((unit) => unit.some((tab) => tab.tab_id === tabId));
  const unit = units[at];
  if (!unit) return null;
  const rect = item.getBoundingClientRect();
  const place = (event.clientX - rect.left) / rect.width;
  if (place < DROP_EDGE && unit[0]!.tab_id === tabId) return { item, mark: "drop-before", drop: moveTo(tabId) };
  if (place > 1 - DROP_EDGE && unit.at(-1)!.tab_id === tabId) return { item, mark: "drop-after", drop: moveTo(units[at + 1]?.[0]!.tab_id ?? null) };
  const plan = unit.includes(dragged) ? swapPlan(dragged.tab_id, tabId) : (joinPlan(dragged.tab_id, tabId, "right") ?? joinPlan(dragged.tab_id, tabId, "down"));
  return plan ? { item, mark: "drop-join", drop: plan } : null;
}

function sideButton(paneId: string): HTMLElement {
  const button = h("button", { class: "tab-to-side", type: "button", title: tr("window.move_to_the_side_panel"), "aria-label": tr("window.move_to_the_side_panel"), dataset: { key: "to-side" } }, iconElement(ICONS.side));
  on(button, "click", (event) => {
    event.stopPropagation();
    toSide(paneId);
  });
  return button;
}

function hiddenTabs(side: "left" | "right"): HTMLElement[] {
  const scroller = bar.querySelector<HTMLElement>(".tab-scroller");
  if (!scroller) return [];
  const view = scroller.getBoundingClientRect();
  return [...scroller.querySelectorAll<HTMLElement>(".tab-item")].filter((item) => {
    const rect = item.getBoundingClientRect();
    return side === "left" ? rect.left < view.left - 1 : rect.right > view.right + 1;
  });
}

function goHidden(side: "left" | "right"): void {
  const hidden = hiddenTabs(side);
  const nearest = side === "left" ? hidden[hidden.length - 1] : hidden[0];
  if (nearest?.dataset.tabId) void bridge.request("tab.focus", { tab_id: nearest.dataset.tabId });
}

function paintOverflow(): void {
  const scroller = bar.querySelector<HTMLElement>(".tab-scroller");
  if (!scroller) return;
  overflow = scroller.scrollWidth > scroller.clientWidth + 1;
  bar.querySelector(".tab-strip")!.classList.toggle("overflow", overflow);
  hiddenLeft = hiddenTabs("left").length;
  hiddenRight = hiddenTabs("right").length;
  for (const [side, count] of [["left", hiddenLeft], ["right", hiddenRight]] as const) {
    const button = bar.querySelector<HTMLElement>(`.tab-scroll.${side}`)!;
    button.classList.toggle("enabled", count > 0);
    const label = button.querySelector(".tab-hidden-count")!;
    const text = count > 0 ? String(count) : "";
    if (label.textContent !== text) label.textContent = text;
  }
}

export function renderTabBar(): void {
  if (!bar || !store.snapshot || !store.configPayload) return;
  const cfg = store.config.ui;
  const ws = store.focusedWorkspace();
  const tabs = store.tabsOf(ws?.workspace_id);
  const hidden = cfg.hide_tab_bar_when_single_tab && tabs.length <= 1;
  bar.classList.toggle("hidden", hidden);
  document.body.classList.toggle("tabs-hidden", hidden);
  bar.classList.toggle("bottom", cfg.tab_bar_position === "bottom");
  const whole = () => steadyPart("tabs", "", bar, () => ({ workspaceId: ws?.workspace_id ?? null, tabId: store.focusedTab()?.tab_id ?? null }));
  if (hidden) {
    bar.replaceChildren();
    shownTab = "";
    return whole();
  }
  const color = teamColor(ws);
  bar.classList.toggle("colored", color !== null);
  if (color) bar.style.setProperty("--team-color", color);
  const strip = h("div", { class: `tab-strip${overflow ? " overflow" : ""}` });
  const scroller = h("div", { class: "tab-scroller" });
  if (dragTab && !store.tab(dragTab)) endTabDrag();
  const shown = shownTabs();
  const tabItem = (tab: TabInfo) => {
    const focused = tab.tab_id === store.focusedTab()?.tab_id;
    const beside = !focused && shown.includes(tab.tab_id);
    const custom = store.tabNamed(tab);
    const zoomed = tabZoomed(tab.tab_id);
    const away = tab.workspace_id !== ws?.workspace_id ? store.workspace(tab.workspace_id) : undefined;
    const label = [store.tabName(tab), away && teamName(away)].filter(Boolean).join(" · ");
    const inTab = store.panesInLayout(store.layout(tab.tab_id)?.root);
    const badge = inTab.map((paneId) => store.pane(paneId)?.plugin?.badge).find((found) => !!found);
    const sidePane = focused ? inTab.find((paneId) => paneId === store.focusedPaneId() && backTarget(store.snapshot, paneId)) : undefined;
    const mark = tabMark(store.snapshot, (paneId) => store.holdKey(paneId) !== null, tab.tab_id);
    const item = h(
      "div",
      { class: `tab-item${focused ? " focused" : ""}${beside ? " beside" : ""}${custom ? " custom" : ""}${zoomed ? " zoomed" : ""}`, dataset: { tabId: tab.tab_id }, draggable: "true", title: [label, badge?.text, mark ? STATUS_LABEL[mark] : "", zoomed ? tr("window.zoomed") : ""].filter(Boolean).join(" · ") },
      mark ? statusElement(mark, cfg.status_indicators) : null,
      h("span", { class: "tab-label" }, label),
      badge ? h("span", { class: `tab-badge ${badge.tone}` }, badge.text) : null,
      zoomed ? iconElement(ICONS.zoom, "icon zoom-badge") : null,
      sidePane ? sideButton(sidePane) : null,
    );
    const open = () => void bridge.request("tab.focus", { tab_id: tab.tab_id });
    on(item, "click", open);
    on(item, "contextmenu", (event) => {
      event.preventDefault();
      void tabMenu(tab.tab_id, event.clientX, event.clientY);
    });
    on(item, "dragstart", (event) => {
      startTabDrag(tab.tab_id);
      event.dataTransfer?.setData("application/x-handler-tab", tab.tab_id);
    });
    on(item, "dragend", (event) => {
      if (dragTab && event.dataTransfer?.dropEffect === "none" && leftWindow(event)) openTabWindow(tab.tab_id, { x: event.screenX, y: event.screenY });
      endTabDrag();
    });
    return part("tabs.tab", tab.tab_id, item, () => ({ tabId: tab.tab_id, title: label, status: mark, active: focused, open }));
  };
  for (const unit of tabUnits(tabs)) {
    if (unit.length === 1) {
      scroller.append(tabItem(unit[0]!));
      continue;
    }
    const open = unit.some((tab) => tab.tab_id === store.focusedTab()?.tab_id);
    const part = open ? h("button", { class: "tab-part", type: "button" }, tr("window.unsplit")) : null;
    if (part) on(part, "click", () => partTabs(unit[0]!.tab_id));
    scroller.append(h("div", { class: `tab-pair${open ? " open" : ""}`, dataset: { key: unit.map((tab) => tab.tab_id).join(" ") } }, ...unit.flatMap((tab, at) => (at > 0 ? [h("span", { class: "tab-pair-line" }), tabItem(tab)] : [tabItem(tab)])), part));
  }
  const leftCount = h("span", { class: "tab-hidden-count" }, hiddenLeft > 0 && String(hiddenLeft));
  const rightCount = h("span", { class: "tab-hidden-count" }, hiddenRight > 0 && String(hiddenRight));
  const left = h("button", { class: `tab-scroll left${hiddenLeft > 0 ? " enabled" : ""}`, dataset: { key: "left" }, title: tr("window.tabs_hidden_on_the_left") }, iconElement(ICONS.chevronLeft), leftCount);
  const right = h("button", { class: `tab-scroll right${hiddenRight > 0 ? " enabled" : ""}`, dataset: { key: "right" }, title: tr("window.tabs_hidden_on_the_right") }, rightCount, iconElement(ICONS.chevronRight));
  on(left, "click", () => goHidden("left"));
  on(right, "click", () => goHidden("right"));
  strip.append(left, scroller, right);
  if (cfg.mouse_capture) {
    const add = h("button", { class: "icon-button tab-new", title: tr("window.new_tab") }, iconElement(ICONS.plus));
    on(add, "click", (event) => newTab(undefined, event.currentTarget as HTMLElement));
    strip.append(add);
  }
  const status = h("div", { class: "tab-status" });
  const segments = statusSegments();
  segments.forEach((segment, i) => {
    const separator = cfg.tab_bar_right_separator.replace(/[\x00-\x1f\x7f]/g, "");
    if (i > 0 && separator.trim()) status.append(h("span", { class: "tab-status-sep" }, separator.trim()));
    const el = h("span", { class: "tab-status-item", title: segment.title ?? segment.text }, segment.text);
    if (segment.onClick) {
      el.classList.add("clickable");
      on(el, "click", segment.onClick);
    }
    status.append(el);
  });
  on(scroller, "scroll", paintOverflow);
  const sideOpen = !!sidePaneOf(store.snapshot, store.focusedTab()?.tab_id);
  const side = h("button", { class: `icon-button tab-side${sideOpen ? " on" : ""}`, dataset: { key: "side" }, title: sideOpen ? tr("window.hide_side_panel") : tr("window.show_side_panel") }, iconElement(ICONS.side));
  on(side, "click", () => runAction("toggle_side"));
  const machine = ws?.machine ? h("span", { class: `tab-machine${ws.machine.online ? "" : " offline"}`, title: ws.machine.online ? "" : tr("window.connecting_again") }, ws.machine.label) : null;
  patch(bar, [machine, strip, part("tabs.status", "", status, () => ({ items: segments.map(({ text, title }) => ({ text, title })) })), side]);
  whole();
  requestAnimationFrame(() => {
    const live = bar.querySelector<HTMLElement>(".tab-scroller");
    if (!live) return;
    paintOverflow();
    const place = [store.focusedTab()?.tab_id, live.clientWidth, ...tabs.map((tab) => tab.tab_id)].join(" ");
    if (place === shownTab) return;
    shownTab = place;
    const reveal = () => {
      live.querySelector<HTMLElement>(".tab-item.focused")?.scrollIntoView({ block: "nearest", inline: "nearest" });
      paintOverflow();
    };
    reveal();
    reveal();
  });
}
