import { fileUrl, lastPart } from "@handler/shared/talk/home";
import { agentDisplayName } from "@handler/shared/agent-names";
import { tr } from "@handler/shared/i18n";
import "./language.js";
import { setEnv } from "@handler/shared/env";
import type { AgentStatus, EventEnvelope, NotificationEvent, PaneInfo, PopupInfo, SessionSnapshot, TabLayoutEvent } from "@handler/shared";
import "./tokens.css";
import "./style.css";
import "./title-bar.css";
import { bridge, requestFrom, onRequest, type ConfigPayload } from "./bridge.js";
import { focusedBrowser, initBrowserView } from "./browser-view.js";
import { focusPane, runAction, runChosen, runIndexed, setActionHooks, newTab } from "./actions.js";
import { copyModeActive, copyModeFinding, copyModeKey, enterCopyMode, exitCopyMode } from "./copymode.js";
import { comboToBytes, eventCombos, formatCombo, hostKeys, isModifierOnly, matches, matchesCombo, parseCombo, readAsLatin, type Binding, type Combo } from "./keys.js";
import { closeAllLayers, contextMenu, focusLeft, h, hasModal, initLayers, initToasts, showToast, topLayer } from "./layers.js";
import { closePopupLayer, openGlobalMenu, openGoto, openHelp, openWorktree, popupPaneId, showPopup } from "./overlays.js";
import { replyTarget, replyWith } from "./terminal-reply.js";
import { cancelPaneDrag, disposeStaleRenderers, focusCurrentPane, initPanes, isRightClickPassthrough, renderModeBar, renderPanes, rendererFor, renderers, refreshPaneGit } from "./panes-view.js";
import { registerPaneRenderer } from "./panes/registry.js";
import { on, patch } from "./patch.js";
import { commandOutput, createTerminalRenderer, jumpToCommand, measureCell, openTerminalFind, selectAllTerminal, setTerminalFont, setTerminalRedraws, setTerminalScrollback, setTerminalHooks, suppressTerminalInput, terminals } from "./panes/terminal.js";
import { createPluginPaneRenderer } from "./panes/plugin.js";
import "./panes/agent/index.js";
import { hasAppAction, host, isScreenAction, menuItems, onPluginScreensChanged, onStatusesChanged, onTabBarItemsChanged, pluginScreens, resolveActionId, runAppAction, setHostApi, type InvocationContext, onPluginWorkChanged, pluginWaitings } from "./plugin-host.js";
import { openUsage } from "./usage-details.js";
import { offerHerdrImport } from "./herdr-import.js";
import { openOnboarding } from "./onboarding.js";
import { initPlugins, pluginConfigChanged, pluginEvent, syncPlugins, tellSafeMode } from "./plugin-loader.js";
import { initPluginScreens, openPluginScreen, togglePluginScreen } from "./plugin-screens.js";
import { errorText } from "./kit/call.js";
import { stayAwakeChanged } from "./dashboard-awake.js";
import { asksOf, buildWorking, helpersWork, sameAskSkip, starterHears } from "./dashboard-model.js";
import { reasonFirst } from "./panes/agent/consent.js";
import { waitingText } from "./panes/agent/limits.js";
import { stopOf } from "./panes/agent/stops.js";
import { initDashboard, waitingRows } from "./dashboard.js";
import { loadMade } from "./made.js";
import { closeScreen, currentScreen, initScreens, openScreen, renderScreens } from "./screens.js";
import { initSeen, isSeen, onSeen } from "./seen.js";
import { initSidebar, renderSidebar, workspaceMenu } from "./sidebar.js";
import { bridgeOf, isFar } from "./far-panes.js";
import { activateLink, openLink, setLinkActions } from "./link-click.js";
import { learnFrom } from "./origin.js";
import { initNewVersion } from "./new-version.js";
import { teamName } from "./team-name.js";
import { initSettings, openSettings } from "./settings/index.js";
import { prefs } from "./prefs.js";
import { store, type FocusRequest, type Mode, type ScreenName, type UiState } from "./store.js";
import { dropClosedPairs, initTabPairs, shownTabs } from "./tab-pairs.js";
import { configureTabBarStatus, initTabBar, renderTabBar } from "./tabbar.js";
import { osName } from "@handler/shared/os-name";
import { readAsCommand, type KeyPlace } from "./command-keys.js";
import { focusedEditor } from "./side/editor.js";
import { drawTitleBar } from "./title-bar.js";
import { initThemes, playThemeSound, teamThemeChanged, themeConfigChanged } from "./themes/index.js";
import { isHeld, isSkipped, unblocked } from "./holds.js";
import { initSearch, isSearchCommand, openConversation, openSearch, showSearch, rememberPlace } from "./search.js";
import { openSchedules, schedulesChanged } from "./schedules-view.js";
import { createHandover } from "./handover.js";
import { innerTarget, setApprovalRoom } from "./approval-box.js";
import { guardApprovals } from "./approval-guard.js";
import { intercepted, intercepting } from "./intercepts.js";
import { initLayouts, renderLayout } from "./layouts.js";
import { initPaneMounts, mountedPaneIds, mountPane, settlePaneMounts } from "./pane-mounts.js";
import { initPartInspector, inspecting, stopInspector, toggleInspector } from "./part-inspector.js";
import { livePart, onPartsChanged, steadyPart } from "./parts.js";
import { initSafeMode, toldAlive } from "./safe-mode.js";
import { mirrorTerminal } from "./terminal-mirror.js";
import { dressLayers } from "./layers.js";
import { showDashboardPart } from "./dashboard.js";
import { showSettingsPart } from "./settings/index.js";
import { kindOf, onWorkspaceKindsChanged, renderKindBar } from "./workspace-kinds.js";
import { appFocused, leads, seatKey, setWindows, shownElsewhere, type WindowPlace } from "./windows.js";

registerPaneRenderer("terminal", createTerminalRenderer);
registerPaneRenderer("plugin", createPluginPaneRenderer);

interface ClientState {
  snapshot: SessionSnapshot;
  tab_layouts: TabLayoutEvent[];
  redraws?: boolean;
  ui_state?: UiState;
}

const sidebarEl = document.getElementById("sidebar")!;
const tabBarEl = document.getElementById("tabs")!;
const kindBarEl = document.getElementById("kind-bar")!;
const dashViewEl = document.getElementById("dash-view")!;
const settingsViewEl = document.getElementById("set-view")!;
const paneArea = document.getElementById("panes")!;
const mainEl = document.getElementById("main")!;
const holder = document.getElementById("holder")!;
const modeBarEl = document.getElementById("modebar")!;
const layersEl = document.getElementById("layers")!;
const toastsEl = document.getElementById("toasts")!;
const mobileEl = document.getElementById("mobile")!;
const diagnosticEl = document.getElementById("diagnostic")!;

const IME_AGENT_ALIASES: Record<string, string> = { opencode: "open_code", open_code: "open_code", copilot: "github_copilot", github_copilot: "github_copilot", qoder: "qodercli", qodercli: "qodercli", "qwen-code": "qwen", qwen: "qwen", "letta-code": "letta", letta: "letta" };

let windowTitleOverride: string | null = null;
let notificationTarget: string | null = null;
let windowFocused = true;
const lastStatus = new Map<string, AgentStatus>();
const knownAsks = new Map<string, Set<string>>();
const toldGist = new Map<string, string | null>();
const snapshotListeners = new Set<(snapshot: SessionSnapshot) => void>();

let asciiWanted = false;

function updateAsciiInput(): void {
  if (!store.configPayload) return;
  const layer = topLayer();
  const wanted =
    store.config.experimental.switch_ascii_input_source_in_prefix &&
    windowFocused &&
    (layer ? ["help", "goto"].includes(layer.kind) : store.mode !== "terminal" && !copyModeFinding());
  if (wanted === asciiWanted) return;
  asciiWanted = wanted;
  bridge.asciiInput(wanted);
}

function setMode(mode: Mode): void {
  store.mode = mode;
  document.body.dataset.mode = mode;
  renderModeBar();
  if (mode === "navigate" || mode === "terminal") renderSidebar();
  updateAsciiInput();
  if (mode === "terminal" && document.activeElement === document.body)
    requestAnimationFrame(() => {
      if (store.mode === "terminal" && !topLayer() && document.activeElement === document.body) focusCurrentPane();
    });
}

function typingPaneId(): string | null {
  return document.activeElement?.closest<HTMLElement>(".side-console, .pane-mount")?.dataset.paneId ?? store.focusedPaneId();
}

function applyCellMetrics(): void {
  const cell = measureCell();
  document.documentElement.style.setProperty("--cell-w", `${cell.width}px`);
  document.documentElement.style.setProperty("--cell-h", `${cell.height}px`);
}

function themeFontChanged(): void {
  applyCellMetrics();
  requestAnimationFrame(() => {
    for (const renderer of renderers.values()) renderer.layout();
  });
}

function saveUi(): void {
  void bridge
    .request("client.ui_state.set", {
      sidebar_width: store.ui.sidebar_width,
      sidebar_section_split: store.ui.sidebar_section_split,
      sidebar_collapsed: store.ui.sidebar_collapsed,
      collapsed_space_keys: store.ui.collapsed_space_keys ?? [],
    })
    .catch(() => undefined);
}

function toggleSidebar(): void {
  store.ui.sidebar_collapsed = !(store.ui.sidebar_collapsed ?? false);
  saveUi();
  render();
}

function updateWindowTitle(): void {
  if (windowTitleOverride !== null) {
    document.title = windowTitleOverride;
    return;
  }
  const ws = store.focusedWorkspace();
  const tab = store.focusedTab();
  const pane = store.focusedPane();
  const format = store.config.ui.window_title;
  document.title = format
    .replace(/\{hostname\}/g, store.configPayload?.hostname ?? "")
    .replace(/\{workspace\}/g, ws?.label ?? "")
    .replace(/\{tab\}/g, store.tabName(tab))
    .replace(/\{pane\}/g, pane?.label ?? pane?.pane_id ?? "")
    .replace(/\{terminal_title\}/g, pane?.terminal_title ?? "");
}

function renderMobile(): void {
  const threshold = store.config.ui.mobile_width_threshold;
  const cols = window.innerWidth / (measureCell().width || 9);
  const mobile = cols <= threshold;
  document.body.classList.toggle("mobile", mobile);
  if (!mobile) {
    mobileEl.replaceChildren();
    return;
  }
  const ws = store.focusedWorkspace();
  const tab = store.focusedTab();
  const button = (label: string, items: { label: string; action: () => void }[]) => {
    const el = h("span", { class: "mobile-button" }, label);
    on(el, "click", (event) => contextMenu(event.clientX, event.clientY, items));
    return el;
  };
  patch(mobileEl, [
    button(` ${ws?.label ?? ""} ▾`, store.teamWorkspaces().map((w) => ({ label: w.label, action: () => void bridge.request("workspace.focus", { workspace_id: w.workspace_id }) }))),
    button(` ${store.tabName(tab)} ▾`, store.tabsOf(ws?.workspace_id).map((t) => ({ label: store.tabName(t), action: () => void bridge.request("tab.focus", { tab_id: t.tab_id }) }))),
    button(tr("window.agents_menu"), store.orderedAgents().map((a) => ({ label: `${a.workspace.label} · ${store.tabName(a.tab)} · ${a.pane.display_agent ?? a.pane.agent ?? ""}`, action: () => void focusPane(a.pane.pane_id) }))),
  ]);
}

function renderDiagnostics(): void {
  const diagnostics = store.configPayload?.diagnostics ?? [];
  const keymapDiag = store.keymap?.diagnostics ?? [];
  const all = [...diagnostics, ...keymapDiag];
  if (all.length === 0) {
    diagnosticEl.classList.add("hidden");
    return;
  }
  const target = lastPart(store.configPayload?.path ?? "config.toml");
  const invalid = all.some((d) => d.includes("using defaults") || d.includes("keeping current config"));
  diagnosticEl.textContent = invalid ? tr("window.couldnt_read_so_the_defaults_are", { target }) : tr("window.has_unknown_values_check_it_with", { target });
  diagnosticEl.title = all.join("\n");
  diagnosticEl.classList.remove("hidden");
}

function isHeldPane(pane: PaneInfo): boolean {
  return isHeld(pane.pane_id);
}

let dockBadge = -1;
function updateDockBadge(): void {
  const waiting = waitingRows();
  const working = store.snapshot ? buildWorking(store.snapshot, isHeld) : [];
  if (leads()) bridge.setTray({ waiting: waiting.map(({ paneId, text }) => ({ pane_id: paneId, label: text.slice(0, 60) })), working: working.map(({ paneId, text }) => ({ pane_id: paneId, label: text.slice(0, 60) })) });
  if (waiting.length === dockBadge) return;
  dockBadge = waiting.length;
  bridge.setDockBadge(waiting.length);
}

function render(): void {
  if (!store.snapshot || !store.configPayload) return;
  const keep = new Set(store.snapshot.panes.map((p) => p.pane_id));
  const popupPane = popupPaneId();
  if (popupPane) keep.add(popupPane);
  for (const tab of store.snapshot.tabs) if (tab.side?.console_pane_id) keep.add(tab.side.console_pane_id);
  for (const stage of document.querySelectorAll<HTMLElement>(".side-console[data-pane-id]")) keep.add(stage.dataset.paneId!);
  disposeStaleRenderers(keep);
  for (const pane of store.snapshot.panes) renderers.get(pane.pane_id)?.update?.(pane);
  teamThemeChanged();
  renderMobile();
  const collapsed = store.ui.sidebar_collapsed ?? false;
  document.body.classList.toggle("sidebar-narrow", collapsed || document.body.classList.contains("mobile"));
  document.body.classList.toggle("tabs-bottom", store.config.ui.tab_bar_position === "bottom");
  renderSidebar();
  renderTabBar();
  updateDockBadge();
  renderKindBar(kindBarEl);
  renderPanes();
  settlePaneMounts();
  renderScreens();
  showDashboardPart();
  showSettingsPart();
  steadyPart("main", "", mainEl, () => ({}));
  renderLayout();
  updateWindowTitle();
  renderDiagnostics();
  rememberPlace(store.snapshot);
  keepPlace();
  tellShownPanes();
  for (const listener of snapshotListeners) listener(store.snapshot);
}

let toasts = 0;
let renderDue = false;
function renderSoon(): void {
  if (renderDue) return;
  renderDue = true;
  queueMicrotask(() => {
    renderDue = false;
    render();
  });
}

let refreshing = false;
let refreshAgain = false;
function scheduleRefresh(): void {
  refreshAgain = true;
  if (refreshing) return;
  refreshing = true;
  queueMicrotask(async () => {
    try {
      while (refreshAgain) {
        refreshAgain = false;
        const edits = store.uiEdits;
        const { ui_state: ui, ...state } = (await bridge.request("client.state")) as unknown as ClientState;
        applyState(ui && edits === store.uiEdits ? { ...state, ui_state: ui } : state);
      }
    } finally {
      refreshing = false;
    }
  });
}

function visiblePaneIds(): Set<string> {
  if (store.screen) return new Set(mountedPaneIds());
  return new Set([...mountedPaneIds(), ...shownTabs().flatMap((tabId) => store.panesInLayout(store.layout(tabId)?.root))]);
}

let toldShown: string | null = null;
let toldLooks = "";
const PLACE_KEY = seatKey("handler.place");

function keepPlace(): void {
  if (!booted) return;
  const { workspaceId, tabId } = store.view ?? { workspaceId: null, tabId: null };
  const place = JSON.stringify({ workspaceId, tabId, screen: store.screen } satisfies WindowPlace);
  if (place !== prefs.getItem(PLACE_KEY)) prefs.setItem(PLACE_KEY, place);
}

function isShown(paneId: string): boolean {
  return shownElsewhere(paneId) || (appFocused() && isSeen() && visiblePaneIds().has(paneId));
}

function tellShownPanes(): void {
  if (!store.snapshot) return;
  const looks = [...visiblePaneIds()];
  if (looks.join(",") !== toldLooks) {
    toldLooks = looks.join(",");
    bridge.lookAt(looks);
  }
  const paneIds = appFocused() && isSeen() ? looks : [];
  const key = paneIds.join(",");
  if (key === toldShown) return;
  toldShown = key;
  bridge.notify("client.shown_panes.set", { pane_ids: paneIds });
}

function notificationContext(pane: PaneInfo): string {
  const ws = store.workspace(pane.workspace_id);
  const tab = store.tab(pane.tab_id);
  return tab && store.tabsOf(pane.workspace_id).length > 1 && !store.tabNamed(tab) ? `${ws ? teamName(ws) : ""} · ${store.tabName(tab)}` : ws ? teamName(ws) : "";
}

const noticed = new Map<string, string | null>();

function askedByPlugin(paneId: string): boolean {
  return pluginWaitings().items.some((item) => item.paneId === paneId);
}

function noticedAsk(paneId: string): string | null {
  const asks = waitingRows().filter((row) => row.paneId === paneId);
  return (noticed.has(paneId) ? asks.find((row) => row.uuid === noticed.get(paneId)) : asks[asks.length - 1])?.uuid ?? null;
}

async function goToWaiting(paneId: string, uuid = noticedAsk(paneId)): Promise<void> {
  if (!uuid && askedByPlugin(paneId) && store.pane(paneId)?.agent_status !== "blocked") return openScreen("dashboard");
  await focusPane(paneId);
  if (uuid) rendererFor(paneId).show?.(uuid);
}

let visited: string | null = null;

function nextWaiting(): void {
  const rows = waitingRows();
  if (rows.length === 0) return showToast({ title: tr("window.no_panes_are_waiting_for_an"), position: store.config.ui.toast.handler.position });
  const next = rows[(rows.findIndex((row) => row.key === visited) + 1) % rows.length]!;
  visited = next.key;
  void goToWaiting(next.paneId, next.uuid);
}

function deliver(title: string, body: string | null, paneId: string | null, kind: "finished" | "request" | "info", position?: string | null): void {
  intercepted("notification", { title, body, paneId, kind }, (value) => tell(value.title, value.body, value.paneId, value.kind as typeof kind, position));
}

function tell(title: string, body: string | null, paneId: string | null, kind: "finished" | "request" | "info", position?: string | null): void {
  const delivery = store.config.ui.toast.delivery;
  notificationTarget = paneId ?? notificationTarget;
  if (delivery === "off") return bridge.recordNotification(title, body, "skipped", "disabled");
  if (delivery === "system" || delivery === "terminal") {
    bridge.systemNotification(title, body, paneId);
    return;
  }
  showToast({
    title,
    body,
    position: (position ?? store.config.ui.toast.handler.position) as never,
    kind,
    onClick: paneId ? () => bridge.showPane(paneId) : undefined,
  });
  bridge.recordNotification(title, body, "shown", "in_window");
}

const announce: typeof deliver = (...args) => {
  if (leads()) deliver(...args);
};

const chime: typeof bridge.playSound = (kind, custom) => {
  if (leads() && (custom || !playThemeSound(kind))) bridge.playSound(kind, custom);
};

const noteSkipped = (title: string, body: string | null, reason: string) => {
  if (leads()) bridge.recordNotification(title, body, "skipped", reason);
};

function agentSoundEnabled(agent: string | null | undefined): boolean {
  const sound = store.config.ui.sound;
  if (!sound.enabled) return false;
  const key = agent ? (IME_AGENT_ALIASES[agent] ?? agent) : null;
  const setting = key ? sound.agents[key] : undefined;
  return setting !== "off";
}

function agentTitle(pane: PaneInfo): string {
  const team = store.workspace(pane.workspace_id)?.label ?? "";
  const tab = store.tab(pane.tab_id);
  if (!tab || !store.tabNamed(tab)) return team || agentDisplayName(pane.agent);
  return tab.role?.rank === "member" ? tab.label : `${team} ${tab.label}`;
}

let knownWaiting: Set<string> | null = null;

function checkPluginWaiting(): void {
  const { items, ready } = pluginWaitings();
  if (!ready) return;
  const before = knownWaiting;
  knownWaiting = new Set(items.map(({ key }) => key));
  if (!before) return;
  for (const { key, paneId, workspaceId, title, text } of items) {
    if (before.has(key)) continue;
    const pane = store.pane(paneId);
    if ((pane && isHeldPane(pane)) || (workspaceId && store.workspace(workspaceId)?.settings?.muted)) continue;
    const team = (workspaceId && store.workspace(workspaceId)?.label) || title;
    if (pane) noticed.set(pane.pane_id, null);
    announce(tr("window.waiting_for_an_answer", { who: pane ? agentTitle(pane) : team }), text, pane?.pane_id ?? null, "request");
    if (!pane || agentSoundEnabled(pane.agent)) chime("request", store.config.ui.sound.request_path ?? store.config.ui.sound.path);
  }
}

const lastStuck = new Map<string, boolean>();

function checkStuck(pane: PaneInfo): void {
  const stuck = (pane as PaneInfo & { agent_stuck?: { kind: "repeat" | "quiet"; tool: string | null; count: number | null } | null }).agent_stuck ?? null;
  const before = lastStuck.get(pane.pane_id);
  lastStuck.set(pane.pane_id, !!stuck);
  if (!stuck || before === undefined || before || isHeldPane(pane) || store.workspace(pane.workspace_id)?.settings?.muted) return;
  const detail = stuck.kind === "repeat" ? tr("window.repeated_the_same_call", { tool: stuck.tool ?? tr("window.the_same_tool"), count: stuck.count ?? 5 }) : tr("window.quiet_for_30_minutes");
  announce(tr("window.seems_to_be_stuck", { who: agentTitle(pane) }), `${notificationContext(pane)} — ${detail}`, pane.pane_id, "request");
}

function checkUnblocked(paneId: string, status: AgentStatus): void {
  if (status !== "blocked" && status !== "unknown") unblocked(paneId);
}

function checkStatusChanges(): void {
  if (!store.snapshot) return;
  for (const pane of store.snapshot.panes) {
    checkStuck(pane);
    checkUnblocked(pane.pane_id, pane.agent_status);
  }
  const focusedWs = store.snapshot.focused_workspace_id;
  for (const pane of store.snapshot.panes) {
    const previous = lastStatus.get(pane.pane_id);
    lastStatus.set(pane.pane_id, pane.agent_status);
    const asks = asksOf(store.snapshot, pane, pluginWaitings());
    const fresh = asks.filter((item) => knownAsks.get(pane.pane_id)?.has(item.uuid) === false);
    const open = fresh.findLast((item) => !isSkipped(sameAskSkip(pane.pane_id, item))) ?? null;
    const ask = open ?? fresh.at(-1) ?? null;
    if (pane.agent_status !== "working" || previous === undefined) knownAsks.set(pane.pane_id, new Set(asks.map((item) => item.uuid)));
    if (previous === undefined || previous === pane.agent_status) continue;
    if (!pane.agent && pane.kind !== "agent") continue;
    let kind: "finished" | "request" | null = null;
    if (pane.agent_status === "blocked") kind = "request";
    else if (previous === "working" && (pane.agent_status === "done" || pane.agent_status === "idle")) kind = ask ? "request" : "finished";
    if (!kind) continue;
    const activeTab = isShown(pane.pane_id);
    const limit = pane.agent_limit ?? null;
    const failed = !limit && kind === "finished" && pane.agent_end?.failed === true;
    if (limit || failed) kind = "request";
    const quiet = kind !== "finished" || store.config.ui.toast.child_finished || asks.length > 0 ? null : starterHears(store.snapshot, pane) ? "starter_hears" : helpersWork(store.snapshot, pane) ? "helpers_working" : null;
    const title = tr(limit ? "window.stopped_by_a_limit" : failed ? "window.stopped_by_an_error" : kind === "request" ? "window.waiting_for_an_answer" : "window.finished", { who: agentTitle(pane) });
    const context = notificationContext(pane);
    const said = pane.agent_gist ?? null;
    const same = kind === "finished" && said !== null && toldGist.get(pane.pane_id) === said;
    if (!quiet) toldGist.set(pane.pane_id, said);
    const skip = (reason: string) => noteSkipped(title, context, reason);
    if (same || (kind === "finished" && askedByPlugin(pane.pane_id))) {
      skip(same ? "nothing_new" : "decision_told");
      continue;
    }
    if (ask && !open && !limit && !failed && pane.agent_status !== "blocked") {
      skip("dismissed");
      continue;
    }
    if (activeTab) skip("visible");
    else {
      const expected = pane.agent_status;
      const paneId = pane.pane_id;
      setTimeout(() => {
        const now = store.pane(paneId);
        if (!now || now.agent_status !== expected) return skip("changed");
        if (isShown(paneId)) return skip("visible");
        if (isHeldPane(now)) return skip("held");
        if (store.workspace(now.workspace_id)?.settings?.muted) return skip("team_muted");
        const last = now.agent_gist ?? null;
        const reason = expected === "blocked" && now.agent_requests?.[0] ? reasonFirst(now.agent_requests[0]) : null;
        const gist = limit ? waitingText(limit) : failed ? (stopOf(last ?? "")?.text ?? last) : expected !== "blocked" && ask ? ask.line : (reason ?? last);
        const body = gist ? `${notificationContext(now)} — ${gist}` : notificationContext(now);
        if (quiet && asksOf(store.snapshot!, now, pluginWaitings()).length === 0) return noteSkipped(title, body, quiet);
        noticed.set(paneId, expected !== "blocked" && !limit ? (ask?.uuid ?? null) : null);
        announce(title, body, paneId, kind!);
      }, store.config.ui.toast.delay_seconds * 1000);
    }
    if (!quiet && pane.workspace_id !== focusedWs && agentSoundEnabled(pane.agent) && !isHeldPane(pane) && !store.workspace(pane.workspace_id)?.settings?.muted) {
      if (kind === "request") chime("request", store.config.ui.sound.request_path ?? store.config.ui.sound.path);
      else if (!activeTab) chime("done", store.config.ui.sound.done_path ?? store.config.ui.sound.path);
    }
  }
}

let ahead: FocusRequest | null = null;

function focusAhead(request: FocusRequest, answer: Promise<unknown>): void {
  store.followDaemon = true;
  if (!store.focusAhead(request)) return;
  ahead = request;
  if (store.screen === null) render();
  const settled = () => {
    if (ahead === request) ahead = null;
  };
  answer.then(settled, () => {
    settled();
    scheduleRefresh();
  });
}

function applyState(state: ClientState): void {
  setTerminalRedraws(state.redraws === true);
  const seen = store.focusedTab()?.tab_id;
  store.setState(state.snapshot, state.tab_layouts, state.ui_state);
  if (ahead) store.focusAhead(ahead);
  dropClosedPairs(seen);
  if (store.mode === "navigate") {
    const max = store.teamWorkspaces().length - 1;
    store.navigateWorkspaceIndex = Math.min(store.navigateWorkspaceIndex, Math.max(0, max));
  }
  checkStatusChanges();
  render();
}

function handleEvent(event: EventEnvelope): void {
  const data = event.data;
  learnFrom(event);
  if (event.event === "pane_output") {
    rendererFor(data.pane_id as string).output(data.data as string);
    return;
  }
  if (event.event === "pane_screen") {
    rendererFor(data.pane_id as string).screen(data.data as string, data.cols as number, data.rows as number);
    return;
  }
  if (event.event.startsWith("agent_") || pluginEvent(event)) return;
  if (event.event === "schedules_updated") {
    schedulesChanged();
    return;
  }
  if (event.event === "stay_awake_changed") {
    stayAwakeChanged(data.on === true);
    return;
  }
  if (event.event === "made_changed") {
    void loadMade();
    return;
  }
  if (event.event === "machine_reconnected") {
    const place = `${String(data.machine)}~`;
    void bridge.request("client.state").then((state) => {
      applyState(state as unknown as ClientState);
      for (const [paneId, renderer] of renderers) if (paneId.startsWith(place)) renderer.reconnect?.();
      renderPanes(true);
    });
    toldShown = null;
    return;
  }
  if (event.event === "command_invoked") {
    if (leads()) {
      const index = commandIds().indexOf(String(data.command_id));
      if (index >= 0) runCommand(index);
    }
    return;
  }
  if (event.event === "pane_limit") {
    renderers.get(data.pane_id as string)?.limit?.(data.size as { cols: number; rows: number } | null);
    return;
  }
  if (event.event === "plugin_action_requested") {
    if (leads()) void runAskedAction(String(data.log_id), String(data.action_id), data.context as Partial<InvocationContext>);
    return;
  }
  if (event.event === "popup_opened") {
    if (leads()) showPopup((data as unknown as { popup: PopupInfo }).popup);
    return;
  }
  if (event.event === "popup_closed") {
    closePopupLayer((data as unknown as { popup_id: string }).popup_id);
    return;
  }
  if (event.event === "notification") {
    const n = data as unknown as NotificationEvent;
    announce(n.title, n.body, n.pane_id, "info", n.position);
    if (n.sound === "done" || n.sound === "request") chime(n.sound, null);
    return;
  }
  if (event.event === "window_title") {
    windowTitleOverride = (data as { title: string | null }).title;
    updateWindowTitle();
    return;
  }
  if (event.event === "config_reloaded") return;
  if (event.event === "pane_agent_status_changed") checkUnblocked(data.pane_id as string, data.agent_status as AgentStatus);
  scheduleRefresh();
}

function invocationContext(source: InvocationContext["invocation_source"]): InvocationContext {
  const ws = store.focusedWorkspace();
  const tab = store.focusedTab();
  const pane = store.focusedPane();
  const renderer = pane ? renderers.get(pane.pane_id) : undefined;
  return {
    workspace_id: ws?.workspace_id ?? null,
    workspace_label: ws?.label ?? null,
    workspace_cwd: ws ? store.workspaceCwd(ws.workspace_id) : null,
    tab_id: tab?.tab_id ?? null,
    tab_label: tab?.label ?? null,
    focused_pane_id: pane?.pane_id ?? null,
    focused_pane_cwd: store.paneCwd(pane?.pane_id),
    focused_pane_agent: pane?.agent ?? null,
    focused_pane_status: pane?.agent_status ?? null,
    selected_text: renderer?.copySelection?.() ?? null,
    invocation_source: source,
    clicked_url: null,
    link_handler_id: null,
  };
}

function activeContext() {
  const pane = store.focusedPaneId();
  return { workspace_id: store.focusedWorkspace()?.workspace_id ?? null, tab_id: store.focusedTab()?.tab_id ?? null, pane_id: pane, pane_cwd: store.paneCwd(pane) };
}

function commandIds(): string[] {
  const commands = store.keymap?.commands ?? [];
  let hash = 0;
  for (const ch of JSON.stringify(commands.map((c) => c.command))) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const namespace = hash.toString(16).padStart(8, "0");
  return commands.map((_, index) => `cmd_${namespace}_${index}`);
}

let registeredCommands = "";
function registerCommands(): void {
  const ids = commandIds();
  const key = ids.join(",");
  if (key === registeredCommands) return;
  registeredCommands = key;
  void bridge.request("client.commands.set", { command_ids: ids }).catch(() => {
    registeredCommands = "";
  });
}

function tellActionFailed(actionId: string, error: unknown): void {
  console.warn(`plugin action ${actionId}`, error);
  showToast({ title: tr("window.couldnt_run_the_plugin_action"), body: errorText(error), position: store.config.ui.toast.handler.position });
}

async function startPluginAction(actionId: string, context: InvocationContext | null, from?: string): Promise<void> {
  const given = context ?? invocationContext("api");
  if (!(await runAppAction(actionId, given))) await requestFrom(from, "plugin.action.invoke", { action_id: actionId, context: given });
}

async function runPluginAction(actionId: string, context: InvocationContext): Promise<void> {
  try {
    await intercepted("action", { id: actionId, context }, (value) => (value.id === actionId ? startPluginAction : runChosen)(value.id, value.context ?? context));
  } catch (error) {
    tellActionFailed(actionId, error);
  }
}

async function runAskedAction(logId: string, actionId: string, context: Partial<InvocationContext>): Promise<void> {
  const report = (status: "running" | "succeeded" | "failed", error: string | null = null) => void bridge.request("client.action_report", { log_id: logId, status, error }).catch(() => undefined);
  if (!hasAppAction(actionId)) return report("failed", tr("window.action_isnt_in_this_window", { action: actionId }));
  report("running");
  if (!isSearchCommand(actionId) && !isScreenAction(actionId)) closeScreen();
  try {
    const given = { ...invocationContext("api"), ...context };
    await intercepted("action", { id: actionId, context: given }, (value) => (value.id === actionId ? startPluginAction : runChosen)(value.id, value.context ?? given));
    report("succeeded");
  } catch (error) {
    report("failed", errorText(error));
    tellActionFailed(actionId, error);
  }
}

let menuScreens = "[]";

function sendMenuScreens(): void {
  const shown = pluginScreens().flatMap(({ key, screen }) => (screen.menuBar ? [{ key, title: screen.title }] : []));
  if (JSON.stringify(shown) === menuScreens) return;
  menuScreens = JSON.stringify(shown);
  bridge.setMenuScreens(shown);
}

function runCommand(index: number): void {
  const entry = store.keymap!.commands[index];
  if (!entry) return;
  const command = entry.command;
  if (command.type !== "shell" && !isSearchCommand(command.command) && !isScreenAction(command.command)) closeScreen();
  const cwd = store.paneCwd(store.focusedPaneId());
  switch (command.type) {
    case "shell":
      bridge.runShell(command.command, activeContext());
      return;
    case "pane":
      void bridge.request("pane.split", { target_pane_id: store.focusedPaneId(), direction: "right", focus: true, cwd, command: command.command, overlay: true }).catch(() => undefined);
      return;
    case "popup": {
      const active = activeContext();
      const env: Record<string, string> = {};
      if (active.workspace_id) setEnv(env, "ACTIVE_WORKSPACE_ID", active.workspace_id);
      if (active.tab_id) setEnv(env, "ACTIVE_TAB_ID", active.tab_id);
      if (active.pane_id) setEnv(env, "ACTIVE_PANE_ID", active.pane_id);
      if (active.pane_cwd) setEnv(env, "ACTIVE_PANE_CWD", active.pane_cwd);
      void bridge.request("popup.open", { command: command.command, cwd, width: command.width, height: command.height, env }).catch(() => undefined);
      return;
    }
    case "plugin_action":
      void runPluginAction(command.command, invocationContext("keybinding"));
      return;
  }
}

function runBinding(prefixed: boolean, combos: Combo[]): boolean {
  const km = store.keymap!;
  for (const [action, bindings] of km.actions) {
    if (bindings.some((b) => matches(b, combos, prefixed))) {
      runAction(action);
      return true;
    }
  }
  for (const [action, list] of km.indexed) {
    const hit = list.find((x) => matches(x.binding, combos, prefixed));
    if (hit) {
      runIndexed(action, hit.index);
      return true;
    }
  }
  for (let i = 0; i < km.commands.length; i++) {
    if (km.commands[i]!.bindings.some((b: Binding) => matches(b, combos, prefixed))) {
      runCommand(i);
      return true;
    }
  }
  return false;
}

function remotePasteCombo() {
  if (!store.configPayload?.remote && !isFar(typingPaneId())) return null;
  const raw = String(store.config.keys.remote_image_paste ?? "").trim();
  return raw ? parseCombo(raw) : null;
}

async function pasteRemoteImage(paneId: string, fallback: () => void): Promise<void> {
  const image = await bridge.readClipboardImage();
  if (!image) {
    fallback();
    return;
  }
  try {
    await bridge.request("client.paste_image", { pane_id: paneId, extension: image.extension, data: image.data });
  } catch {
    fallback();
  }
}

function sendToFocused(data: string): void {
  const pane = typingPaneId();
  if (pane) bridge.notify("pane.write", { pane_id: pane, data });
}

function inTextInput(target: EventTarget | null): boolean {
  const el = innerTarget(target) as HTMLElement | null;
  if (!el) return false;
  if (el.closest(".xterm")) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable || el.classList.contains("hx-editor-area");
}

function writesText(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey) return false;
  if (inTextInput(event.target)) return true;
  if (!(event.target as HTMLElement | null)?.closest?.(".xterm")) return false;
  const layer = topLayer();
  return layer ? layer.kind === "popup" : store.mode === "terminal";
}

const EDIT_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Backspace", "Delete"]);

function editsText(event: KeyboardEvent): boolean {
  if (!EDIT_KEYS.has(event.key) || event.ctrlKey || (event.metaKey && event.altKey) || !inTextInput(event.target)) return false;
  return !!currentScreen() || !(event.target as HTMLElement).closest(".ag-composer");
}

function handleNavigateKey(event: KeyboardEvent, combos: Combo[]): void {
  const km = store.keymap!;
  const nav = (name: string) => (km.navigate.get(name) ?? []).some((b) => matches(b, combos, false));
  const list = store.teamWorkspaces();
  const key = event.key;
  if (key === "Escape") return setMode("terminal");
  if (key === "Enter") {
    const ws = list[store.navigateWorkspaceIndex];
    setMode("terminal");
    if (ws) void bridge.request("workspace.focus", { workspace_id: ws.workspace_id });
    return;
  }
  if (/^[1-9]$/.test(key)) {
    const ws = list[Number(key) - 1];
    setMode("terminal");
    if (ws) void bridge.request("workspace.focus", { workspace_id: ws.workspace_id });
    return;
  }
  if (nav("navigate_workspace_up")) {
    store.navigateWorkspaceIndex = Math.max(0, store.navigateWorkspaceIndex - 1);
    renderSidebar();
    return;
  }
  if (nav("navigate_workspace_down")) {
    store.navigateWorkspaceIndex = Math.min(list.length - 1, store.navigateWorkspaceIndex + 1);
    renderSidebar();
    return;
  }
  if (nav("navigate_pane_left") || key === "ArrowLeft") return runAction("focus_pane_left");
  if (nav("navigate_pane_right") || key === "ArrowRight") return runAction("focus_pane_right");
  if (nav("navigate_pane_up")) return runAction("focus_pane_up");
  if (nav("navigate_pane_down")) return runAction("focus_pane_down");
  if (key === "Tab") return runAction(event.shiftKey ? "cycle_pane_previous" : "cycle_pane_next");
  if ((km.actions.get("help") ?? []).some((b) => b.prefix && matchesCombo(b.combo, combos))) return runAction("help");
}

function handleResizeKey(event: KeyboardEvent): void {
  const map: Record<string, string> = { h: "left", ArrowLeft: "left", l: "right", ArrowRight: "right", j: "down", ArrowDown: "down", k: "up", ArrowUp: "up" };
  if (event.key === "Escape" || event.key === "Enter" || event.key === "q") return setMode("terminal");
  const direction = map[event.key];
  if (direction) void bridge.request("pane.resize", { pane_id: store.focusedPaneId(), direction }).catch(() => undefined);
}

function enterMode(mode: "navigate" | "resize" | "copy"): void {
  closeScreen();
  if (mode === "navigate") {
    store.navigateWorkspaceIndex = Math.max(0, store.teamWorkspaces().findIndex((w) => store.isViewWorkspace(w.workspace_id)));
    setMode("navigate");
    return;
  }
  if (mode === "resize") {
    setMode("resize");
    return;
  }
  const pane = typingPaneId();
  if (!pane) return;
  setMode("copy");
  const ok = enterCopyMode(pane, {
    status: (status) => {
      renderModeBar(status);
      updateAsciiInput();
    },
    copied: (text) => {
      bridge.writeClipboard(text);
      if (store.config.ui.toast.clipboard.enabled) showToast({ title: tr("window.copied"), position: store.config.ui.toast.clipboard.position, kind: "copy", durationMs: 1500 });
    },
    exit: () => {
      setMode("terminal");
      focusCurrentPane();
    },
  });
  if (!ok) setMode("terminal");
}

function findInPane(paneId: string): boolean {
  const renderer = renderers.get(paneId);
  if (!renderer?.find) return openTerminalFind(paneId);
  renderer.find();
  return true;
}

function copyCommandOutput(paneId: string): boolean {
  if (!terminals.has(paneId)) return false;
  const text = commandOutput(paneId);
  if (text) bridge.writeClipboard(text);
  showToast({ title: text ? tr("window.command_output_copied") : tr("window.theres_no_command_output_to_copy"), position: store.config.ui.toast.handler.position });
  return true;
}

const TERMINAL_KEYS: [Combo, (paneId: string) => boolean][] = [
  [parseCombo("cmd+f")!, findInPane],
  [parseCombo("cmd+a")!, selectAllTerminal],
  [parseCombo("cmd+alt+up")!, (paneId) => jumpToCommand(paneId, -1)],
  [parseCombo("cmd+alt+down")!, (paneId) => jumpToCommand(paneId, 1)],
  [parseCombo("cmd+alt+c")!, copyCommandOutput],
];

function runTerminalKey(paneId: string, combos: Combo[]): boolean {
  return TERMINAL_KEYS.find(([combo]) => matchesCombo(combo, combos))?.[1](paneId) ?? false;
}

const MENU_KEYS = ["cmd+c", "cmd+v", "cmd+x", "cmd+z", "cmd+shift+z", "cmd+n", "cmd+`", "cmd+q", "cmd+h", "cmd+alt+h", "cmd+,", "cmd+shift+,", "cmd+=", "cmd+plus", "cmd+shift+=", "cmd+-"].map((key) => parseCombo(key)!);

const LAYER_MENU_KEYS = ["cmd+n", "cmd+`", "cmd+c", "cmd+q", "cmd+h", "cmd+alt+h", "cmd+=", "cmd+plus", "cmd+shift+=", "cmd+-"].map((key) => parseCombo(key)!);

function belongsToMenu(combos: Combo[]): boolean {
  return MENU_KEYS.some((combo) => matchesCombo(combo, combos));
}

const SHIFT_TAP_MS = 350;
let shiftDownAt = 0;
let shiftTappedAt = 0;

function trackShift(event: KeyboardEvent): void {
  const alone = event.key === "Shift" && !event.metaKey && !event.ctrlKey && !event.altKey;
  if (!alone) shiftDownAt = shiftTappedAt = 0;
  else if (!event.repeat) shiftDownAt = event.timeStamp;
}

const COMMAND_HOLD_MS = 300;
const TEAM_NUMBER_KEY = osName === "macos" ? "Meta" : "Alt";
let commandTimer: ReturnType<typeof setTimeout> | undefined;

function trackCommand(event: KeyboardEvent): void {
  if (event.key === TEAM_NUMBER_KEY && event.repeat) return;
  releaseCommand();
  if (event.key === TEAM_NUMBER_KEY) commandTimer = setTimeout(() => document.body.classList.add("cmd-held"), COMMAND_HOLD_MS);
}

function releaseCommand(): void {
  clearTimeout(commandTimer);
  document.body.classList.remove("cmd-held");
}

function onShiftUp(event: KeyboardEvent): void {
  if (event.key !== "Shift" || shiftDownAt === 0) return;
  const tapped = event.timeStamp - shiftDownAt < SHIFT_TAP_MS;
  const twice = tapped && shiftTappedAt > 0 && shiftDownAt - shiftTappedAt < SHIFT_TAP_MS;
  shiftDownAt = 0;
  shiftTappedAt = tapped && !twice ? event.timeStamp : 0;
  const layer = topLayer();
  if (twice && store.keymap && store.snapshot && (!layer || layer.kind === "search")) openSearch();
}

function keyPlace(target: HTMLElement): KeyPlace {
  const terminal = target.closest(".xterm") !== null;
  const typing = inTextInput(target);
  const pane = popupPaneId() ?? typingPaneId();
  const chat = !terminal && (target.closest(".ag-composer") !== null || (!typing && !store.screen && !topLayer() && pane !== null && !terminals.has(pane)));
  const own = innerTarget(target);
  const field = own instanceof HTMLTextAreaElement || own instanceof HTMLInputElement ? own : null;
  const selected = terminal ? pane !== null && (terminals.get(pane)?.hasSelection() ?? false) : field ? field.selectionStart !== field.selectionEnd : window.getSelection()?.toString() !== "";
  return { terminal, typing, chat, selected };
}

const EDITOR_COMMANDS: [Combo, string][] = [
  [parseCombo("cmd+c")!, "copy"],
  [parseCombo("cmd+a")!, "select-all"],
  [parseCombo("cmd+z")!, "undo"],
  [parseCombo("cmd+shift+z")!, "redo"],
];

function runEditingKey(event: KeyboardEvent): boolean {
  const target = event.target as HTMLElement;
  const combos = eventCombos(event);
  if (target.closest(".xterm")) {
    const pane = popupPaneId() ?? typingPaneId();
    if (matchesCombo(EDITOR_COMMANDS[0]![0], combos)) {
      onCommand("copy");
      if (pane) terminals.get(pane)?.clearSelection();
      return true;
    }
    if (!matchesCombo(parseCombo("cmd+v")!, combos)) return false;
    bridge.paste();
    return true;
  }
  const command = focusedEditor() && EDITOR_COMMANDS.find(([combo]) => matchesCombo(combo, combos))?.[1];
  if (!command || (command === "copy" && !focusedEditor()!.selected())) return false;
  onCommand(command);
  return true;
}

function onKeyDown(event: KeyboardEvent): void {
  if (!store.keymap || !store.snapshot) return;
  trackShift(event);
  trackCommand(event);
  if (isModifierOnly(event)) return;
  if (!writesText(event)) readAsLatin(event);
  if (!event.isComposing && readAsCommand(event, () => keyPlace(event.target as HTMLElement), osName) && runEditingKey(event)) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (event.isComposing && inTextInput(event.target) && !(event.target as HTMLElement).closest(".ag-composer")) event.stopPropagation();
  if (event.isComposing || event.keyCode === 229) {
    const modal = store.mode !== "terminal" || (topLayer() && !inTextInput(event.target));
    if (!modal) return;
    suppressTerminalInput(400);
    const active = document.activeElement as HTMLElement | null;
    if (active && active.closest(".xterm")) {
      active.blur();
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) active.focus();
      });
    }
  }
  const combos = eventCombos(event);
  if (intercepting("key") && !event.isComposing && !(event.target as HTMLElement).closest?.(".ag-dialog-area") && intercepted("key", { event, keys: combos.map(formatCombo) }, () => false) === true) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  const km = store.keymap;
  const isPrefix = km.prefixes.some((p) => matchesCombo(p, combos));
  const consume = () => {
    event.preventDefault();
    event.stopPropagation();
  };

  if (event.key === "Escape" && (stopInspector() || cancelPaneDrag())) return consume();

  const layer = topLayer();
  if (layer) {
    if (layer.kind === "popup" && popupPaneId()) {
      const remotePaste = remotePasteCombo();
      if (remotePaste && matchesCombo(remotePaste, combos)) {
        consume();
        const popupPane = popupPaneId()!;
        void pasteRemoteImage(popupPane, () => bridge.notify("pane.write", { pane_id: popupPane, data: comboToBytes(remotePaste) }));
        return;
      }
      if (!inTextInput(event.target) && runTerminalKey(popupPaneId()!, combos)) {
        consume();
        return;
      }
      if (layer.handleKey(event)) consume();
      return;
    }
    if (layer.handleKey(event)) consume();
    else if (!inTextInput(event.target) && !LAYER_MENU_KEYS.some((combo) => matchesCombo(combo, combos))) consume();
    return;
  }

  const screen = currentScreen();
  if (screen?.capture?.(event)) {
    consume();
    return;
  }

  if (store.mode === "copy" && copyModeActive()) {
    if (copyModeKey(event)) consume();
    return;
  }
  if (store.mode === "prefix") {
    consume();
    setMode("terminal");
    if (event.key === "Escape") return;
    if (isPrefix) {
      sendToFocused(comboToBytes(km.prefixes[0]!));
      return;
    }
    runBinding(true, combos);
    return;
  }
  if (store.mode === "navigate") {
    consume();
    handleNavigateKey(event, combos);
    return;
  }
  if (store.mode === "resize") {
    consume();
    handleResizeKey(event);
    return;
  }

  if (isPrefix) {
    consume();
    setMode("prefix");
    return;
  }
  for (const host of hostKeys()) {
    if (matchesCombo(host.combo, combos) && runBinding(true, [host.prefixed])) {
      consume();
      return;
    }
  }
  if (editsText(event)) return;
  if (runBinding(false, combos)) {
    consume();
    return;
  }
  if (inTextInput(event.target)) return;
  if (screen) {
    if (screen.key(event) || (event.metaKey && !belongsToMenu(combos))) consume();
    return;
  }
  const focused = typingPaneId();
  const remotePaste = remotePasteCombo();
  if (focused && remotePaste && matchesCombo(remotePaste, combos)) {
    consume();
    void pasteRemoteImage(focused, () => bridge.notify("pane.write", { pane_id: focused, data: comboToBytes(remotePaste) }));
    return;
  }
  if (focused && runTerminalKey(focused, combos)) {
    consume();
    return;
  }
  const renderer = focused ? renderers.get(focused) : undefined;
  if (renderer?.handleKey && !(event.target as HTMLElement).closest?.(".xterm") && renderer.handleKey(event)) {
    consume();
    return;
  }
  if (event.metaKey && !belongsToMenu(combos)) consume();
}

function setConfig(payload: ConfigPayload): void {
  const themeChanged = !store.configPayload;
  store.setConfig(payload);
  themeConfigChanged();
  pluginConfigChanged();
  configureTabBarStatus();
  setTerminalScrollback(payload.config.advanced.scrollback_limit_bytes);
  const fontChanged = setTerminalFont(payload.config.ui);
  registerCommands();
  bridge.webviewKeys(webviewKeys());
  if (themeChanged || fontChanged) applyCellMetrics();
  render();
  if (fontChanged) requestAnimationFrame(() => {
    for (const renderer of renderers.values()) renderer.layout();
  });
}

const WEBVIEW_COMMANDS = ["handler.side.toggle", "handler.side.zoom", "handler.side.toggle-folder"];

function webviewKeys(): Combo[] {
  const km = store.keymap!;
  const bindings = [
    ...(km.indexed.get("switch_workspace") ?? []).map(({ binding }) => binding),
    ...[...km.actions].filter(([action]) => action === "toggle_side" || action.startsWith("side_")).flatMap(([, list]) => list),
    ...km.commands.filter(({ command }) => command.type === "plugin_action" && WEBVIEW_COMMANDS.includes(resolveActionId(command.command))).flatMap((entry) => entry.bindings),
  ];
  const direct = bindings.filter((binding) => !binding.prefix).map((binding) => binding.combo);
  const hosted = hostKeys().filter((host) => bindings.some((binding) => matches(binding, [host.prefixed], true))).map((host) => host.combo);
  return [...km.prefixes, ...direct, ...hosted];
}

function onWebviewKey(init: KeyboardEventInit): void {
  const event = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
  if (store.keymap?.prefixes.some((prefix) => matchesCombo(prefix, eventCombos(event)))) focusedBrowser()?.blur();
  document.body.dispatchEvent(event);
}

function onCommand(command: string): void {
  const editor = focusedBrowser();
  if (editor && command === "copy") return editor.copy();
  if (editor && command === "select-all") return editor.selectAll();
  if (editor && command === "find") return;
  const file = focusedEditor();
  if (file && command === "copy" && file.selected()) return bridge.writeClipboard(file.selected());
  if (file && command === "select-all") return file.selectAll();
  if (command === "undo") return file?.undo();
  if (command === "redo") return file?.redo();
  if (command === "new-tab") return newTab();
  if (command === "reopen-tab") return runAction("reopen_tab");
  if (command === "search") return openSearch();
  if (command === "conversation-search") return openSearch("chat");
  if (command === "schedules") return openSchedules();
  if (command === "inspect-parts") return toggleInspector();
  if (command === "copy") {
    const active = innerTarget(document.activeElement) as HTMLElement | null;
    if (active && inTextInput(active)) {
      const input = active as HTMLInputElement;
      const text = input.value?.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0) || window.getSelection()?.toString();
      if (text) {
        bridge.writeClipboard(text);
        return;
      }
    }
    const picked = window.getSelection();
    if (picked?.toString() && topLayer()?.element.contains(picked.anchorNode)) return bridge.writeClipboard(picked.toString());
    const pane = popupPaneId() ?? (store.screen ? null : typingPaneId());
    const text = pane ? renderers.get(pane)?.copySelection?.() : null;
    if (text) bridge.writeClipboard(text);
    else {
      const sel = window.getSelection()?.toString();
      if (sel) bridge.writeClipboard(sel);
    }
    return;
  }
  const screen = currentScreen();
  if (screen && command === "find") return screen.find?.();
  if (screen && command === "select-all" && !inTextInput(document.activeElement)) return;
  if (command === "select-all") {
    const active = document.activeElement as HTMLElement | null;
    if (active && inTextInput(active)) {
      document.execCommand("selectAll");
      return;
    }
    const pane = popupPaneId() ?? typingPaneId();
    if (pane) selectAllTerminal(pane);
    return;
  }
  if (command === "find") {
    const pane = popupPaneId() ?? typingPaneId();
    if (pane && (popupPaneId() || !hasModal())) findInPane(pane);
    return;
  }
  if (command.startsWith("screen:")) return togglePluginScreen(command.slice("screen:".length));
  if (command === "settings") return runAction("settings");
  if (command === "help") return runAction("help");
  if (command === "detach") return runAction("detach");
  if (command === "toggle-sidebar") return runAction("toggle_sidebar");
  if (command === "goto") return runAction("goto");
  if (command === "dashboard") return runAction("dashboard");
  if (command === "clone-session") return runAction("clone_session");
  if (command === "claude-usage") return void openUsage(host());
}

setActionHooks({
  openHelp,
  openSearch: showSearch,
  pluginAction: startPluginAction,
  actionFailed: tellActionFailed,
  openSettings,
  openGoto,
  openWorktree,
  enterMode,
  toggleSidebar,
  side: (action) => void runAppAction(`handler.side.${action}`, invocationContext("keybinding")),
  render,
  notificationTarget: () => notificationTarget,
  nextWaiting,
  sendToFocused,
});

function tellNotOpened(error: string): void {
  if (error) showToast({ title: tr("window.couldnt_open_the_file"), body: error, position: store.config.ui.toast.handler.position });
}

const linkActions = { has: hasAppAction, run: (actionId: string, context: Partial<InvocationContext>) => runAppAction(actionId, { ...invocationContext("link_click"), ...context }) };
setLinkActions(linkActions);

function clipboardToast(): void {
  if (store.config.ui.toast.clipboard.enabled) showToast({ title: tr("window.copied"), position: store.config.ui.toast.clipboard.position, kind: "copy", durationMs: 1500 });
}

setTerminalHooks({
  cursorReveal: (paneId) => {
    const exp = store.configPayload?.config.experimental;
    if (!exp?.reveal_hidden_cursor_for_cjk_ime) return { reveal: false, style: "block", blink: false };
    const pane = store.pane(paneId);
    const focused = paneId === typingPaneId();
    let allowed = true;
    if (exp.cjk_ime_agents.length > 0) {
      const agent = pane?.agent ? (IME_AGENT_ALIASES[pane.agent] ?? pane.agent) : null;
      allowed = agent !== null && exp.cjk_ime_agents.some((name) => (IME_AGENT_ALIASES[name] ?? name) === agent);
    }
    const shape = exp.cjk_ime_cursor_shape;
    const style = shape.includes("underline") ? "underline" : shape.includes("bar") ? "bar" : "block";
    return { reveal: focused && allowed, style, blink: !shape.startsWith("steady") };
  },
  copyOnSelect: () => store.config.ui.copy_on_select,
  drawnCursor: () => store.config.ui.host_cursor === "drawn",
  scrollLines: () => store.config.ui.mouse_scroll_lines,
  onCopied: clipboardToast,
  onProgramCopy: (text) => {
    bridge.writeClipboard(text);
    clipboardToast();
  },
  onLinkClick: openLink,
  onFileClick: (paneId, { path, line, column }) => {
    const uri = `${fileUrl(path)}${line ? `#L${line}${column ? `C${column}` : ""}` : ""}`;
    void activateLink(paneId, uri, linkActions, () => void bridgeOf(paneId).openPath(path, line, column).then(tellNotOpened, (error: Error) => tellNotOpened(error.message)));
  },
  onFilesDropped: (paneId) => {
    if (store.pane(paneId) && paneId !== popupPaneId() && paneId !== store.focusedPaneId()) void focusPane(paneId);
  },
  replyTarget: (paneId) => (popupPaneId() === paneId ? null : replyTarget(paneId)),
  onReply: (paneId, text) => void replyWith(paneId, text),
  onDropFailed: () => showToast({ title: tr("window.couldnt_read_the_dropped_file"), position: store.config.ui.toast.handler.position }),
  onDropRefused: () => showToast({ title: tr("window.dropped_name_not_typed"), body: tr("window.dropped_name_not_typed_why"), position: store.config.ui.toast.handler.position }),
  paneCwd: (paneId) => store.paneCwd(paneId),
  optionAsAlt: () => store.config.terminal.option_as_alt,
  passthroughRightClick: (event) => {
    const paneEl = (event.target as HTMLElement).closest<HTMLElement>(".pane");
    const paneId = paneEl?.dataset.paneId;
    if (!paneId) return false;
    if (isRightClickPassthrough(paneId)) return true;
    const modifier = store.config.ui.right_click_passthrough_modifier;
    if (!modifier) return false;
    const want = new Set(modifier.split("+"));
    const ok =
      (!want.has("ctrl") && !want.has("control") ? true : event.ctrlKey) &&
      (!want.has("alt") && !want.has("option") && !want.has("meta") ? true : event.altKey) &&
      (!want.has("cmd") && !want.has("command") && !want.has("super") ? true : event.metaKey);
    return ok;
  },
});

setHostApi({
  bridge,
  snapshot: () => store.snapshot,
  onSnapshot: (listener) => {
    snapshotListeners.add(listener);
    return () => snapshotListeners.delete(listener);
  },
  focusPane: (paneId) => focusPane(paneId),
  notify: (title, body) => deliver(title, body ?? null, null, "info"),
  readSelection: (paneId) => {
    const id = paneId ?? store.focusedPaneId();
    return id ? (renderers.get(id)?.copySelection?.() ?? null) : null;
  },
  cellSize: () => measureCell(),
  mountPane,
  mirrorTerminal,
});

initPaneMounts({
  place: (paneId) => (store.pane(paneId) ? rendererFor(paneId) : null),
  park: (element) => holder.append(element),
  changed: () => booted && renderSoon(),
  focusPane: (paneId) => void focusPane(paneId),
});
dressLayers({
  toast: (toast, props) => livePart("toast", String((toasts += 1)), toast, () => props),
  menu: (items) => menuItems(intercepted("menu", { items }, (value) => value.items) ?? items),
});

initLayers(layersEl, () => {
  if (hasModal()) topLayer()?.focus?.();
  else
    requestAnimationFrame(() => {
      if (hasModal()) return;
      const view = currentScreen()?.view;
      if (!view) focusCurrentPane();
      else if (!view.contains(document.activeElement) && !focusLeft(view)) view.focus();
    });
  updateAsciiInput();
});
initToasts(toastsEl);
initSearch({
  runCommand,
  menu: onCommand,
  pluginAction: (actionId) => {
    if (!isScreenAction(actionId)) closeScreen();
    void runPluginAction(actionId, invocationContext("menu"));
  },
});
initSidebar(sidebarEl, { openGlobalMenu, openWorktree, toggleSidebar, saveUi });
initTabBar(tabBarEl);
initTabPairs(render);
initLayouts(render);
initPartInspector();
initSafeMode();
setApprovalRoom((pane) => {
  const layer = topLayer();
  if (inspecting() || (layer && !layer.element.contains(pane)) || (store.screen !== null && !currentScreen()?.view.contains(pane))) return false;
  if (document.fullscreenElement && !document.fullscreenElement.contains(pane)) return false;
  return !pane.closest("[inert]") && !document.body.classList.contains("pane-dragging") && !pane.querySelector(":scope > .ag-viewer, :scope > .ag-lightbox:not([hidden])");
});
guardApprovals();
onPartsChanged((name) => booted && !name.startsWith("chat.") && name !== "toast" && renderSoon());
initNewVersion();
initBrowserView(document.getElementById("browser")!, {
  announce: (title, body) => (windowFocused || store.config.ui.toast.delivery === "off" ? deliver(title, body, null, "request") : bridge.systemNotification(title, body, null)),
  restoreFocus: focusCurrentPane,
});
onRequest((method, params, answer) => {
  if (params && (method === "pane.focus" || method === "tab.focus" || method === "workspace.focus")) focusAhead({ method, params }, answer);
});
initSeen();
initScreens({ render, restoreFocus: focusCurrentPane });
initDashboard(dashViewEl, { openUsage: () => onCommand("claude-usage"), render });
onWorkspaceKindsChanged(render);
initSettings(settingsViewEl, { renderSidebar });
initPluginScreens(document.getElementById("main")!);
initPlugins(() => {
  store.refreshKeymap();
  registerCommands();
  bridge.webviewKeys(webviewKeys());
  render();
});
onTabBarItemsChanged(renderTabBar);
onPluginScreensChanged(renderSidebar);
onPluginScreensChanged(sendMenuScreens);
onStatusesChanged(renderSidebar);
for (const chrome of [sidebarEl, tabBarEl]) {
  for (const type of ["click", "dblclick", "mousedown", "contextmenu", "dragstart"]) {
    chrome.addEventListener(
      type,
      (event) => {
        if (store.config.ui.mouse_capture) return;
        event.preventDefault();
        event.stopPropagation();
      },
      { capture: true },
    );
  }
}
initPanes(paneArea, holder, modeBarEl);

drawTitleBar();
bridge.onSoundPlay((url) => void new Audio(url).play().catch(() => undefined));
if (osName !== "macos") for (const type of ["mousedown", "click"] as const) window.addEventListener(type, (event) => event.ctrlKey && Object.defineProperty(event, "metaKey", { value: true }), true);
window.addEventListener("keydown", onKeyDown, true);
window.addEventListener("keyup", onShiftUp, true);
window.addEventListener("keyup", (event) => event.key === TEAM_NUMBER_KEY && releaseCommand(), true);
window.addEventListener("blur", releaseCommand);
window.addEventListener("mousedown", () => (shiftDownAt = shiftTappedAt = 0), true);
bridge.onWebviewKey(onWebviewKey);
window.addEventListener("handler:run-command", (event) => runCommand((event as CustomEvent<number>).detail));
window.addEventListener(
  "paste",
  (event) => {
    if ((!store.configPayload?.remote && !isFar(typingPaneId())) || inTextInput(event.target)) return;
    const data = event.clipboardData;
    if (!data || data.getData("text/plain") !== "") return;
    if (![...data.items].some((item) => item.type.startsWith("image/"))) return;
    const pane = popupPaneId() ?? typingPaneId();
    if (!pane) return;
    event.preventDefault();
    event.stopPropagation();
    void pasteRemoteImage(pane, () => undefined);
  },
  true,
);
window.addEventListener("resize", () => {
  renderMobile();
  renderSidebar();
});
bridge.onCommand(onCommand);
bridge.onConfig(setConfig);
bridge.onEvent(handleEvent);
bridge.onNotificationClick((paneId) => void goToWaiting(paneId));

function takeLead(): void {
  if (!booted) return;
  if (!leads()) {
    store.followDaemon = false;
    return;
  }
  if (store.followDaemon) return;
  store.followDaemon = true;
  updateDockBadge();
  const { view, snapshot } = store;
  if (!view || !snapshot || (view.workspaceId === snapshot.focused_workspace_id && view.tabId === snapshot.focused_tab_id)) return;
  const paneId = store.layout(view.tabId)?.focused_pane_id;
  if (!paneId) return;
  const params = { pane_id: paneId };
  focusAhead({ method: "pane.focus", params }, window.handler.request("pane.focus", params));
}

bridge.onWindows((state) => {
  setWindows(state);
  takeLead();
  tellShownPanes();
});
bridge.onShowTab((tabId) => void bridge.request("tab.focus", { tab_id: tabId }).catch(() => undefined));
bridge.onWindowFocus((focused) => {
  windowFocused = focused;
  updateAsciiInput();
  if (focused && !store.screen && store.config.ui.redraw_on_focus_gained) renderPanes(true);
});
bridge.onDisconnect(() => {
  document.body.classList.add("disconnected");
  registeredCommands = "";
  if (popupPaneId()) closeAllLayers();
  exitCopyMode();
});
bridge.onReconnect(() => {
  if (!booted) return location.reload();
  void (async () => {
    const state = (await bridge.attach()) as unknown as ClientState;
    toldShown = null;
    tellSafeMode();
    applyState(state);
    void loadMade();
    void syncPlugins();
    registerCommands();
    for (const renderer of renderers.values()) renderer.reconnect?.();
    document.body.classList.remove("disconnected");
  })().catch((error: Error) => console.error(`reconnect: ${error.message}`));
});

let booted = false;
let refreshingGit = false;

async function refreshGit(): Promise<void> {
  if (!store.snapshot || refreshingGit || !isSeen()) return;
  refreshingGit = true;
  try {
    let changed = false;
    const read = await Promise.all(
      store.snapshot.workspaces.map(async (ws) => {
        const cwd = store.workspaceCwd(ws.workspace_id);
        return cwd ? [{ ws, info: await bridge.gitInfo(cwd) }] : [];
      }),
    );
    for (const { ws, info } of read.flat()) {
      if (JSON.stringify(info ?? null) === JSON.stringify(store.git.get(ws.workspace_id) ?? null)) continue;
      changed = true;
      if (info) store.git.set(ws.workspace_id, info);
      else store.git.delete(ws.workspace_id);
    }
    if (changed) renderSidebar();
    await refreshPaneGit();
  } finally {
    refreshingGit = false;
  }
}

async function boot(): Promise<void> {
  const payload = await bridge.getConfig();
  store.setConfig(payload);
  setTerminalScrollback(payload.config.advanced.scrollback_limit_bytes);
  setTerminalFont(payload.config.ui);
  applyCellMetrics();
  configureTabBarStatus();
  const state = (await bridge.attach()) as unknown as ClientState;
  await Promise.all([syncPlugins(), initThemes({ fontChanged: themeFontChanged, render })]);
  registerCommands();
  if (store.config.ui.sidebar_start_collapsed) state.ui_state = { ...state.ui_state, sidebar_collapsed: true };
  for (const pane of state.snapshot.panes) lastStatus.set(pane.pane_id, pane.agent_status);
  const place = JSON.parse(prefs.getItem(PLACE_KEY) ?? "null") as WindowPlace | null;
  if (place?.workspaceId && place.tabId && state.snapshot.tabs.some((tab) => tab.tab_id === place.tabId)) store.view = { workspaceId: place.workspaceId, tabId: place.tabId };
  store.followDaemon = false;
  applyState(state);
  onPluginWorkChanged(() => {
    checkPluginWaiting();
    render();
  });
  void loadMade();
  document.body.dataset.mode = "terminal";
  const kind = kindOf(store.focusedWorkspace());
  if (kind?.restored) kind.restored();
  else if (place?.screen?.startsWith("plugin:")) openPluginScreen(place.screen.slice("plugin:".length));
  else if (place?.screen) openScreen(place.screen as ScreenName);
  booted = true;
  toldAlive();
  takeLead();
  keepPlace();
  if (new URLSearchParams(location.search).get("new") === "1") newTab();
  if (payload.onboarding && leads()) void offerHerdrImport(openOnboarding);
  const git = refreshGit();
  setInterval(() => void refreshGit(), 5000);
  onSeen(() => {
    tellShownPanes();
    void refreshGit();
  });
  return git;
}

Object.assign(window, {
  __handlerDebug: {
    palette: () => store.palette,
    themeName: () => store.themeName,
    view: () => store.view,
    mode: () => store.mode,
    keymapDiagnostics: () => store.keymap?.diagnostics ?? [],
    configDiagnostics: () => store.configPayload?.diagnostics ?? [],
    cursor: (paneId: string) => {
      const term = terminals.get(paneId) as unknown as { _core?: { coreService?: { isCursorHidden?: boolean } }; options: { cursorStyle?: string; cursorBlink?: boolean }; buffer: { active: { viewportY: number; baseY: number } } } | undefined;
      if (!term) return null;
      return { hidden: term._core?.coreService?.isCursorHidden ?? null, style: term.options.cursorStyle, blink: term.options.cursorBlink, viewportY: term.buffer.active.viewportY, baseY: term.buffer.active.baseY };
    },
    selection: (paneId: string) => renderers.get(paneId)?.copySelection?.() ?? null,
    popupPane: () => popupPaneId(),
    commandIds: () => commandIds(),
    configRemote: () => store.configPayload?.remote ?? null,
    fontSize: (paneId: string) => terminals.get(paneId)?.options.fontSize ?? null,
    textColor: (paneId: string) => terminals.get(paneId)?.options.theme?.foreground ?? null,
    terminalColors: (paneId: string) => terminals.get(paneId)?.options.theme ?? null,
    bufferInfo: (paneId: string) => {
      const term = terminals.get(paneId);
      if (!term) return null;
      const b = term.buffer.active;
      return { type: b.type, length: b.length, baseY: b.baseY, viewportY: b.viewportY, rows: term.rows, cols: term.cols, scrollback: term.options.scrollback, first: b.getLine(0)?.translateToString(true), last: b.getLine(b.length - 1)?.translateToString(true) };
    },
    screenText: (paneId: string) => {
      const term = terminals.get(paneId);
      if (!term) return null;
      const buffer = term.buffer.active;
      const lines: string[] = [];
      for (let i = 0; i < term.rows; i++) lines.push(buffer.getLine(buffer.viewportY + i)?.translateToString(true) ?? "");
      return lines.join("\n").trimEnd();
    },
    mouseMode: (paneId: string) => terminals.get(paneId)?.modes.mouseTrackingMode ?? null,
    write: (args: { paneId: string; data: string }) => {
      terminals.get(args.paneId)?.write(args.data);
      return true;
    },
    asciiWanted: () => asciiWanted,
  },
});

const handover = createHandover(render);
const started = boot();
const ready = started.then(() => handover);
Object.assign(window, { __handlerHandover: ready });
