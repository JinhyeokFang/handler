import { folderOf, lastPart } from "@handler/shared/talk/home";
import { agentDisplayName } from "@handler/shared/agent-names";
import { defaultAgent, loadAgents } from "./agents.js";
import { bridgeOf } from "./far-panes.js";
import { AGENT_UI_METHODS } from "./panes/agent/constants.js";
import { tr } from "@handler/shared/i18n";
import type { PluginDashboard, PluginDashboardPage, PluginDashboardPageView, PluginScreen, PluginTeamButton, PluginTeamWork } from "@handler/shared/plugin-api";
import { absTime, emptyText, errorText, relTime, shortenHome, usageBar } from "./kit/call.js";
import { isMarkdownPath } from "./kit/render.js";
import { focusPane } from "./actions.js";
import { bridge } from "./bridge.js";
import { loadStayAwake, stayAwakeSwitch } from "./dashboard-awake.js";
import { cleanupModel, cleanupSection } from "./dashboard-cleanup.js";
import { createMediaPage } from "./dashboard-media.js";
import { ago, buildHeld, buildIdle, buildNeeds, buildTeams, STATUS_LABEL, waited, type Activity, type HeldRow, type MemberRow, type NeedRow, type TeamBlock } from "./dashboard-model.js";
import { needsModel, needsSection, skipNeed, toggleNeed } from "./dashboard-needs.js";
import "./dashboard.css";
import { holdReason, initHolds, isHeld, isSkipped, release, toggleHold } from "./holds.js";
import { ICONS, iconElement, statusElement } from "./icons.js";
import { confirmDialog, contextMenu, h, showToast, type MenuItem } from "./layers.js";
import { madeLine, onMade, refreshMade, type MadeItem } from "./made.js";
import { safeMarkdown } from "./panes/agent/sanitize.js";
import { extension, OPENED_OUTSIDE, openFileViewer, VIEWED } from "./panes/agent/viewer.js";
import { on, patch } from "./patch.js";
import { onPartsChanged, part, steadyPart } from "./parts.js";
import { MIDDLE_ORDER } from "@handler/shared/plugin-api";
import { brokenPart, guarded, hostFor, isEarly, menuItems, onDashboardPagesChanged, onPluginScreensChanged, pluginDashboardPages, pluginScreens, pluginTeamButtons, pluginTeams, pluginTeamWork, pluginWaitings, refreshPluginTeams, reportPluginError } from "./plugin-host.js";
import { dashboardOpened, groupNow, groupOfScreen, onDashboardKey, openLastOfDashboard, openPluginScreen } from "./plugin-screens.js";
import { SectionPlace } from "./plugin-sections.js";
import { openSayDialog } from "./say.js";
import { dismissScreen, openScreen, registerScreen } from "./screens.js";
import { isSeen, onSeen } from "./seen.js";
import { store } from "./store.js";
import { openTaskDialog } from "./task.js";

const BOARD_MS = 3000;
const LIMIT_LABELS: Record<string, string> = { five_hour: tr("usage.session_5_hours"), seven_day: tr("usage.week_all_models") };
const USAGE_MS = 30000;
const USAGE_STALE_SECONDS = 120;
const USAGE_REFRESH_MS = 120000;

interface Usage {
  primary: { age_seconds: number; windows: { key: string; label: string; used: number; resets_at: number; right: string | null; empty_at?: number | null }[] } | null;
}

interface AgentLimits {
  agent: string;
  paneId: string;
  windows: [string, { used_percentage: number; resets_at: number }][];
}

interface OpenFile {
  path: string;
  body: HTMLElement;
}

interface Tab {
  key: string;
  label: string;
  button: HTMLElement;
  here?(): boolean;
}

interface Page extends Tab {
  element: HTMLElement;
  load(): Promise<void>;
  dispose?(): void;
}

type Hooks = {
  openUsage(): void;
  render(): void;
};

const parts: Omit<PluginDashboard, "reveal" | "showPage"> = {
  row: (key, className, run, ...children) => row(key, className, run, ...children.map((child) => child || null)),
  showPanel: (title, path, body) => showPanel(path, body, title),
  showFile: (path) => void showFile(path),
  closePanel: () => closeFile(),
  openPath: () => openFile?.path ?? null,
};

let hooks: Hooks;
let view: HTMLElement;
let updated: HTMLElement;
let scroller: HTMLElement;
let filePanel: HTMLElement;
const sections = new Map<string, { element: HTMLElement; signature: string }>();
let activity: Activity | null = null;
let readError: string | null = null;
let usage: Usage | null = null;
let usageAt = 0;
let usesClaude = true;
let limits: AgentLimits[] = [];
let usageRefreshAt = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let generation = 0;
let selectedKey: string | null = null;
let openFile: OpenFile | null = null;
let tabs: Tab[] = [];
let nowPage: Page;
let mediaPage: Page;
let tabLine: HTMLElement;
const pluginPages = new Map<PluginDashboardPage, Page>();
const screenTabs = new Map<PluginScreen, Tab>();
let page: Page;
let topPlugins: SectionPlace;
let plugins: SectionPlace;

export function initDashboard(element: HTMLElement, value: Hooks): void {
  view = element;
  hooks = value;
  registerScreen("dashboard", { view, render: renderDashboard, opened, closed, key: dashboardKey });
  updated = h("span", { class: "dash-updated" });
  const close = h("button", { class: "icon-button", title: tr("dashboard.close_esc") }, iconElement(ICONS.close));
  close.addEventListener("click", () => dismissScreen());
  scroller = h("div", { class: "dash-scroll" });
  filePanel = h("aside", { class: "dash-file hidden" });
  initHolds(() => hooks.render());
  const placed = (early: boolean) =>
    new SectionPlace("dashboard", () => store.screen === "dashboard" && page === nowPage && isSeen(), { holds: ({ section }) => isEarly(section.order) === early, dashboard: parts, reveal: openDashboard, showPage: showPluginPage });
  topPlugins = placed(true);
  plugins = placed(false);
  const side = h("div", { class: "dash-side" }, topPlugins.element, section("usage"), section("limits"), plugins.element);
  const main = h("div", { class: "dash-main" }, section("teams"), section("idle"), section("held"));
  const now = h("div", { class: "dash-page" }, section("needs"), h("div", { class: "dash-columns" }, main, side));
  const media = createMediaPage((path, body) => showPanel(path, body), (paneId) => void focusPane(paneId));
  tabLine = h("nav", { class: "dash-tabs" });
  nowPage = pageOf({ key: "now", label: tr("dashboard.now"), element: now, load: async () => undefined });
  mediaPage = pageOf({ key: "library", label: tr("dashboard.library"), ...media });
  page = nowPage;
  arrangeTabs();
  onDashboardPagesChanged(arrangeTabs);
  onPluginScreensChanged(arrangeTabs);
  onDashboardKey((key, event) => tabKey(event, tabs.find((tab) => tab.key === key)));
  showPage(nowPage);
  view.append(h("header", { class: "dash-header" }, h("h1", { dataset: { word: "dashboard.dashboard" } }, tr("dashboard.dashboard")), tabLine, updated, stayAwakeSwitch(), close), h("div", { class: "dash-body" }, scroller, filePanel));
  onMade(() => renderDashboard());
  onPartsChanged((name) => {
    if (name !== "dashboard.team") return;
    sections.get("teams")!.signature = "";
    renderDashboard();
  });
  onSeen(() => {
    if (store.screen === "dashboard") startPolling();
  });
}

function withButton<Item extends Omit<Tab, "button">>(item: Item): Item & Tab {
  const made = { ...item, button: h("button", { class: "dash-tab" }, item.label) };
  made.button.addEventListener("click", () => openTab(made));
  return made;
}

const pageOf = (item: Omit<Page, "button">): Page => withButton(item);

const isPage = (tab: Tab): tab is Page => "element" in tab;

export function dashboardHead(key: string, again?: () => void): HTMLElement[] {
  const buttons = shownTabs().map((tab, index) => {
    const active = tab.key === key;
    const button = h("button", { class: `dash-tab${active ? " active" : ""}`, type: "button", tabindex: "-1", title: `${tab.label} (${index + 1})`, "aria-current": active ? "page" : null, dataset: { key: tab.key } }, tab.label);
    on(button, "click", () => (active && again ? again() : openTab(tab)));
    return button;
  });
  return [h("h1", { dataset: { word: "dashboard.dashboard" } }, tr("dashboard.dashboard")), h("nav", { class: "dash-tabs", dataset: { key: "tabs" } }, ...buttons)];
}

function openTab(tab: Tab | undefined): void {
  if (!tab) return;
  if (!isPage(tab)) return openPluginScreen(tab.key);
  const here = store.screen === "dashboard";
  showPage(tab, here);
  if (!here) openScreen("dashboard");
}

function pluginPage(pluginId: string, value: PluginDashboardPage): Page {
  const element = h("div", { class: "dash-plugin-page" });
  const own = hostFor(pluginId);
  let view: PluginDashboardPageView | null = null;
  const made = () => {
    if (view) return view;
    try {
      view = guarded(pluginId, value.create({ host: own.host, dashboard: parts }));
    } catch (error) {
      own.release();
      reportPluginError(pluginId, `dashboard page ${value.id}`, error);
      view = { element: brokenPart(tr("plugins.couldnt_be_shown_because_of_a")) };
    }
    element.replaceChildren(view.element);
    return view;
  };
  return pageOf({ key: `${pluginId}/page/${value.id}`, label: value.title, element, load: async () => made().opened?.(), here: () => guarded(pluginId, value).here?.() !== false, dispose: () => {
    view?.dispose?.();
    own.release();
  } });
}

function arrangeTabs(): void {
  const entries = pluginDashboardPages();
  const wanted = new Set(entries.map(({ value }) => value));
  for (const [value, old] of [...pluginPages]) {
    if (wanted.has(value)) continue;
    pluginPages.delete(value);
    old.dispose?.();
  }
  for (const { pluginId, value } of entries) if (!pluginPages.has(value)) pluginPages.set(value, pluginPage(pluginId, value));
  const screens = pluginScreens().filter(({ key }) => groupOfScreen(key) === "dashboard");
  for (const screen of [...screenTabs.keys()]) if (!screens.some((entry) => entry.screen === screen)) screenTabs.delete(screen);
  for (const { key, screen } of screens) if (!screenTabs.has(screen)) screenTabs.set(screen, withButton({ key, label: screen.title }));
  const added = [...entries.map(({ value }) => ({ order: value.order ?? MIDDLE_ORDER, tab: pluginPages.get(value)! as Tab })), ...screens.map(({ screen, order }) => ({ order, tab: screenTabs.get(screen)! }))].sort((a, b) => a.order - b.order);
  const some = (early: boolean) => added.flatMap(({ order, tab }) => (isEarly(order) === early ? [tab] : []));
  tabs = [nowPage, ...some(true), mediaPage, ...some(false)];
  tabLine.replaceChildren(...tabs.map((tab) => tab.button));
  const pages = tabs.filter(isPage);
  scroller.replaceChildren(...pages.map((item) => item.element));
  if (store.configPayload) paintTabs();
  if (!pages.includes(page)) showPage(nowPage);
  else for (const item of pages) item.element.classList.toggle("hidden", item !== page);
}

const shownTabs = () => tabs.filter((tab) => tab.here?.() ?? true);

function paintTabs(): void {
  const shown = shownTabs();
  for (const tab of tabs) {
    tab.button.classList.toggle("hidden", !shown.includes(tab));
    tab.button.title = `${tab.label} (${shown.indexOf(tab) + 1})`;
  }
}

function showPluginPage(pluginId: string, id: string): void {
  const found = pluginDashboardPages().find((entry) => entry.pluginId === pluginId && entry.value.id === id);
  if (found) showPage(pluginPages.get(found.value)!);
}

function showPage(next: Page, load = true): void {
  page = next;
  for (const tab of tabs) {
    if (isPage(tab)) tab.element.classList.toggle("hidden", tab !== next);
    tab.button.classList.toggle("active", tab === next);
  }
  for (const place of [topPlugins, plugins]) place.setShown(store.screen === "dashboard" && page === nowPage);
  scroller.scrollTop = 0;
  closeFile();
  if (load) void page.load();
}

function section(name: string): HTMLElement {
  const element = h("section", { class: `dash-section dash-${name}` });
  sections.set(name, { element, signature: "" });
  return element;
}

function needsNow(value: Activity | null): NeedRow[] {
  return store.snapshot ? buildNeeds(store.snapshot, value, isHeld, isSkipped, pluginWaitings()) : [];
}

export function waitingCount(): number {
  return needsNow(null).length;
}

export function waitingRows(): { key: string; paneId: string; uuid: string | null; text: string }[] {
  return needsNow(null).flatMap(({ key, paneId, where, text, ask }) => (paneId ? [{ key, paneId, uuid: ask?.uuid ?? null, text: `${where} · ${text}` }] : []));
}

function opened(): void {
  dashboardOpened();
  selectedKey = null;
  paintSelection(false);
  for (const place of [topPlugins, plugins]) place.setShown(page === nowPage);
  startPolling();
  void page.load();
}

export function toggleDashboard(): void {
  if (store.screen === "dashboard" && page === nowPage) dismissScreen();
  else if (groupNow() === "dashboard" || waitingCount() > 0) openTab(nowPage);
  else openLastOfDashboard();
}

export function openDashboard(section?: string): void {
  openScreen("dashboard");
  if (!section) return;
  showPage(nowPage);
  (topPlugins.frameOf(section) ?? plugins.frameOf(section))?.scrollIntoView({ block: "nearest" });
}

function closed(): void {
  for (const place of [topPlugins, plugins]) place.setShown(false);
  stopPolling();
  closeFile();
}

function stopPolling(): void {
  generation += 1;
  if (timer) clearTimeout(timer);
  timer = null;
}

function startPolling(): void {
  stopPolling();
  if (!isSeen()) return;
  const mine = generation;
  const tick = async () => {
    refreshMade();
    await Promise.all([loadActivity(), loadUsage(), loadStayAwake()]);
    if (mine !== generation) return;
    renderDashboard();
    timer = setTimeout(() => void tick(), BOARD_MS);
  };
  void tick();
}

async function readActivity(): Promise<string | null> {
  try {
    activity = ((await bridge.request("ext.pane.activity")) as unknown as { panes: Activity }).panes;
    return null;
  } catch (error) {
    return tr("dashboard.couldnt_read_pane_activity", { error: errorText(error) });
  }
}

async function loadActivity(): Promise<void> {
  const errors = await Promise.all([readActivity(), refreshPluginTeams()]);
  readError = errors.find((error) => error !== null) ?? null;
}

async function readUsage(refresh: boolean): Promise<Usage> {
  return (await bridge.request("ext.usage.claude", { refresh })) as unknown as Usage;
}

async function readLimits(): Promise<AgentLimits[]> {
  const panes = (store.snapshot?.panes ?? []).filter((pane) => pane.kind === "agent" && pane.agent && pane.agent !== "claude");
  const found = new Map<string, AgentLimits>();
  await Promise.all(
    panes.map(async ({ pane_id: paneId, agent }) => {
      const { windows = {} } = (await bridgeOf(paneId).request(AGENT_UI_METHODS.rateLimits, { pane_id: paneId }).catch(() => ({}))) as { windows?: Record<string, { used_percentage: number; resets_at: number }> };
      const shown = Object.entries(windows).filter(([key]) => LIMIT_LABELS[key]);
      if (shown.length > 0 && !found.has(agent!)) found.set(agent!, { agent: agent!, paneId, windows: shown });
    }),
  );
  return [...found.values()].sort((a, b) => agentDisplayName(a.agent).localeCompare(agentDisplayName(b.agent)));
}

async function loadUsage(): Promise<void> {
  if (Date.now() - usageAt < USAGE_MS) return;
  usageAt = Date.now();
  limits = await readLimits();
  try {
    usesClaude = (await loadAgents(null)).some(({ agent, view }) => agent === "claude" && view !== "missing");
    usage = await readUsage(false);
  } catch {
    return;
  }
  if (usage.primary && usage.primary.age_seconds <= USAGE_STALE_SECONDS) return;
  if (Date.now() - usageRefreshAt < USAGE_REFRESH_MS) return;
  usageRefreshAt = Date.now();
  void readUsage(true)
    .then((fresh) => {
      usage = fresh;
      renderDashboard();
    })
    .catch(() => undefined);
}

function fill(name: string, model: unknown, build: () => (Node | null)[]): void {
  const entry = sections.get(name)!;
  const signature = JSON.stringify(model, (key, value: unknown) => ((key === "at" || key === "since") && typeof value === "number" ? ago(value, Date.now()) : value));
  if (signature === entry.signature) return;
  entry.signature = signature;
  patch(entry.element, build());
}

function heading(title: string, note: string | null = null): HTMLElement {
  return h("h2", { class: "dash-heading" }, h("span", {}, title), note ? h("span", { class: "dash-note" }, note) : null);
}

function row(key: string, className: string, run: () => void, ...children: (Node | string | null)[]): HTMLElement {
  const element = h("button", { class: `dash-row ${className}`, type: "button", tabindex: "-1", dataset: { key } }, ...children);
  on(element, "click", () => {
    selectedKey = key;
    run();
  });
  return element;
}

function goTo(paneId: string | null, workspaceId: string): void {
  if (paneId) void focusPane(paneId);
  else void bridge.request("workspace.focus", { workspace_id: workspaceId }).catch(() => undefined);
}

function showTasks(paneId: string): void {
  void focusPane(paneId)
    .then(() => bridge.request("side.open", { pane_id: paneId, view: "tasks" }))
    .catch(() => undefined);
}

function tasksText(paneId: string, text: string): HTMLElement {
  const element = h("span", { class: "dash-text dash-tasks", title: tr("dashboard.click_to_see_tasks_in_the", { text }) }, text);
  on(element, "click", (event) => {
    event.stopPropagation();
    showTasks(paneId);
  });
  return element;
}

function resultLink(path: string): HTMLElement {
  const element = h("span", { class: "dash-link", title: shortenHome(path) }, tr("dashboard.view_result"));
  on(element, "click", (event) => {
    event.stopPropagation();
    void showFile(path);
  });
  return element;
}

function openMade({ kind, target }: MadeItem): void {
  if (kind !== "file") return bridge.openExternal(target);
  if (isMarkdownPath(target)) return void showFile(target);
  if (VIEWED.has(extension(target))) return showViewer(target);
  if (!OPENED_OUTSIDE.has(extension(target))) return void showFile(target);
  void bridge.openPath(target, null, null).then((error) => {
    if (error) showToast({ title: tr("dashboard.couldnt_open_the_file"), body: error, position: store.config.ui.toast.handler.position });
  });
}

function madeRow(paneId: string | null, now: number, result: string | null = null): HTMLElement | null {
  const { items, more } = madeLine(paneId, now, result);
  if (items.length === 0) return null;
  const links = items.map((item) => {
    const link = h("button", { class: "dash-link", type: "button", tabindex: "-1", title: item.about, dataset: { key: item.target } }, iconElement(item.kind === "screen" ? ICONS.globe : item.kind === "pull" ? ICONS.branch : ICONS.file), h("span", {}, item.label));
    on(link, "click", () => openMade(item));
    return link;
  });
  const rest = more > 0 ? h("button", { class: "dash-link dash-made-more", type: "button", tabindex: "-1", dataset: { key: "more" } }, tr("dashboard.more", { more })) : null;
  if (rest) on(rest, "click", () => showTasks(paneId!));
  return h("div", { class: "dash-made", dataset: { key: `made:${paneId}` } }, ...links, rest);
}

function memberRow(member: MemberRow, now: number, team: string | null = null): HTMLElement {
  const label = member.warning ?? STATUS_LABEL[member.status];
  const element = row(
    member.key,
    `dash-member${member.warning ? " warning" : ""}${team === null ? "" : " dash-solo"}`,
    () => goTo(member.paneId, member.workspaceId),
    statusElement(member.status, store.config.ui.status_indicators),
    h("span", { class: "dash-member-tab", title: member.tab }, team ?? (/^\d+$/.test(member.tab) ? agentDisplayName(store.pane(member.paneId)?.agent) : member.tab)),
    member.background && member.paneId ? tasksText(member.paneId, member.text) : h("span", { class: "dash-text", title: member.text }, member.text),
    member.file ? resultLink(member.file) : null,
    h("span", { class: `dash-member-state status-text-${member.warning ? "warning" : member.status}` }, label),
    h("span", { class: "dash-time" }, member.since ? waited(member.since, now) : ago(member.at, now)),
  );
  const paneId = member.paneId;
  if (paneId) {
    on(element, "contextmenu", (event) => {
      event.preventDefault();
      const { file, menu } = member;
      const items: MenuItem[] = [{ label: tr("dashboard.send_a_message"), action: () => openSayDialog([paneId]) }, { label: tr("dashboard.hold"), action: () => toggleHold(paneId) }];
      if (file) items.unshift({ label: tr("dashboard.view_result"), action: () => void showFile(file) });
      contextMenu(event.clientX, event.clientY, [...items, ...menuItems(menu)]);
    });
  }
  return element;
}

function heldRow(held: HeldRow): HTMLElement {
  const open = row(`held:${held.paneId}`, "dash-held", () => void focusPane(held.paneId), statusElement(held.status, store.config.ui.status_indicators), h("span", { class: "dash-need-where", title: held.where }, held.where), h("span", { class: "dash-text", title: held.reason ?? "" }, held.reason ?? ""));
  const off = h("button", { class: "dash-button", type: "button", tabindex: "-1" }, tr("dashboard.remove_from_hold"));
  on(off, "click", () => release(held.paneId));
  return h("div", { class: "dash-idle-line", dataset: { key: `line:${held.paneId}` } }, open, off);
}

function workRow(work: PluginTeamWork, workspaceId: string): HTMLElement {
  return row(
    `work:${work.id}`,
    "dash-work",
    () => (work.paneId ? showTasks(work.paneId) : goTo(null, workspaceId)),
    h("span", { class: "dash-work-title", title: work.title }, work.title),
    h("span", { class: "dash-work-line" }, work.line),
  );
}

function teamButton({ text, click }: PluginTeamButton): HTMLElement {
  const button = h("button", { class: "dash-button", type: "button", tabindex: "-1" }, text);
  on(button, "click", click);
  return button;
}

function teamCard(team: TeamBlock, works: PluginTeamWork[], buttons: PluginTeamButton[], now: number): HTMLElement {
  const counts = [team.blocked ? tr("dashboard.needs_approval_2", { blocked: team.blocked }) : "", team.warnings ? tr("dashboard.panes_to_check", { warnings: team.warnings }) : "", team.working ? tr("dashboard.working_2", { working: team.working }) : ""].filter(Boolean).join(" · ");
  const solo = team.rows.length === 1 && works.length === 0 && buttons.length === 0;
  const title = solo ? null : h("h3", { class: "dash-card-title" }, h("span", {}, team.label), h("span", { class: "dash-note" }, counts, ...buttons.map(teamButton)));
  const card = h("div", { class: "dash-card", dataset: { key: `team:${team.workspaceId}` } }, title, ...works.map((work) => workRow(work, team.workspaceId)), ...team.rows.flatMap((member) => [memberRow(member, now, solo ? team.label : null), madeRow(member.paneId, now, member.file)]));
  return part("dashboard.team", team.workspaceId, card, () => ({ workspaceId: team.workspaceId, title: team.label }));
}

export function showDashboardPart(): void {
  steadyPart("dashboard", "", view, () => ({ waiting: waitingRows().map(({ key, paneId, text }) => ({ key, paneId, text })) }), true);
}

function teamsHeading(any: boolean): HTMLElement {
  const action = h("button", { class: "dash-button", type: "button", tabindex: "-1", dataset: { key: any ? "say" : "task" } }, any ? tr("dashboard.send_a_message_to_several_sessions") : `${tr("window.new_agent_task", { agent: agentDisplayName(defaultAgent()) })}…`);
  on(action, "click", () => (any ? openSayDialog() : openTaskDialog({ placement: "tab" })));
  return h("h2", { class: "dash-heading" }, h("span", {}, tr("dashboard.workspaces")), h("span", { class: "dash-heading-actions" }, action));
}

function usageBody(): Node[] {
  if (!usage?.primary) return [h("p", { class: "dash-empty" }, usage ? tr("dashboard.usage_appears_after_claude_answers") : tr("dashboard.loading"))];
  const bars = usage.primary.windows.map((limit) =>
    h("span", { class: "dash-usage-window" }, h("span", { class: "dash-usage-line" }, h("span", {}, limit.label), h("span", { class: "dash-time" }, limit.right ?? (limit.resets_at > 0 ? `↻ ${relTime(limit.resets_at)} · ${absTime(limit.resets_at)}` : ""))), usageBar(limit.used), limit.empty_at ? h("span", { class: "dash-usage-forecast" }, emptyText(limit.empty_at)) : null),
  );
  return [row("usage", "dash-usage-row", () => hooks.openUsage(), ...bars)];
}

function limitsRow(agent: string, paneId: string, windows: AgentLimits["windows"]): HTMLElement {
  return row(
    `limits ${agent}`,
    "dash-usage-row",
    () => void focusPane(paneId),
    ...windows.map(([key, { used_percentage: used, resets_at: resets }]) =>
      h("span", { class: "dash-usage-window" }, h("span", { class: "dash-usage-line" }, h("span", {}, LIMIT_LABELS[key]!), h("span", { class: "dash-time" }, resets > 0 ? `↻ ${relTime(resets)} · ${absTime(resets)}` : "")), usageBar(used)),
    ),
  );
}

function renderDashboard(): void {
  if (store.screen !== "dashboard" || !store.snapshot) return;
  paintTabs();
  if (!shownTabs().includes(page)) showPage(nowPage);
  const now = Date.now();
  const snapshot = store.snapshot;
  const minute = Math.floor(now / 60000);
  const icons = store.config.ui.status_indicators;
  updated.textContent = readError ?? "";
  const needs = needsNow(activity);
  fill("needs", needsModel(needs), () => needsSection(needs, now, row, view, renderDashboard));
  const teams = buildTeams(snapshot, activity, now, isHeld, pluginTeams);
  const works = teams.map((team) => pluginTeamWork(team.workspaceId));
  const buttons = teams.map((team) => pluginTeamButtons(team.workspaceId));
  fill("teams", [teams, works, buttons, icons, teams.flatMap(({ rows: members }) => members.map(({ paneId, file }) => madeLine(paneId, now, file)))], () => [teamsHeading(teams.length > 0), ...(teams.length > 0 ? teams.map((team, index) => teamCard(team, works[index]!, buttons[index]!, now)) : [h("p", { class: "dash-empty" }, tr("dashboard.no_claude_panes"))])]);
  const idle = buildIdle(snapshot, activity, now, isHeld);
  fill("idle", [cleanupModel(idle), idle.map(({ paneId }) => madeLine(paneId, now))], () => cleanupSection(idle, now, renderDashboard, (paneId) => void focusPane(paneId), (paneId) => madeRow(paneId, now)));
  const held = buildHeld(snapshot, holdReason, isHeld);
  fill("held", [held, icons], () => (held.length > 0 ? [heading(tr("dashboard.on_hold"), String(held.length)), h("div", { class: "dash-card" }, ...held.map(heldRow))] : []));
  fill("usage", [usage?.primary?.windows ?? null, usage === null, usesClaude, minute], () => (usesClaude || usage?.primary ? [heading(tr("dashboard.claude_usage")), h("div", { class: "dash-card" }, ...usageBody())] : []));
  fill("limits", [limits, minute], () => limits.flatMap(({ agent, paneId, windows }) => [heading(tr("dashboard.agent_usage", { agent: agentDisplayName(agent) })), h("div", { class: "dash-card" }, limitsRow(agent, paneId, windows))]));
  topPlugins.render();
  plugins.render();
  paintSelection(false);
}

function rows(): HTMLElement[] {
  return [...page.element.querySelectorAll<HTMLElement>("button.dash-row[data-key]")];
}

function paintSelection(scroll: boolean): void {
  for (const element of rows()) {
    const selected = element.dataset.key === selectedKey;
    element.classList.toggle("selected", selected);
    if (selected && scroll) element.scrollIntoView({ block: "nearest" });
  }
}

function move(delta: number): void {
  const list = rows();
  if (list.length === 0) return;
  const index = list.findIndex((element) => element.dataset.key === selectedKey);
  const next = index < 0 ? (delta > 0 ? 0 : list.length - 1) : Math.min(list.length - 1, Math.max(0, index + delta));
  selectedKey = list[next]!.dataset.key!;
  paintSelection(true);
}

function skipSelected(): boolean {
  const needs = needsNow(activity);
  const index = page === nowPage ? needs.findIndex(({ key }) => key === selectedKey) : -1;
  if (index < 0) return false;
  selectedKey = (needs[index + 1] ?? needs[index - 1])?.key ?? null;
  skipNeed(needs[index]!, view);
  return true;
}

function tabKey(event: KeyboardEvent, now: Tab | undefined): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  const shown = shownTabs();
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    if (now) openTab(shown[shown.indexOf(now) + (event.key === "ArrowRight" ? 1 : -1)]);
    return true;
  }
  if (!/^[1-9]$/.test(event.key)) return false;
  openTab(shown[Number(event.key) - 1]);
  return true;
}

function dashboardKey(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  switch (event.key) {
    case "ArrowDown":
    case "j":
      move(1);
      return true;
    case "ArrowUp":
    case "k":
      move(-1);
      return true;
    case "Enter":
      rows().find((element) => element.dataset.key === selectedKey)?.click();
      return true;
    case " ":
      if (page !== nowPage || !selectedKey?.startsWith("need:")) return false;
      toggleNeed(needsNow(activity), selectedKey, view, renderDashboard);
      return true;
    case "Backspace":
    case "Delete":
      return event.repeat || skipSelected();
    case "Escape":
      if (openFile) closeFile();
      else dismissScreen();
      return true;
    default:
      return tabKey(event, page);
  }
}

function closeFile(): void {
  if (!openFile) return;
  openFile = null;
  filePanel.classList.add("hidden");
  filePanel.replaceChildren();
  renderDashboard();
}

function showPanel(path: string, body: HTMLElement, title = lastPart(path)): void {
  const current: OpenFile = { path, body };
  openFile = current;
  const external = h("button", { class: "dash-button", title: tr("dashboard.open_in_the_default_app") }, tr("dashboard.open"));
  external.addEventListener("click", () => {
    void bridge.openPath(path, null, null).then((error) => {
      if (error && openFile === current) body.replaceChildren(tr("dashboard.couldnt_open_it", { error }));
    });
  });
  const close = h("button", { class: "icon-button", title: tr("dashboard.close_esc") }, iconElement(ICONS.close));
  close.addEventListener("click", () => closeFile());
  filePanel.replaceChildren(h("div", { class: "dash-file-bar" }, h("span", { class: "dash-file-name", title: shortenHome(path) }, title), external, close), body);
  filePanel.classList.remove("hidden");
  renderDashboard();
}

function showViewer(path: string): void {
  openFile = { path, body: filePanel };
  filePanel.replaceChildren();
  openFileViewer(bridge, filePanel, path, closeFile);
  filePanel.classList.remove("hidden");
  renderDashboard();
}

async function showFile(path: string): Promise<void> {
  const body = h("div", { class: "dash-file-body" }, tr("dashboard.loading"));
  body.addEventListener("click", (event) => {
    const href = (event.target as HTMLElement).closest("a")?.getAttribute("href");
    if (!href) return;
    event.preventDefault();
    if (/^(https?|mailto):/i.test(href)) return bridge.openExternal(href);
    if (href.startsWith("#")) return;
    void bridge.resolvePaths([decodeURI(href)], folderOf(path)).then(([target]) => {
      if (target) void showFile(target);
    });
  });
  showPanel(path, body);
  const current = openFile;
  try {
    const file = (await bridge.request("ext.fs.read", { path })) as unknown as { text: string; binary: boolean; truncated: boolean };
    if (openFile !== current) return;
    if (file.binary) body.replaceChildren(tr("dashboard.this_isnt_a_text_file_click"));
    else if (isMarkdownPath(path)) body.replaceChildren(safeMarkdown(file.text));
    else body.replaceChildren(h("pre", {}, file.text));
    if (file.truncated) body.append(h("p", { class: "dash-empty" }, tr("dashboard.the_file_is_large_so_only")));
    body.scrollTop = 0;
  } catch (error) {
    if (openFile === current) body.replaceChildren(tr("dashboard.couldnt_read", { detail: error instanceof Error ? error.message : String(error) }));
  }
}
