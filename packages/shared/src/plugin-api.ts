import type { AgentUiAsk } from "./agent-pane.js";
import type { HandlerConfig, PluginConfigKey } from "./config.js";
import type { EventEnvelope, PaneInfo, PluginPaneBadge, PluginPanePlacement, ResponseResult, SessionSnapshot, TabInfo, WorkspaceInfo } from "./protocol.js";
import type { TalkPatterns } from "./talk-patterns.js";
import type { TeamSettings } from "./team.js";

export const MIDDLE_ORDER = 50;
export const BESIDE_ONLY_PARTS: readonly string[] = ["chat.approval"];
export const PLUGIN_SETTING_TYPES = ["string", "number", "boolean", "select"] as const;

export type PluginSectionSlot = string;
export type PluginSettingType = (typeof PLUGIN_SETTING_TYPES)[number];
export type PluginSettingValue = string | number | boolean;
export type Dispose = () => void;

export interface PluginManifestApp {
  script: string;
  style: string | null;
}

export interface PluginManifestMethod {
  id: string;
  command: string[];
  timeout_ms: number;
}

export interface PluginSettingOption {
  value: string;
  label: string;
}

export interface PluginManifestSetting {
  key: string;
  title: string;
  description: string | null;
  type: PluginSettingType;
  default: PluginSettingValue;
  options: PluginSettingOption[];
}

export interface PluginAppEntry {
  plugin_id: string;
  aliases: string[];
  terminal?: boolean;
  missing_tools: string[];
  name: string;
  version: string;
  script: string | null;
  style: string | null;
  revision: string;
  settings: Record<string, PluginSettingValue>;
  messages?: Record<string, string>;
  events?: string[];
  agents?: { id: string; name: string }[];
  config_keys?: PluginConfigKey[];
  actions: PluginAppAction[];
  problem?: string | null;
}

export interface PluginAppAction {
  id: string;
  title: string;
  key: string | string[] | null;
  key_from_user?: boolean;
  config_key?: string | null;
  default_key?: string | null;
  aliases: string[];
}

export interface InvocationContext {
  workspace_id: string | null;
  workspace_label: string | null;
  workspace_cwd: string | null;
  tab_id: string | null;
  tab_label: string | null;
  focused_pane_id: string | null;
  focused_pane_cwd: string | null;
  focused_pane_agent: string | null;
  focused_pane_status: string | null;
  selected_text: string | null;
  invocation_source: "keybinding" | "link_click" | "api" | "cli" | "startup" | "menu";
  clicked_url: string | null;
  link_handler_id: string | null;
}

export interface PluginBridge {
  readonly home: string;
  request(method: string, params?: Record<string, unknown>): Promise<ResponseResult>;
  notify(method: string, params: Record<string, unknown>): void;
  onEvent(listener: (event: EventEnvelope) => void): Dispose;
  onReconnect(listener: () => void): Dispose;
  writeClipboard(text: string): void;
  readClipboard(): Promise<string>;
  openExternal(url: string): void;
  openPath(path: string, line: number | null, column: number | null): Promise<string>;
  pickFiles(): Promise<string[]>;
  pickFolder(from: string | null): Promise<string | null>;
  confirm(title: string, detail: string, confirmLabel: string): Promise<boolean>;
}

export interface HostApi {
  readonly bridge: PluginBridge;
  snapshot(): SessionSnapshot | null;
  onSnapshot(listener: (snapshot: SessionSnapshot) => void): Dispose;
  focusPane(paneId: string): Promise<void>;
  notify(title: string, body?: string | null): void;
  readSelection(paneId?: string | null): string | null;
  cellSize(): { width: number; height: number };
  mountPane(paneId: string): PluginPaneMount;
  mirrorTerminal(paneId: string, options?: PluginMirrorOptions): PluginTerminalMirror;
}

export interface PluginPaneMount {
  readonly element: HTMLElement;
  focus(): void;
  dispose(): void;
}

export interface PluginMirrorOptions {
  scale?: number;
}

export interface PluginTerminalMirror {
  readonly canvas: HTMLCanvasElement;
  readonly cols: number;
  readonly rows: number;
  onPaint(run: () => void): Dispose;
  focus(): void;
  blur(): void;
  write(text: string): void;
  resize(cols: number, rows: number): void;
  dispose(): void;
}

export type PluginPartStatus = "working" | "blocked" | "done" | "idle" | "unknown" | (string & {});

export interface PluginSearchGroup {
  title: string;
  total: number;
  rows: { key: string; title: string; detail: string }[];
}

export interface PluginPartProps {
  "title-bar": { menus: string[] };
  sidebar: { collapsed: boolean; screen: string | null };
  "sidebar.search": { collapsed: boolean; open(): void };
  "sidebar.screen": { id: string; title: string; active: boolean; count: number; open(): void };
  "sidebar.team": { workspaceId: string; title: string; status: PluginPartStatus; active: boolean; open(): void };
  "sidebar.agent": { paneId: string; title: string; status: PluginPartStatus; active: boolean; open(): void };
  tabs: { workspaceId: string | null; tabId: string | null };
  "tabs.tab": { tabId: string; title: string; status: PluginPartStatus | null; active: boolean; open(): void };
  "tabs.status": { items: { text: string; title?: string }[] };
  main: Record<string, never>;
  panes: { tabId: string | null };
  "pane.title": { paneId: string; title: string; place: string };
  "mode-bar": { mode: string };
  start: { newTeam(): void };
  "chat.header": { paneId: string; status: PluginPartStatus | null };
  "chat.message": { paneId: string; id: string; kind: string; text: string; tool: string | null; streaming: boolean };
  "chat.activity": { paneId: string; status: PluginPartStatus | null };
  "chat.input": { paneId: string; busy: boolean; locked: boolean; text: string; send(text: string): void; write(text: string): void; stop(): void };
  "chat.approval": { paneId: string; title: string | null };
  dashboard: { waiting: { key: string; paneId: string; text: string }[] };
  "dashboard.team": { workspaceId: string; title: string };
  settings: Record<string, never>;
  search: { query: string; groups: PluginSearchGroup[]; selected: string | null; setQuery(text: string): void; select(key: string): void; open(key: string): void; close(): void };
  toast: { title: string; body: string | null; kind: string; open: (() => void) | null; close(): void };
}

export type PluginPartName = keyof PluginPartProps;
export type PluginPartPlace = "replace" | "wrap" | "before" | "after" | "start" | "end";

export interface PluginPartContext<N extends PluginPartName = PluginPartName> {
  readonly name: N;
  readonly props: PluginPartProps[N];
  readonly original: HTMLElement;
  readonly host: HostApi;
}

export interface PluginPartView<N extends PluginPartName = PluginPartName> {
  readonly element: HTMLElement;
  update?(props: PluginPartProps[N]): void;
  focus?(): void;
  dispose?(): void;
}

export interface PluginPart<N extends PluginPartName = PluginPartName> {
  place?: PluginPartPlace;
  order?: number;
  when?(props: PluginPartProps[N]): boolean;
  create(context: PluginPartContext<N>): PluginPartView<N>;
}

export interface PluginIntercepts {
  key: { value: { event: KeyboardEvent; keys: string[] }; answer: boolean };
  action: { value: { id: string; context: InvocationContext | null }; answer: void | Promise<void> };
  "message.send": { value: { paneId: string | null; text: string; images: unknown[]; priority: string | null }; answer: Promise<void> };
  "message.show": { value: { paneId: string; text: string }; answer: string };
  "pane.open": { value: { method: string; params: Record<string, unknown> }; answer: Promise<unknown> };
  notification: { value: { title: string; body: string | null; paneId: string | null; kind: string }; answer: void };
  menu: { value: { items: PluginMenuItem[] }; answer: PluginMenuItem[] };
  request: { value: { method: string; params: Record<string, unknown> }; answer: Promise<unknown> };
}

export type PluginInterceptPoint = keyof PluginIntercepts;
export type PluginInterceptor<P extends PluginInterceptPoint> = (value: PluginIntercepts[P]["value"], next: (value?: PluginIntercepts[P]["value"]) => PluginIntercepts[P]["answer"]) => PluginIntercepts[P]["answer"] | (PluginIntercepts[P]["answer"] extends Promise<unknown> ? Promise<void> | void : never);

export interface PluginOrder {
  order?: number;
}

export type PluginLayoutPart = "sidebar" | "tabs" | "panes" | "main";

export interface PluginLayoutContext {
  readonly host: HostApi;
  part(name: PluginLayoutPart): HTMLElement;
  mountPane(paneId: string): PluginPaneMount;
}

export interface PluginLayoutView {
  readonly element: HTMLElement;
  render?(): void;
  dispose?(): void;
}

export interface PluginLayout {
  id: string;
  title: string;
  order?: number;
  create(context: PluginLayoutContext): PluginLayoutView;
}

export interface PluginMenuBarItem {
  label: string;
  key?: string;
  run(): void;
}

export interface PluginAssets {
  url(file: string): string;
  worker(file: string): Worker;
}

export interface PluginTabState {
  title?: string | null;
  badge?: PluginPaneBadge | null;
  kept?: unknown;
}

export interface PluginTabEntry {
  title: string;
  icon: string;
  detail?: string;
  key?: string;
  order?: number;
}

export interface PluginViewOptions {
  tab?: PluginTabEntry;
}

export interface PluginView {
  readonly element: HTMLElement;
  focus(): void;
  dispose(): void;
  layout?(): void;
  update?(pane: PaneInfo): void;
  handleKey?(event: KeyboardEvent): boolean;
  copySelection?(): string | null;
  holdsFocus?(): boolean;
  shown?(visible: boolean): void;
  find?(): void;
  save?(): unknown;
  tab?(): PluginTabState | null;
}

export interface PluginViewContext {
  readonly pluginId: string;
  readonly entrypointId: string;
  readonly placement: PluginPanePlacement;
  readonly params: unknown;
  readonly paneId: string | null;
  readonly popupId: string | null;
  readonly host: HostApi;
  readonly saved: unknown;
  close(): void;
  changed(): void;
}

export type PluginViewFactory = (context: PluginViewContext) => PluginView;
export type AppActionHandler = (context: InvocationContext, host: HostApi) => void | Promise<void>;

export interface PluginActionOptions {
  screen?: boolean;
  listed?: boolean;
  title?: string;
  words?: string;
}

export interface PluginScreenContext {
  readonly host: HostApi;
  readonly saved: unknown;
  close(): void;
}

export interface PluginScreenView {
  readonly element: HTMLElement;
  render?(): void;
  opened?(params: unknown): void;
  closed?(): void;
  dismiss?(): void;
  find?(): void;
  capture?(event: KeyboardEvent): boolean;
  handleKey?(event: KeyboardEvent): boolean;
  save?(): unknown;
  dispose?(): void;
}

export interface PluginScreen {
  id: string;
  title: string;
  icon: string;
  order?: number;
  menu?: boolean;
  menuBar?: boolean;
  group?: string;
  create(context: PluginScreenContext): PluginScreenView;
}

export interface PluginBadge {
  count: number;
  title?: string;
}

export interface PluginSectionContext {
  readonly host: HostApi;
  readonly slot: PluginSectionSlot;
  readonly saved: unknown;
  changed(): void;
  visible(): boolean;
  readonly dashboard: PluginDashboard | null;
}

export interface PluginDashboard {
  row(key: string, className: string, run: () => void, ...children: PluginChild[]): HTMLElement;
  showPanel(title: string, path: string, body: HTMLElement): void;
  showFile(path: string): void;
  closePanel(): void;
  openPath(): string | null;
  showPage(id: string): void;
  reveal(): void;
}

export interface PluginWorkspaceKind {
  kind: string;
  screen?: string;
  title: string;
  words: string[];
  texts: { rename: string; close: string; newTab: string; message?: string };
  bar(workspace: WorkspaceInfo, tab: TabInfo): HTMLElement[];
  open(workspaceId: string): void;
  restored?(): void;
  replyTab?(): string | null;
}

export interface PluginDashboardPage {
  id: string;
  title: string;
  order?: number;
  here?(): boolean;
  create(context: PluginDashboardPageContext): PluginDashboardPageView;
}

export interface PluginDashboardPageContext {
  readonly host: HostApi;
  readonly dashboard: Omit<PluginDashboard, "reveal" | "showPage">;
}

export interface PluginDashboardPageView {
  readonly element: HTMLElement;
  opened?(): void;
  dispose?(): void;
}

export interface PluginWaiting {
  key: string;
  paneId: string | null;
  workspaceId: string | null;
  title: string;
  text: string;
  at: number | null;
  about?: string[];
  options?: { label: string; primary?: boolean }[];
  link?: { label: string; url: string; primary?: boolean } | null;
  reply?: boolean;
  answer?(text: string): Promise<unknown>;
}

export interface PluginWaitingList {
  id: string;
  order?: number;
  list(): PluginWaiting[] | null;
  hides?(ask: AgentUiAsk, paneId: string): boolean;
}

export interface PluginTeamWork {
  id: string;
  paneId: string | null;
  title: string;
  line: string;
}

export interface PluginTeamWorkList {
  id: string;
  order?: number;
  list(workspaceId: string): PluginTeamWork[];
}

export interface PluginTeamMember {
  text?: string | null;
  past?: string | null;
  since?: number | null;
  moved_at?: number | null;
  owes?: boolean;
  warning?: { while: "working" | "resting"; label: string; text?: string | null; at?: number } | null;
  file?: string | null;
  menu?: PluginMenuItem[];
}

export interface PluginMissingMember {
  key: string;
  paneId: string | null;
  tab: string;
  lead?: boolean;
  text: string;
  at: number | null;
}

export interface PluginTeamButton {
  text: string;
  click(): void;
}

export interface PluginTeamRecords {
  id: string;
  order?: number;
  refresh?(): Promise<void>;
  member?(tabId: string): PluginTeamMember | null;
  missing?(workspaceId: string): PluginMissingMember[];
  button?(workspaceId: string): PluginTeamButton | null;
}

export interface PluginTalkLine {
  text: string;
  time?: string;
  title?: string;
  working?: boolean;
}

export interface PluginTalkLines {
  id: string;
  order?: number;
  line(paneId: string): PluginTalkLine | null;
}

export interface PluginTabMenu {
  id: string;
  order?: number;
  items(tabId: string): PluginMenuItem[] | Promise<PluginMenuItem[]>;
}

export interface PluginTextMenu {
  id: string;
  order?: number;
  items(text: string, paneId: string): PluginMenuItem[];
}

export interface PluginNewTaskContext {
  readonly settings: Record<string, unknown>;
  agent(): string;
  changed(): void;
}

export interface PluginNewTaskView {
  readonly element: HTMLElement;
  readonly field: HTMLElement;
  update?(): void;
  problem?(prompt: string): string | null;
  values(prompt: string): Record<string, unknown>;
  dispose?(): void;
}

export interface PluginNewTaskOption {
  id: string;
  order?: number;
  create(context: PluginNewTaskContext): PluginNewTaskView;
}

export interface PluginAgentProfiles {
  title: string;
  hint: string;
  change: string;
  list(): Promise<{ value: string; label: string }[]>;
  pick(paneId: string): void;
  loginCommand?(profile: string | null): string | null;
}

export type PluginClaudeProfiles = PluginAgentProfiles;

export interface PluginSettingsContext {
  render(): void;
  message(text: string, tone?: "plain" | "bad"): void;
  config(section: string, key: string): unknown;
  configChanged(section: string, key: string): boolean;
  editConfig(section: string, key: string, value: unknown): void;
}

export interface PluginSettingsView {
  render(): Node[];
  refresh?(): void;
  save?(): unknown;
  dispose?(): void;
}

export interface PluginSettingsPage {
  id: string;
  title: string;
  words?: string;
  create(context: PluginSettingsContext, saved: unknown): PluginSettingsView;
}

export interface PluginTeamField {
  key: string;
  title: string;
  label?: string;
  description?: string;
  unset: string | ((settings: TeamSettings) => string);
  order?: number;
  offers?(value: string, settings: TeamSettings): boolean;
  options(): { value: string; label: string }[] | Promise<{ value: string; label: string }[]>;
}

export interface PluginTaskSection {
  id: string;
  order?: number;
  create(context: PluginTaskContext): PluginTaskView;
}

export interface PluginTaskContext {
  readonly host: HostApi;
  readonly tabId: string;
  readonly root: HTMLElement;
  changed(): void;
}

export interface PluginTaskView {
  follow(paneId: string | null): void;
  nodes(): Node[];
  refresh?(): void;
  covering?(): boolean;
  back?(): boolean;
  dispose?(): void;
}

export interface PluginSectionView {
  readonly element: HTMLElement;
  render?(query: string): void;
  side?(): Node | null;
  shown?(visible: boolean): void;
  find?(): void;
  handleKey?(event: KeyboardEvent): boolean;
  save?(): unknown;
  dispose?(): void;
}

export interface PluginSection {
  id: string;
  title: string;
  order?: number;
  bare?: boolean;
  create(context: PluginSectionContext): PluginSectionView;
}

export interface PluginSideContext {
  readonly host: HostApi;
  readonly tabId: string;
  readonly saved: unknown;
  folder(): string;
  close(): void;
}

export interface PluginSideView {
  readonly element: HTMLElement;
  render?(): void;
  focus?(): void;
  shown?(visible: boolean): void;
  layout?(): void;
  find?(): void;
  handleKey?(event: KeyboardEvent): boolean;
  copySelection?(): string | null;
  save?(): unknown;
  dispose?(): void;
}

export interface PluginSide {
  id: string;
  title: string;
  icon: string;
  order?: number;
  first?: boolean;
  here?(tabId: string): boolean;
  create(context: PluginSideContext): PluginSideView;
}

export interface PluginSearchItem {
  id: string;
  title: string;
  detail?: string | null;
  where?: string | null;
  text?: string | null;
  icon?: string;
  note?: string | null;
  marks?: string[];
  file?: { path: string; line: number | null };
  data?: unknown;
}

export interface PluginSearchAnswer {
  items: PluginSearchItem[];
  total: number;
  indexing?: number | null;
}

export interface PluginSearch {
  id: string;
  title: string;
  order?: number;
  opened?(): void;
  delay?(): number;
  empty?(): string;
  search(query: string, signal: AbortSignal): Promise<PluginSearchItem[] | PluginSearchAnswer>;
  open(item: PluginSearchItem): void | Promise<void>;
}

export interface TabBarItem {
  text: string;
  title?: string;
  onClick?: () => void;
}

export interface PluginMenuItem {
  label?: string;
  separator?: boolean;
  disabled?: boolean;
  checked?: boolean;
  action?: () => void;
}

export interface PluginLayer {
  close(): void;
}

export type PluginChild = Node | string | null | undefined | false;

export interface PluginUi {
  h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Record<string, unknown>, ...children: PluginChild[]): HTMLElementTagNameMap[K];
  on<K extends keyof HTMLElementEventMap>(element: Element, type: K, run: (event: HTMLElementEventMap[K]) => void): void;
  patch(target: Element, nodes: (Node | null)[]): void;
  josa(word: string, particle: string): string;
  errorText(error: unknown): string;
  shortenHome(path: string): string;
  toast(title: string, body?: string | null): void;
  confirm(title: string, detail: string, confirmLabel?: string): Promise<boolean>;
  prompt(title: string, initial?: string, options?: { placeholder?: string; submitLabel?: string }): Promise<string | null>;
  menu(x: number, y: number, items: PluginMenuItem[]): void;
  layer(options: { element: HTMLElement; focus?(): void; handleKey?(event: KeyboardEvent): boolean; closed?(): void }): PluginLayer;
  icon(name: string): HTMLElement;
  openScreen(id: string, params?: unknown): void;
  toggleScreen(id: string): void;
  openDashboard(section?: string): void;
  closeScreen(): void;
  openFile(path: string, line?: number | null): Promise<void>;
  openSideView(id: string): Promise<void>;
  openTab(entrypoint: string, params?: Record<string, unknown>, workspaceId?: string | null): Promise<void>;
  openConversation(sessionId: string, cwd?: string | null): void;
  openSettings(): void;
  visible(): boolean;
  onVisible(listener: (visible: boolean) => void): Dispose;
}

export interface PluginSettings {
  get<T extends PluginSettingValue = PluginSettingValue>(key: string): T;
  all(): Record<string, PluginSettingValue>;
  onChange(listener: (values: Record<string, PluginSettingValue>) => void): Dispose;
}

export interface PluginStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export interface PluginApi {
  readonly id: string;
  readonly language: string;
  t(key: string, values?: Record<string, string | number>): string;
  readonly host: HostApi;
  readonly ui: PluginUi;
  readonly settings: PluginSettings;
  readonly storage: PluginStorage;
  readonly assets: PluginAssets;
  config(): HandlerConfig;
  onConfig(listener: (config: HandlerConfig) => void): Dispose;
  request<T = ResponseResult>(method: string, params?: Record<string, unknown>): Promise<T>;
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
  registerView(entrypoint: string, factory: PluginViewFactory, options?: PluginViewOptions): Dispose;
  registerAction(id: string, handler: AppActionHandler, options?: PluginActionOptions): Dispose;
  registerScreen(screen: PluginScreen): Dispose;
  setScreenBadge(id: string, badge: PluginBadge | null): void;
  registerSection(slot: PluginSectionSlot, section: PluginSection): Dispose;
  registerDashboardPage(page: PluginDashboardPage): Dispose;
  registerWorkspaceKind(kind: PluginWorkspaceKind): Dispose;
  registerTaskSection(section: PluginTaskSection): Dispose;
  registerWaiting(list: PluginWaitingList): Dispose;
  registerTeamWork(list: PluginTeamWorkList): Dispose;
  registerTeamRecords(records: PluginTeamRecords): Dispose;
  registerTalkLine(lines: PluginTalkLines): Dispose;
  registerTalkPatterns(patterns: TalkPatterns): Dispose;
  registerTabMenu(menu: PluginTabMenu): Dispose;
  registerTextMenu(menu: PluginTextMenu): Dispose;
  registerNewTaskOption(option: PluginNewTaskOption): Dispose;
  registerTeamField(field: PluginTeamField): Dispose;
  registerAgentProfiles(agent: string, profiles: PluginAgentProfiles): Dispose;
  registerClaudeProfiles(profiles: PluginClaudeProfiles): Dispose;
  registerSettingsPage(page: PluginSettingsPage): Dispose;
  runAction(id: string): void;
  registerPart<N extends PluginPartName>(name: N, part: PluginPart<N>): Dispose;
  refreshPart(name: PluginPartName): void;
  intercept<P extends PluginInterceptPoint>(point: P, handler: PluginInterceptor<P>, options?: PluginOrder): Dispose;
  registerLayout(layout: PluginLayout): Dispose;
  setMenuBar(items: PluginMenuBarItem[]): Dispose;
  provide<T>(service: string, version: string, value: T): Dispose;
  use<T = unknown>(service: string, version?: string): T | null;
  onService<T = unknown>(service: string, version: string, listener: (value: T | null) => void): Dispose;
  refresh(): void;
  registerSideView(side: PluginSide): Dispose;
  registerSearch(search: PluginSearch): Dispose;
  setTabBarItem(item: TabBarItem | null): Dispose;
  setStatus(element: HTMLElement | null): Dispose;
  onDispose(run: Dispose): Dispose;
}

export type PluginActivate = (api: PluginApi) => void | Dispose | Promise<void | Dispose>;

export interface PluginModule {
  activate: PluginActivate;
}
