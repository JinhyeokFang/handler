import { isAbsolutePath, lastPart, pathIn } from "@handler/shared/talk/home";
import { keySigns } from "@handler/shared/os-text";
import { agentChoices, agentDisplayName } from "@handler/shared/agent-names";
import { openAgentTab } from "./actions.js";
import { defaultAgent } from "./agents.js";
import { formatDate, formatNumber, formatTime, tr } from "@handler/shared/i18n";
import type { PaneInfo, SessionSnapshot } from "@handler/shared";
import { fileName, matchFiles, type FileName } from "@handler/shared/file-names";
import type { PluginSearch, PluginSearchAnswer, PluginSearchItem } from "@handler/shared/plugin-api";
import { errorText } from "./kit/call.js";
import { escapeHtml, highlightLines, renderMarkdown } from "./kit/render.js";
import { splitQuery } from "./fuzzy.js";
import { findItems, marksOf, placeItems, recentItems, remember, SIGILS, type Item, type PlaceScope } from "./search-items.js";
import { recentFiles } from "./side/recent.js";
import { workFolder } from "./side/follow.js";
import { openFile } from "./side/side.js";
import { chooseAction, focusPane, renameTab, runAction } from "./actions.js";
import { computerOf, placeFor, type PlacedChat } from "./chat-place.js";
import { bridge } from "./bridge.js";
import { STATUS_LABEL, type ShownStatus } from "./dashboard-model.js";
import { shortenHome } from "./home.js";
import { ICONS, iconElement, statusElement } from "./icons.js";
import { keyMatches, keyText, workingLabels, type Binding } from "./keys.js";
import { confirmDialog, h, pushLayer, showToast, textField, type Layer } from "./layers.js";
import { rendererFor } from "./panes-view.js";
import { endPart, focusPart, onPartsChanged, steadyPart } from "./parts.js";
import { on, patch } from "./patch.js";
import { prefs } from "./prefs.js";
import { host, isEarly, isListedAction, namedActions, pluginSearches, reportPluginError, resolveActionId } from "./plugin-host.js";
import { iconMarkup } from "./plugin-screens.js";
import { CLAUDE_GROUPS } from "./settings/catalog.js";
import { handlerGroups, KEY_LABELS } from "./settings/handler-catalog.js";
import { closeScreen } from "./screens.js";
import { openSettingsPage, settingsPages } from "./settings/index.js";
import type { PageId } from "./settings/page.js";
import { store } from "./store.js";
import { kindOf } from "./workspace-kinds.js";
import "./search.css";

type OwnGroup = "place" | "query" | "chat" | "file" | "text" | "command";
type PluginGroup = `plugin:${string}`;
type Group = OwnGroup | PluginGroup;
type Scope = "all" | Group | PlaceScope;

interface Row {
  key: string;
  icon: () => HTMLElement;
  title: HTMLElement;
  note?: HTMLElement | null;
  meta: (Node | string | null)[];
  hits?: HTMLElement[];
  item?: Item;
  file?: FileSpot;
  fill?: string;
  open(hit?: number): void;
}

interface FileSpot {
  path: string;
  line: number | null;
}

interface Section {
  group: Group;
  title: string;
  rows: Row[];
  total: number;
  limit: number;
  problem: string | null;
  old: boolean;
}

interface Hit {
  at: string;
  who: "user" | "claude" | "tool" | "notice";
  text: string;
  uuid?: string;
  tool?: string;
}

interface Chat extends PlacedChat {
  agent?: string;
  opens?: boolean;
  path?: string;
  session_id: string;
  project: string;
  cwd: string | null;
  title: string;
  pane_id: string | null;
  last_at: string;
  count: number | null;
  hits: Hit[];
}

interface PaneTalk {
  lines: { who: Hit["who"]; text: string }[];
  waiting: string | null;
}

interface Indexed {
  indexed: boolean;
  indexing: number | null;
}

interface RecentSession {
  machine?: PlacedChat["machine"];
  session_id: string;
  project: string;
  cwd: string | null;
  title: string;
  first_prompt: string;
  modified_ms: number;
}

interface Command {
  key: string;
  title: string;
  where: string;
  keys?: string;
  words: string;
  icon: string;
  open(): void;
}

type Hooks = {
  runCommand(index: number): void;
  menu(command: string): void;
  pluginAction(actionId: string): void;
};

const SCOPES: [Scope, string][] = [
  ["all", tr("search.all")],
  ["place", tr("search.workspaces_tabs_panes")],
  ["chat", tr("search.conversations")],
  ["file", tr("search.files")],
  ["text", tr("search.file_contents")],
  ["command", tr("search.settings_and_commands")],
];
const PLACE_SCOPES: [PlaceScope, string][] = [
  ["agent", tr("search.agent")],
  ["pane", tr("search.pane")],
  ["tab", tr("search.shell")],
  ["blocked", tr("search.needs_approval")],
];
const TITLES: Record<OwnGroup, string> = { place: tr("search.workspaces_tabs_panes"), query: tr("search.recent_searches"), chat: tr("search.conversations"), file: tr("search.files"), text: tr("search.file_contents"), command: tr("search.settings_and_commands") };
const WHO: Record<Exclude<Hit["who"], "claude">, string> = { user: tr("search.me"), tool: tr("search.tool"), notice: tr("search.notifications") };
const FEW: Record<OwnGroup, number> = { place: 5, query: 3, chat: 4, file: 4, text: 4, command: 4 };
const FEW_PLUGIN = 4;
const MORE = 20;
const MANY = 50;
const ORDER: OwnGroup[] = ["place", "query", "command", "file", "text", "chat"];
const PANE_MS = 5000;
const UNINDEXED_MS = 250;
const WAITING_MS = 300;
const INDEXING_MS = 2000;
const SLOW_LETTERS = 2;
const FILE_LISTS = 8;
const TEXT_MS = 150;
const TEXT_LIMIT = 200;
const CHATS = 40;
const REST_MS = 300;
const PREVIEW_MS = 80;
const PREVIEW_BYTES = 400_000;
const PREVIEW_COLORED = 200_000;
const PREVIEW_LINES = 120;
const PREVIEWS = 30;
const TALK_LINES = 30;
const SCREEN_MS = 1500;
const SCREENS = 30;
const PREVIEW_KEY = "handler.search.preview";
const QUERIES_KEY = "handler.searches";
const QUERIES = 12;
const CORE_ACTIONS = ["handler.side.", "handler.clone."];
const SEARCH_COMMAND = "handler.search.open";

const delays = { chat: 0 };
const previews = new Map<string, Promise<string[]>>();
const screens = new Map<string, string>();
const fileLists = new Map<string, { files: FileName[]; digest: string | undefined; partial: boolean }>();
const readingFiles = new Map<string, Promise<FileName[]>>();
let hooks: Hooks;
let opened: { layer: Layer; choose(scope: Scope): void } | null = null;
let focusedPlace = "";

export function initSearch(value: Hooks): void {
  hooks = value;
}

export function isSearchCommand(command: string): boolean {
  return resolveActionId(command) === SEARCH_COMMAND;
}

export function rememberPlace(snapshot: SessionSnapshot): void {
  const place = `${snapshot.focused_tab_id} ${snapshot.focused_pane_id}`;
  if (place === focusedPlace) return;
  focusedPlace = place;
  const item = placeItems(snapshot).find((candidate) => candidate.focused);
  if (item) remember(item);
  const root = workFolder(snapshot, snapshot.focused_tab_id);
  if (root && !fileLists.has(root)) readFiles(root).catch(() => undefined);
}

function readFiles(root: string): Promise<FileName[]> {
  const reading = readingFiles.get(root);
  if (reading) return reading;
  const known = fileLists.get(root);
  const made = bridge
    .request("ext.fs.tree", known?.digest ? { root, known: known.digest } : { root })
    .then((found) => {
      const tree = found as unknown as { files: string[]; unread?: string[]; digest?: string; same?: boolean };
      const files = known && tree.same ? known.files : tree.files.map(fileName);
      const partial = known && tree.same ? known.partial : (tree.unread ?? []).length > 0;
      fileLists.delete(root);
      fileLists.set(root, { files, digest: tree.digest, partial });
      if (fileLists.size > FILE_LISTS) fileLists.delete(fileLists.keys().next().value!);
      return files;
    })
    .finally(() => readingFiles.delete(root));
  readingFiles.set(root, made);
  return made;
}

function isPluginGroup(scope: Scope): scope is PluginGroup {
  return scope.startsWith("plugin:");
}

function pluginSearchOf(group: PluginGroup) {
  return pluginSearches().find(({ key }) => `plugin:${key}` === group)?.search;
}

function pluginGroups(): PluginGroup[] {
  return pluginSearches().map(({ key }): PluginGroup => `plugin:${key}`);
}

function groupTitle(group: Group): string {
  return isPluginGroup(group) ? (pluginSearchOf(group)?.title ?? "") : TITLES[group];
}

function rankOf(group: Group): number {
  return isPluginGroup(group) ? ORDER.length + pluginGroups().indexOf(group) : ORDER.indexOf(group);
}

function scopes(): [Scope, string][] {
  const own = SCOPES.length - 1;
  const chips = pluginSearches().map(({ key, search }): [Scope, string, boolean] => [`plugin:${key}`, search.title, isEarly(search.order)]);
  const some = (early: boolean) => chips.flatMap(([group, title, first]): [Scope, string][] => (first === early ? [[group, title]] : []));
  return [...SCOPES.slice(0, own), ...some(true), ...SCOPES.slice(own), ...some(false)];
}

function isPlaceScope(scope: Scope): scope is PlaceScope {
  return PLACE_SCOPES.some(([name]) => name === scope);
}

function groupOf(scope: Scope): Group | "all" {
  return isPlaceScope(scope) ? "place" : scope;
}

function fail(title: string, error: unknown): void {
  showToast({ title, body: errorText(error), position: store.config.ui.toast.handler.position });
}

function marked(className: string, text: string, words: string[]): HTMLElement {
  const span = h("span", { class: className });
  let at = 0;
  if (words.length > 0) {
    const pattern = new RegExp(
      words
        .map((word) => {
          const letters = [...(word.replace(/[\s_-]+/g, "") || word)].map((letter) => letter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
          return letters.join(letters.length > 3 || /[\s_-]/.test(word) ? "[\\s_-]*" : "");
        })
        .join("|"),
      "gi",
    );
    for (const match of text.matchAll(pattern)) {
      span.append(text.slice(at, match.index), h("mark", {}, match[0]));
      at = match.index + match[0].length;
    }
  }
  span.append(text.slice(at));
  return span;
}

function markedAt(className: string, text: string, positions: number[] = []): HTMLElement {
  const span = h("span", { class: className });
  const wanted = new Set(positions);
  let run = "";
  let marking = false;
  const flush = () => {
    if (run) span.append(marking ? h("mark", {}, run) : run);
    run = "";
  };
  [...text].forEach((letter, index) => {
    if (wanted.has(index) !== marking) {
      flush();
      marking = !marking;
    }
    run += letter;
  });
  flush();
  return span;
}

function when(iso: string): string {
  const date = new Date(iso);
  const days = Math.floor((Date.now() - date.getTime()) / 86_400_000);
  if (days <= 0) return formatTime(date);
  if (days < 7) return tr("search.d_ago", { days });
  return formatDate(date, { month: "short", day: "numeric" });
}

async function goTo(item: Item): Promise<void> {
  remember(item);
  try {
    if (item.kind === "own") kindOf(store.workspace(item.workspaceId))?.open(item.workspaceId);
    else if (item.kind === "space") await bridge.request("workspace.focus", { workspace_id: item.workspaceId });
    else if (item.kind === "tab") await bridge.request("tab.focus", { tab_id: item.tabId });
    else await bridge.request("pane.focus", { pane_id: item.paneId });
  } catch (error) {
    fail(tr("search.couldnt_go_there"), error);
  }
}

function placeRow(item: Item, words: string[]): Row {
  const marks = marksOf(item, words);
  const kind = { space: tr("search.workspace_2"), own: kindOf(store.workspace(item.workspaceId))?.title ?? null, pane: tr("search.pane_2"), agent: null, tab: null }[item.kind];
  const team = item.kind === "space" || item.kind === "own" ? null : item.workspaceLabel;
  const status = STATUS_LABEL[item.status as ShownStatus];
  return {
    key: `place ${item.key}`,
    icon: () => statusElement(item.status === "none" ? "unknown" : (item.status as ShownStatus), store.config.ui.status_indicators),
    title: markedAt("search-title", item.title, marks.get(0)),
    note: item.detail ? markedAt("search-detail", item.detail, marks.get(item.detailField)) : null,
    meta: [team ? markedAt("search-folder", team, marks.get(item.fields.indexOf(team))) : null, item.focused ? tr("search.now") : null, item.agent && status ? status : null, kind],
    item,
    open: () => void goTo(item),
  };
}

function paneOfSession(sessionId: string): string | null {
  return store.snapshot?.panes.find((pane) => (pane as { agent_session?: { value?: string } | null }).agent_session?.value === sessionId)?.pane_id ?? null;
}

async function paneShown(paneId: string): Promise<boolean> {
  const until = Date.now() + PANE_MS;
  while (!store.pane(paneId) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50));
  return !!store.pane(paneId);
}

const isOther = (chat: Pick<Chat, "agent">) => chat.agent !== undefined && chat.agent !== "claude";

async function readChat(chat: Chat, hit?: Hit): Promise<void> {
  const name = agentDisplayName(chat.agent);
  const close = h("button", { class: "icon-button", title: tr("keys.close_esc") }, iconElement(ICONS.close));
  const body = h("div", { class: "peek-body chat-read" });
  const frame = h("div", { class: "peek-frame", role: "dialog", "aria-label": chat.title }, h("div", { class: "peek-header" }, h("span", { class: "peek-title" }, chat.title), h("span", { class: "search-badge agent" }, name), close), body);
  const layer = pushLayer({ element: frame, kind: "chat-read", handleKey: (event) => event.key === "Escape" && (layer.close(), true) });
  layer.element.classList.add("peek-backdrop");
  close.addEventListener("click", () => layer.close());
  const found = (await bridge.request("ext.conversation.read", { path: chat.path, session_id: chat.session_id, ...(hit ? { at: hit.at, near: hit.text } : {}), ...(chat.machine ? { for_pane_id: `${chat.machine.id}~chat` } : {}) }).catch((error: unknown) => {
    layer.close();
    fail(tr("search.couldnt_open_the_conversation"), error);
    return null;
  })) as unknown as { messages: Hit[]; total: number; from: number; hit: number | null } | null;
  if (!found) return;
  const messages = found.messages.map((message, at) => {
    const text = h("div", { class: `chat-read-text${message.who === "claude" ? "" : " plain"}` });
    if (message.who === "claude") text.innerHTML = renderMarkdown(message.text);
    else text.textContent = message.text;
    return h("div", { class: `chat-read-message ${message.who}${at === found.hit ? " now" : ""}` }, h("div", { class: "chat-read-who" }, whoOf(message, chat), h("span", {}, when(message.at))), text);
  });
  body.replaceChildren(
    h("div", { class: "search-status" }, tr("search.only_reading", { agent: name })),
    found.total > found.messages.length ? h("div", { class: "search-status" }, tr("search.some_messages", { from: found.from + 1, to: found.from + found.messages.length, total: found.total })) : "",
    ...messages,
  );
  if (found.hit === null) body.scrollTop = body.scrollHeight;
  else messages[found.hit]!.scrollIntoView({ block: "center" });
}

async function openChat(chat: Pick<Chat, "session_id" | "cwd" | "pane_id" | "machine" | "agent">, hit?: Hit): Promise<void> {
  try {
    let paneId = store.pane(chat.pane_id)?.pane_id;
    if (paneId) await focusPane(paneId);
    else {
      const found = await bridge.request("agent.ui.open", { placement: "tab", ...placeFor(chat, store.focusedWorkspace()), cwd: chat.cwd, resume: chat.session_id, ...(isOther(chat) ? { agent: chat.agent } : {}), focus: true });
      paneId = (found as unknown as { pane: { pane_id: string } }).pane.pane_id;
    }
    if (hit?.uuid && (await paneShown(paneId))) rendererFor(paneId).show?.(hit.uuid, hit.tool);
  } catch (error) {
    fail(tr("search.couldnt_open_the_conversation"), error);
  }
}

export function openConversation(sessionId: string, cwd: string | null): void {
  void openChat({ session_id: sessionId, cwd, pane_id: paneOfSession(sessionId) });
}

const whoOf = (hit: Pick<Hit, "who">, chat: Pick<Chat, "agent">) => (hit.who === "claude" ? agentDisplayName(chat.agent) : WHO[hit.who]);

const chatKey = (chat: Chat) => `chat ${chat.machine?.id ?? ""} ${chat.agent ?? "claude"} ${chat.session_id}`;

export function chatRow(chat: Chat, query: string, hits: number): Row {
  const place = computerOf(chat);
  const words = query ? [query] : [];
  return {
    key: chatKey(chat),
    icon: () => iconElement(ICONS.sparkle),
    title: marked("search-title", chat.title, words),
    meta: [
      store.pane(chat.pane_id) ? h("span", { class: "search-badge" }, tr("search.open")) : null,
      isOther(chat) ? h("span", { class: "search-badge agent" }, agentDisplayName(chat.agent)) : null,
      place ? h("span", { class: "search-badge" }, place.name) : null,
      h("span", { class: "search-folder" }, h("bdi", {}, place ? (place.folder ?? chat.project) : chat.cwd ? shortenHome(chat.cwd) : chat.project)),
      `${when(chat.last_at)}${chat.count === null ? "" : ` · ${tr("search.places", { count: chat.count })}`}`,
    ],
    hits: chat.hits.slice(0, hits).map((hit) => h("div", { class: "search-hit" }, h("span", { class: "search-who" }, whoOf(hit, chat)), marked("search-hit-text", hit.text, words))),
    open: (hit = 0) => void (isOther(chat) && chat.opens === false && !store.pane(chat.pane_id) ? readChat(chat, chat.hits[hit]) : openChat(chat, chat.hits[hit])),
  };
}

function recentChat(session: RecentSession): Chat {
  return {
    session_id: session.session_id,
    project: session.project,
    cwd: session.cwd,
    machine: session.machine,
    title: session.title || session.first_prompt,
    pane_id: paneOfSession(session.session_id),
    last_at: new Date(session.modified_ms).toISOString(),
    count: null,
    hits: [],
  };
}

function pastQueries(): string[] {
  try {
    const saved = JSON.parse(prefs.getItem(QUERIES_KEY) || "[]") as unknown;
    return Array.isArray(saved) ? saved.filter((query): query is string => typeof query === "string") : [];
  } catch {
    return [];
  }
}

function rememberQuery(query: string): void {
  if (query.length < SLOW_LETTERS) return;
  prefs.setItem(QUERIES_KEY, JSON.stringify([query, ...pastQueries().filter((other) => other !== query)].slice(0, QUERIES)));
}

function queryRow(query: string): Row {
  return { key: `query ${query}`, icon: () => iconElement(ICONS.search), title: h("span", { class: "search-title" }, query), meta: [], fill: query, open: () => undefined };
}

function openSpot(tabId: string, { path, line }: FileSpot): void {
  closeScreen();
  openFile(host(), tabId, path, line).catch((error: unknown) => fail(tr("search.couldnt_open_the_file"), error));
}

function fileRow(root: string, tabId: string, path: string, words: string[], line: number | null = null): Row {
  const cut = path.length - lastPart(path).length;
  const file = { path: isAbsolutePath(path) ? path : pathIn(root, path), line };
  const folder = path.slice(0, Math.max(0, cut - 1));
  return {
    key: `file ${path}`,
    icon: () => iconElement(ICONS.file),
    title: marked("search-title", path.slice(cut), words),
    note: marked("search-detail", isAbsolutePath(path) ? shortenHome(folder) : folder, words),
    meta: [line === null ? null : tr("search.line", { line })],
    file,
    open: () => openSpot(tabId, file),
  };
}

function textRow(root: string, tabId: string, match: { path: string; line: number; text: string }, query: string): Row {
  const cut = match.path.lastIndexOf("/") + 1;
  const file = { path: `${root}/${match.path}`, line: match.line };
  const text = match.text.trim();
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  return {
    key: `text ${match.path}:${match.line}`,
    icon: () => iconElement(ICONS.file),
    title: h("span", { class: "search-title" }, `${match.path.slice(cut)}:${match.line}`),
    note: h("span", { class: "search-detail" }, match.path.slice(0, Math.max(0, cut - 1))),
    meta: [],
    hits: [h("div", { class: "search-hit" }, marked("search-hit-text", at > 60 ? `…${text.slice(at - 40)}` : text, [query]))],
    file,
    open: () => openSpot(tabId, file),
  };
}

function spotOf(typed: string): { name: string; line: number | null } {
  const found = /^(.+?):(\d+)(?::\d+)?$/.exec(typed);
  return found ? { name: found[1]!, line: Number(found[2]) } : { name: typed, line: null };
}

function previewLines(path: string): Promise<string[]> {
  const known = previews.get(path);
  if (known) return known;
  const made = bridge.request("ext.fs.read", { path, max_bytes: PREVIEW_BYTES }).then((found) => {
    const file = found as unknown as { text: string; binary: boolean; truncated: boolean };
    if (file.binary) throw new Error(tr("search.this_isnt_a_text_file_so"));
    return file.truncated || file.text.length > PREVIEW_COLORED ? file.text.split("\n").map(escapeHtml) : highlightLines(file.text, path);
  });
  previews.set(path, made);
  if (previews.size > PREVIEWS) previews.delete(previews.keys().next().value!);
  return made;
}

function pluginRow(group: PluginGroup, search: PluginSearch, item: PluginSearchItem, typed: string[]): Row {
  const words = item.marks ?? typed;
  return {
    key: `${group} ${item.id}`,
    icon: () => iconElement(iconMarkup(item.icon ?? "search")),
    title: marked("search-title", item.title, words),
    note: item.detail ? marked("search-detail", item.detail, words) : null,
    meta: [item.note ?? null, item.where ? marked("search-folder", item.where, words) : null],
    file: item.file,
    hits: item.text ? [h("div", { class: "search-hit" }, marked("search-hit-text", item.text, words))] : [],
    open: () => {
      Promise.resolve()
        .then(() => search.open(item))
        .catch((error: unknown) => fail(tr("search.couldnt_open_it"), error));
    },
  };
}

function settingCommand(page: PageId, where: string, title: string, words: string, find: string): Command {
  return { key: `setting ${page} ${title}`, title, where, words, icon: ICONS.sliders, open: () => openSettingsPage(page, undefined, find) };
}

function commandList(): Command[] {
  const km = store.keymap!;
  const labels = (list: Binding[]) => workingLabels(km, list).join(" / ");
  const own = new Map<string, Command & { bindings: Binding[] }>();
  const wordsOf = new Map(namedActions().map(({ id, words }) => [id, words]));
  km.commands.forEach(({ command, bindings }, index) => {
    if (isSearchCommand(command.command) || !isListedAction(command.command)) return;
    const id = resolveActionId(command.command);
    const known = own.get(id);
    if (known) known.bindings.push(...bindings);
    else own.set(id, { key: `command ${command.command}`, title: command.description || command.command, where: "", words: `${command.command} ${wordsOf.get(id) ?? ""}`, icon: ICONS.bolt, bindings: [...bindings], open: () => hooks.runCommand(index) });
  });
  const pages = settingsPages();
  const titleOfPage = (id: PageId) => tr("search.settings", { title: pages.find((page) => page.id === id)!.title });
  return [
    ...[...km.actions].flatMap(([action, bindings]) => (KEY_LABELS[action] && action !== "remote_image_paste" ? [{ key: `action ${action}`, title: KEY_LABELS[action], where: keyText(labels(bindings)), keys: labels(bindings), words: action, icon: ICONS.bolt, open: () => chooseAction(action) }] : [])),
    { key: "menu schedules", title: tr("search.schedules"), where: "", words: "schedules", icon: ICONS.bolt, open: () => hooks.menu("schedules") },
    { key: "menu claude-usage", title: tr("search.claude_usage"), where: "", words: "claude-usage", icon: ICONS.bolt, open: () => hooks.menu("claude-usage") },
    ...agentChoices().flatMap(([agent, name]) => (agent === defaultAgent() ? [] : [{ key: `agent ${agent}`, title: tr("window.new_tab_with", { agent: name }), where: "", words: agent, icon: ICONS.sparkle, open: () => openAgentTab(agent) }])),
    ...[...own.values()].map((command) => ({ ...command, where: keyText(labels(command.bindings)), keys: labels(command.bindings) })),
    ...namedActions().flatMap(({ id, title, words }) => (own.has(id) || isSearchCommand(id) || !isListedAction(id) || CORE_ACTIONS.some((prefix) => id.startsWith(prefix)) ? [] : [{ key: `command ${id}`, title, where: "", words: `${id} ${words}`, icon: ICONS.bolt, open: () => hooks.pluginAction(id) }])),
    ...pages.map((page) => settingCommand(page.id, tr("search.settings_2", { group: page.group }), page.title, page.words, "")),
    ...[tr("search.theme"), tr("search.accent_color"), tr("search.agent_integrations")].map((title) => settingCommand("handler", titleOfPage("handler"), title, "", "")),
    ...handlerGroups().flatMap((group) => group.items.map((item) => settingCommand("handler", titleOfPage("handler"), item.label, `${item.key} ${group.title} ${item.help ?? ""}`, item.label))),
    ...CLAUDE_GROUPS.flatMap((group) => group.items.map((item) => settingCommand("claude", titleOfPage("claude"), item.label, `${item.key} ${group.title} ${item.help}`, item.label))),
  ];
}

function matchCommands(commands: Command[], words: string[]): Command[] {
  const needles = words.map((word) => word.toLowerCase());
  if (needles.length === 0) return commands;
  return commands
    .flatMap((command) => {
      const title = command.title.toLowerCase();
      const whole = `${title} ${command.where} ${command.words}`.toLowerCase();
      if (!needles.every((word) => whole.includes(word) || (command.keys && keyMatches(command.keys, word)))) return [];
      return [{ command, rank: title.startsWith(needles[0]!) ? 0 : needles.every((word) => title.includes(word)) ? 1 : 2 }];
    })
    .sort((a, b) => a.rank - b.rank)
    .map(({ command }) => command);
}

function commandRow(command: Command, words: string[]): Row {
  return {
    key: command.key,
    icon: () => iconElement(command.icon),
    title: marked("search-title", command.title, words),
    meta: [marked("search-folder", command.where, words)],
    open: command.open,
  };
}

export function openSearch(first: Scope = "all"): void {
  runAction(first === "all" ? "search" : `search:${first}`);
}

export function showSearch(asked = "all"): void {
  const first = [...scopes(), ...PLACE_SCOPES].find(([scope]) => scope === asked)?.[0] ?? "all";
  if (opened) {
    opened.choose(first);
    return;
  }
  const field = textField("", tr("search.search"));
  const chips = h("div", { class: "search-chips" });
  const list = h("div", { class: "search-results" });
  const preview = h("div", { class: "search-preview", hidden: "" });
  const footer = h("div", { class: "search-footer" });
  const panel = h("div", { class: "search-panel", role: "dialog", "aria-label": tr("search.search") }, h("div", { class: "search-input" }, iconElement(ICONS.search), field.element), chips, list, preview, footer);
  const tabId = store.focusedTab()?.tab_id ?? null;
  const root = workFolder(store.snapshot, tabId);
  const commands = commandList();
  let scope = first;
  let typed = "";
  let words: string[] = [];
  let sections: Section[] = [];
  let finding: Group[] = [];
  let selected: string | null = null;
  let files = root ? (fileLists.get(root)?.files ?? null) : null;
  let recent: Chat[] | null = null;
  let places = store.snapshot ? placeItems(store.snapshot) : [];
  let timers: ReturnType<typeof setTimeout>[] = [];
  let waiting = false;
  let moved = false;
  let entered = false;
  let indexing: number | null = null;
  let seq = 0;
  let asking = new AbortController();
  let pointer = "";
  let previewOn = prefs.getItem(PREVIEW_KEY) !== "off";
  let previewed = "";
  let screenTimer: ReturnType<typeof setTimeout> | undefined;
  let textSearch: string | null = null;
  let putBack = () => undefined as void;
  let previewTimer: ReturnType<typeof setTimeout> | undefined;

  const wants = (group: Group) => scope === "all" || groupOf(scope) === group;
  const shown = (section: Section) => section.rows.slice(0, section.limit);
  const keys = () => sections.filter((section) => !section.old).flatMap((section) => [...shown(section).map((row) => row.key), ...(section.rows.length > section.limit ? [`more ${section.group}`] : [])]);
  const rowOf = (key: string | null) => sections.flatMap((section) => section.rows).find((row) => row.key === key);

  const put = (group: Group, rows: Row[], total = rows.length, title = groupTitle(group), problem: string | null = null) => {
    finding = finding.filter((name) => name !== group);
    const before = sections.find((section) => section.group === group);
    const limit = before && !before.old ? before.limit : scope === "all" ? (isPluginGroup(group) ? FEW_PLUGIN : FEW[group]) : MANY;
    sections = [...sections.filter((section) => section !== before), { group, title, rows, total, limit, problem, old: false }].sort((a, b) => rankOf(a.group) - rankOf(b.group));
    if (moved && keys().includes(selected ?? "")) return;
    selected = keys()[0] ?? null;
  };

  const after = (delay: number, work: () => void) => {
    if (delay === 0) work();
    else timers.push(setTimeout(work, delay));
  };

  const noteIndex = (group: keyof typeof delays, found: Indexed, again: () => Promise<void>) => {
    delays[group] = found.indexed ? 0 : UNINDEXED_MS;
    indexing = found.indexing;
    if (indexing !== null) after(INDEXING_MS, () => later(group, again));
  };

  const openEntered = () => {
    const first = sections.find((section) => !section.old && section.rows.some((row) => row.key === selected));
    if (entered && first && !finding.some((group) => rankOf(group) < rankOf(first.group))) choose(selected);
  };

  const later = (group: Group, work: () => Promise<void>) => {
    const mine = seq;
    if (!finding.includes(group)) finding.push(group);
    void work()
      .catch((error: unknown) => {
        if (mine !== seq) return;
        put(group, [], 0, groupTitle(group), tr("search.couldnt_find_it", { error: errorText(error) }));
      })
      .finally(() => {
        if (mine !== seq) return;
        paint();
        openEntered();
      });
  };

  const findChats = async (mine: number) => {
    const hits = scope === "chat" ? 3 : 1;
    const ask = async (kept: "files" | "databases") => (await bridge.request("ext.conversation.search", { query: typed, limit: CHATS, hits, kept })) as unknown as Indexed & { results: Chat[]; total: number; cancelled: boolean };
    const databases = ask("databases").catch(() => null);
    const found = await ask("files");
    if (mine !== seq) return;
    noteIndex("chat", found, () => findChats(mine));
    if (found.cancelled) return put("chat", [], 0, TITLES.chat, tr("search.stopped_because_another_window_started_searching"));
    const show = (chats: Chat[], total: number) => put("chat", chats.map((chat) => chatRow(chat, typed, hits)), total);
    show(found.results, found.total);
    paint();
    const more = await databases;
    if (mine !== seq || !more) return;
    const known = new Set(found.results.map(chatKey));
    const others = more.results.filter((chat) => !known.has(chatKey(chat)));
    if (others.length === 0) return;
    const all = [...found.results, ...others].sort((a, b) => b.last_at.localeCompare(a.last_at)).slice(0, CHATS);
    show(all, found.total + more.total);
  };

  const findPlugin = async (mine: number, group: PluginGroup) => {
    const search = pluginSearchOf(group);
    if (!search) return put(group, []);
    const found = await search.search(typed, asking.signal);
    if (mine !== seq) return;
    const { items, total, indexing: left }: PluginSearchAnswer = Array.isArray(found) ? { items: found, total: found.length } : found;
    if (left !== undefined) indexing = left;
    if (typeof left === "number") after(INDEXING_MS, () => later(group, () => findPlugin(mine, group)));
    put(group, items.map((item) => pluginRow(group, search, item, words)), total);
  };

  const findRecentChats = async (mine: number) => {
    recent ??= ((await bridge.request("ext.agent.sessions", { limit: 40 })) as unknown as { sessions: RecentSession[] }).sessions.map(recentChat);
    if (mine === seq) put("chat", recent.map((chat) => chatRow(chat, "", 0)), recent.length, tr("search.recent_conversations"));
  };

  let direct: string | null = null;
  let rest: FileName[] = [];

  const putFiles = () => {
    if (!typed) return;
    const { name, line } = spotOf(typed);
    const names = splitQuery(name);
    const found = files ? matchFiles([...files, ...rest], names) : [];
    const whole = direct && !(root && found.some((path) => `${root}/${path}` === direct)) ? [fileRow("", tabId!, direct, [], line)] : [];
    put("file", [...whole, ...found.slice(0, 500).map((path) => fileRow(root!, tabId!, path, names, line))], found.length + whole.length);
  };

  const findDirect = async (mine: number) => {
    const [found] = await bridge.findFiles([spotOf(typed).name], root);
    if (mine !== seq) return;
    direct = found && !found.folder ? found.path : null;
    putFiles();
  };

  const findRecentFiles = async (mine: number) => {
    const found = await bridge.findFiles(recentFiles(), null);
    if (mine !== seq) return;
    const paths = found.flatMap((file) => (file && !file.folder ? [file.path] : []));
    put("file", paths.map((path) => fileRow("", tabId!, path, [])), paths.length, tr("search.recent_files"));
  };

  const stopText = () => {
    if (textSearch) bridge.request("ext.fs.search.stop", { root, search_id: textSearch }).catch(() => undefined);
    textSearch = null;
  };

  const findText = async (mine: number) => {
    const id = crypto.randomUUID();
    textSearch = id;
    const found = (await bridge.request("ext.fs.search", { root, query: typed, limit: TEXT_LIMIT, search_id: id })) as unknown as { matches: { path: string; line: number; text: string }[]; truncated?: boolean; stopped?: boolean };
    if (textSearch === id) textSearch = null;
    if (mine !== seq) return;
    const unfinished = found.stopped ? tr("search.stopped_in_a_large_folder") : found.truncated ? tr("search.only_the_first_places", { count: found.matches.length }) : null;
    put("text", found.matches.map((match) => textRow(root!, tabId!, match, typed)), undefined, undefined, unfinished);
  };

  const findRest = async (mine: number) => {
    const answer = (await bridge.request("ext.fs.find", { root, words: splitQuery(spotOf(typed).name) }).catch(() => null)) as { files: string[] } | null;
    if (mine !== seq) return;
    const known = new Set(files?.map(({ path }) => path));
    rest = (answer?.files ?? []).filter((path) => !known.has(path)).map(fileName);
    putFiles();
  };

  const findRestSoon = (mine: number) => {
    if (typed.length >= SLOW_LETTERS && fileLists.get(root!)?.partial) after(REST_MS, () => later("file", () => findRest(mine)));
  };

  const findFiles = async (mine: number) => {
    files = await readFiles(root!);
    if (mine !== seq) return;
    putFiles();
    findRestSoon(mine);
  };


  const find = () => {
    const mine = ++seq;
    stopText();
    timers.forEach(clearTimeout);
    timers = [];
    asking.abort();
    asking = new AbortController();
    typed = field.value().normalize("NFC").trim();
    words = splitQuery(typed);
    const slow = typed.length >= SLOW_LETTERS ? (["text", "chat", ...pluginGroups()] as const).filter((group) => wants(group) && (group !== "text" || (root && tabId))) : [];
    sections = sections.filter(({ group, title, problem }) => !problem && title === groupTitle(group) && slow.some((name) => name === group)).map((section) => ({ ...section, old: true }));
    finding = [...slow];
    selected = null;
    moved = false;
    entered = false;
    waiting = false;
    indexing = null;
    direct = null;
    rest = [];
    if (wants("place")) {
      if (scope === "all" && !typed) put("place", recentItems(places).map((item) => placeRow(item, [])), undefined, tr("search.recent_tabs"));
      else put("place", findItems(places, words, isPlaceScope(scope) ? scope : null).map((item) => placeRow(item, words)));
    }
    if (wants("command") && (typed || scope === "command")) put("command", matchCommands(commands, words).map((command) => commandRow(command, words)));
    if (!typed && scope === "all") put("query", pastQueries().map(queryRow));
    if (!typed && tabId && wants("file")) later("file", () => findRecentFiles(mine));
    if (typed && tabId && wants("file")) {
      if (/^~?\//.test(typed)) later("file", () => findDirect(mine));
      else if (root && files) {
        putFiles();
        findRestSoon(mine);
      }
      else if (root) later("file", () => findFiles(mine));
    }
    if (!typed && wants("chat")) later("chat", () => findRecentChats(mine));
    for (const group of slow) {
      if (isPluginGroup(group)) after(pluginSearchOf(group)?.delay?.() ?? TEXT_MS, () => later(group, () => findPlugin(mine, group)));
      else if (group === "text") after(TEXT_MS, () => later(group, () => findText(mine)));
      else after(delays[group], () => later(group, () => findChats(mine)));
    }
    if (finding.length > 0) {
      after(WAITING_MS, () => {
        waiting = true;
        paint();
      });
    }
    paint();
    list.scrollTop = 0;
  };

  const rowElement = (row: Row): HTMLElement => {
    const element = h(
      "button",
      { class: `search-row${row.key === selected ? " selected" : ""}`, type: "button", tabindex: "-1", dataset: { key: row.key } },
      h("div", { class: "search-row-head" }, row.icon(), row.title.cloneNode(true), row.note?.cloneNode(true), h("span", { class: "search-meta" }, ...row.meta.map((part) => (typeof part === "string" ? h("span", {}, part) : part?.cloneNode(true))))),
      ...(row.hits ?? []).map((hit) => hit.cloneNode(true)),
    );
    on(element, "click", (event) => {
      const hit = (event.target as HTMLElement).closest(".search-hit");
      choose(row.key, hit ? [...(event.currentTarget as HTMLElement).querySelectorAll(".search-hit")].indexOf(hit) : undefined);
    });
    return element;
  };

  const sectionNodes = (section: Section): HTMLElement[] => {
    if (section.rows.length === 0 && !section.problem) return [];
    const rest = section.rows.length - section.limit;
    const more = h("button", { class: `search-row search-more${selected === `more ${section.group}` ? " selected" : ""}`, type: "button", tabindex: "-1", dataset: { key: `more ${section.group}` } }, tr("search.show_more"));
    on(more, "click", () => choose(`more ${section.group}`));
    return [
      h("div", { class: "search-group", dataset: { key: `group ${section.group}` } }, section.title, typed && section.total > 0 ? h("span", { class: "search-count" }, formatNumber(section.total)) : null),
      ...(section.problem ? [h("div", { class: "search-status", dataset: { key: `problem ${section.group}` } }, section.problem)] : []),
      ...shown(section).map(rowElement),
      ...(rest > 0 ? [more] : section.total > section.rows.length ? [h("div", { class: "search-status", dataset: { key: `rest ${section.group}` } }, tr("search.showing_of", { total: section.total, count: section.rows.length }))] : []),
    ];
  };

  const bottomLine = (): string | null => {
    if (indexing !== null) return tr("search.indexing", { indexing });
    if (finding.length > 0) return waiting ? tr("search.searching", { names: finding.map(groupTitle).join(", ") }) : null;
    if (sections.some((section) => section.rows.length > 0 || section.problem)) return null;
    if (typed && typed.length < SLOW_LETTERS && (isPluginGroup(scope) || ["text", "chat"].includes(scope))) return tr("search.enter_at_least_two_characters");
    if ((scope === "file" || scope === "text") && !root) return tr("search.this_tab_has_no_working_folder");
    if (typed) return tr("search.no_results");
    if (scope === "file") return tr("search.finds_files_in_by_name", { root: shortenHome(root!) });
    if (scope === "text") return tr("search.finds_text_in_files_in", { root: shortenHome(root!) });
    if (isPluginGroup(scope)) return pluginSearchOf(scope)?.empty?.() ?? tr("search.nothing_to_show_here");
    return tr("search.nothing_to_show_here");
  };

  const talkNodes = ({ lines, waiting }: PaneTalk, pane: PaneInfo | undefined): HTMLElement[] => {
    const status = pane?.agent_limit ? "limit" : pane?.agent_status;
    const told = status === "working" || status === "blocked" || status === "limit" ? STATUS_LABEL[status] : null;
    return [
      ...lines.filter(({ who, text }, at) => at < lines.length - 1 || who !== "tool" || text !== waiting).map(({ who, text }) => {
        const body = h("div", { class: `chat-read-text${who === "claude" ? "" : " plain"}` });
        if (who === "claude") body.innerHTML = renderMarkdown(text);
        else body.textContent = text;
        return h("div", { class: `chat-read-message ${who}` }, who === "tool" ? null : h("div", { class: "chat-read-who" }, who === "notice" ? tr("chat.sent_automatically") : whoOf({ who }, { agent: pane?.agent ?? undefined })), body);
      }),
      ...(told ? [h("div", { class: `search-screen-status ${status}` }, [told, waiting].filter(Boolean).join(" · "))] : []),
    ];
  };

  const showPluginPane = (paneId: string, body: HTMLElement) => {
    const { element } = rendererFor(paneId, "plugin");
    if (element.closest("#panes")) {
      body.replaceChildren(h("div", { class: "search-status" }, tr("search.this_pane_is_on_the_screen")));
      return;
    }
    body.classList.add("plugin");
    body.inert = true;
    body.replaceChildren(element);
    putBack = () => {
      putBack = () => undefined;
      if (body.contains(element)) document.getElementById("holder")!.appendChild(element);
    };
  };

  const showScreen = async (item: Item, now: string) => {
    const paneId = item.paneId!;
    const kind = store.pane(paneId)?.kind;
    const chat = kind === "agent";
    const body = h("div", { class: `search-screen${chat ? " chat" : ""}` });
    preview.replaceChildren(h("div", { class: "search-preview-head" }, h("span", { class: "search-title" }, item.title), h("span", { class: "search-detail" }, [item.workspaceLabel, item.detail || item.subtitle].filter(Boolean).join(" · "))), body);
    if (kind === "plugin") return showPluginPane(paneId, body);
    let drawn = "";
    const draw = (read: string) => {
      const pane = store.pane(paneId);
      const next = `${read} ${chat ? `${pane?.agent_status} ${!!pane?.agent_limit}` : ""}`;
      if (next === drawn) return;
      const down = drawn === "" || preview.scrollTop + preview.clientHeight >= preview.scrollHeight - 4;
      drawn = next;
      const nodes = chat ? talkNodes(JSON.parse(read) as PaneTalk, pane) : read ? [h("div", {}, read)] : [];
      body.replaceChildren(...(nodes.length > 0 ? nodes : [h("div", { class: "search-status" }, tr("search.nothing_on_the_screen"))]));
      if (down) preview.scrollTop = preview.scrollHeight;
    };
    const known = screens.get(paneId);
    if (known !== undefined) draw(known);
    for (;;) {
      const read = await (chat
        ? bridge.request("ext.pane.talk", { pane_id: paneId, count: TALK_LINES }).then((found) => JSON.stringify({ lines: found.lines, waiting: found.waiting }))
        : bridge.request("pane.read", { pane_id: paneId, source: "visible", format: "text" }).then((found) => (found as unknown as { read: { text: string } }).read.text.replace(/\s+$/, ""))
      ).catch(() => null);
      if (previewed !== now) return;
      if (read === null) {
        drawn = "";
        body.replaceChildren(h("div", { class: "search-status" }, tr("search.this_pane_cant_be_previewed")));
      } else {
        draw(read);
        screens.delete(paneId);
        screens.set(paneId, read);
        if (screens.size > SCREENS) screens.delete(screens.keys().next().value!);
      }
      await new Promise((resolve) => (screenTimer = setTimeout(resolve, SCREEN_MS)));
      if (previewed !== now) return;
    }
  };

  const showPreview = async () => {
    if (previewOn && selected === null && finding.length > 0) return;
    const row = previewOn ? rowOf(selected) : undefined;
    const spot = row?.file;
    const now = row ? (spot ? `${spot.path}:${spot.line ?? ""}` : row.key) : "";
    if (now === previewed) return;
    previewed = now;
    clearTimeout(screenTimer);
    putBack();
    if (!row) {
      preview.replaceChildren();
      return;
    }
    if (row.item?.paneId) return showScreen(row.item, now);
    if (!spot) {
      preview.replaceChildren(h("div", { class: "search-preview-head" }, row.title.cloneNode(true), row.note?.cloneNode(true)), ...(row.hits ?? []).map((hit) => hit.cloneNode(true)));
      return;
    }
    const lines = await previewLines(spot.path).catch((error: unknown) => errorText(error));
    if (previewed !== now) return;
    if (typeof lines === "string") {
      preview.replaceChildren(h("div", { class: "search-status" }, lines));
      return;
    }
    const start = Math.max(0, (spot.line ?? 1) - PREVIEW_LINES / 2);
    const rows = lines.slice(start, start + PREVIEW_LINES).map((html, index) => {
      const line = start + index + 1;
      const code = h("span", { class: "search-code" });
      code.innerHTML = html;
      const row = h("div", { class: `search-line${line === spot.line ? " now" : ""}` }, h("span", { class: "search-line-number" }, String(line)), code);
      row.addEventListener("click", () => {
        rememberQuery(typed);
        opened?.layer.close();
        openSpot(tabId!, { path: spot.path, line });
      });
      return row;
    });
    preview.replaceChildren(...(rows.length > 0 ? rows : [h("div", { class: "search-status" }, tr("search.this_line_cant_be_previewed"))]));
    const target = spot.line === null ? undefined : rows[spot.line - 1 - start];
    preview.scrollTop = target ? target.offsetTop - preview.clientHeight / 2 : 0;
  };

  const schedulePreview = () => {
    panel.classList.toggle("previewing", previewOn);
    panel.classList.toggle("bare", previewOn && !rowOf(selected)?.file && !rowOf(selected)?.item?.paneId);
    preview.hidden = !previewOn;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => void showPreview(), PREVIEW_MS);
  };

  const paint = () => {
    const group = groupOf(scope);
    const chip = ([name, label]: [Scope, string], on_: boolean) => {
      const button = h("button", { class: `search-chip${on_ ? " active" : ""}`, type: "button", tabindex: "-1", dataset: { key: name } }, label);
      on(button, "click", () => setScope(name));
      return button;
    };
    patch(chips, [...scopes().map((entry) => chip(entry, entry[0] === group)), ...(group === "place" ? [h("span", { class: "search-chip-rule" }), ...PLACE_SCOPES.map((entry) => chip(entry, entry[0] === scope))] : [])]);
    const line = bottomLine();
    const found = sections.flatMap(sectionNodes);
    if (found.length > 0 || line || finding.length === 0) patch(list, [...found, line ? h("div", { class: "search-status", dataset: { key: "line" } }, line) : null]);
    schedulePreview();
    const item = rowOf(selected)?.item;
    const hint = (key: string, label: string) => h("span", {}, h("kbd", {}, keySigns(key)), label);
    showPart();
    patch(footer, [hint("Enter", tr("search.open_2")), hint("Tab", tr("search.type")), ...(item?.tabId ? [hint("⌃R", tr("search.rename_tab")), hint("⌦", tr("search.close_tab"))] : []), hint("⌃O", previewOn ? tr("search.hide_preview") : tr("search.show_preview"))]);
  };

  const rowText = (nodes: (Node | string | null)[]) => nodes.map((node) => (typeof node === "string" ? node : node?.textContent)?.trim()).filter(Boolean).join(" · ");
  const showPart = () =>
    steadyPart("search", "", panel, () => ({
      query: field.value(),
      groups: sections.map((section) => ({ title: section.title, total: section.total, rows: shown(section).map((row) => ({ key: row.key, title: row.title.textContent?.trim() ?? "", detail: rowText(row.meta ?? []) })) })),
      selected,
      setQuery: (text) => {
        field.element.value = text;
        input();
      },
      select: (key) => select(key),
      open: (key) => choose(key),
      close: () => layer.close(),
    }));

  const setScope = (next: Scope) => {
    scope = next;
    find();
  };

  const select = (key: string | undefined) => {
    if (!key) return;
    selected = key;
    moved = true;
    paint();
    const element = [...list.querySelectorAll<HTMLElement>(".search-row")].find((row) => row.dataset.key === key);
    if (key === keys()[0]) list.scrollTop = 0;
    else element?.scrollIntoView({ block: "nearest" });
  };

  const move = (delta: number, wrap: boolean) => {
    entered = false;
    const all = keys();
    if (all.length === 0) return;
    const at = all.indexOf(selected ?? "") + delta;
    select(all[wrap ? (at + all.length) % all.length : Math.max(0, Math.min(all.length - 1, at))]);
  };

  const choose = (key: string | null, hit?: number) => {
    const section = sections.find((candidate) => key === `more ${candidate.group}`);
    if (section) {
      const next = section.rows[section.limit]!.key;
      section.limit += MORE;
      select(next);
      return;
    }
    const row = rowOf(key);
    if (!row || !opened) return;
    if (row.fill !== undefined) {
      field.element.value = row.fill;
      field.element.focus();
      find();
      return;
    }
    rememberQuery(typed);
    opened.layer.close();
    row.open(hit);
  };

  const closeTabOf = (item: Item) => {
    const agents = places.filter((other) => other.kind === "agent" && other.tabId === item.tabId).length;
    confirmDialog(tr("search.close", { value: `「${item.title}」` }), agents > 1 ? tr("search.agent_in_this_tab_will_close", { agents }) : "", () => {
      bridge.request("tab.close", { tab_id: item.tabId }).catch((error: unknown) => fail(tr("search.couldnt_close_the_tab"), error));
    });
  };

  const refreshPlaces = (snapshot: SessionSnapshot) => {
    places = placeItems(snapshot);
    const section = sections.find((candidate) => candidate.group === "place");
    if (!section) return;
    const all = keys();
    const now = new Map(places.map((item) => [`place ${item.key}`, item]));
    section.rows = section.rows.flatMap((row) => {
      const item = now.get(row.key);
      return item ? [placeRow(item, words)] : [];
    });
    section.total = section.rows.length;
    const left = keys();
    if (selected && !left.includes(selected)) selected = all.slice(all.indexOf(selected)).find((key) => left.includes(key)) ?? left.at(-1) ?? null;
    paint();
  };

  const input = () => {
    if (field.value().normalize("NFC").trim() !== typed) find();
  };

  const handleKey = (event: KeyboardEvent): boolean => {
    if (event.isComposing) return false;
    const ctrl = event.ctrlKey && !event.metaKey && !event.altKey;
    const item = rowOf(selected)?.item;
    if (event.key === "Escape" || (ctrl && ["KeyC", "KeyG"].includes(event.code))) opened?.layer.close();
    else if (event.key === "Enter") {
      if (selected === null && finding.length > 0) entered = true;
      else choose(selected);
    }
    else if (event.key === "ArrowDown" || (ctrl && ["KeyN", "KeyJ"].includes(event.code))) move(1, true);
    else if (event.key === "ArrowUp" || (ctrl && ["KeyP", "KeyK"].includes(event.code))) move(-1, true);
    else if (event.key === "PageDown") move(8, false);
    else if (event.key === "PageUp") move(-8, false);
    else if (event.key === "Tab") {
      const all = scopes();
      const at = all.findIndex(([name]) => name === groupOf(scope)) + (event.shiftKey ? -1 : 1);
      setScope(all[(at + all.length) % all.length]![0]);
    } else if (event.key === "Backspace" && field.value() === "" && scope !== "all") setScope("all");
    else if (event.metaKey && event.code === "KeyK") field.element.select();
    else if (ctrl && event.code === "KeyR" && item?.tabId) renameTab(item.tabId);
    else if (ctrl && event.code === "KeyO") {
      previewOn = !previewOn;
      prefs.setItem(PREVIEW_KEY, previewOn ? "on" : "off");
      paint();
    }
    else if (event.key === "Delete" && item?.tabId && field.element.selectionStart === field.value().length) closeTabOf(item);
    else if (field.handleKey(event)) input();
    else return false;
    return true;
  };

  field.element.addEventListener("input", input);
  field.element.addEventListener("beforeinput", (event) => {
    const sigil = event.data ? SIGILS[event.data] : undefined;
    if (!sigil || field.value() !== "" || (scope !== "all" && groupOf(scope) !== "place")) return;
    event.preventDefault();
    setScope(sigil);
  });
  panel.addEventListener("mousedown", (event) => {
    if (event.target !== field.element) event.preventDefault();
  });
  list.addEventListener("mousemove", (event) => {
    const at = `${event.screenX} ${event.screenY}`;
    const key = (event.target as HTMLElement).closest<HTMLElement>(".search-row")?.dataset.key;
    if (at === pointer) return;
    pointer = at;
    if (!key || key === selected) return;
    selected = key;
    moved = true;
    paint();
  });

  const unsubscribe = host().onSnapshot(refreshPlaces);
  const unwatch = onPartsChanged((name) => name === "search" && showPart());
  const layer = pushLayer({
    element: panel,
    kind: "search",
    handleKey,
    focus: () => focusPart("search", "") || field.element.focus(),
    onClose: () => {
      endPart("search", "");
      timers.forEach(clearTimeout);
      clearTimeout(previewTimer);
      clearTimeout(screenTimer);
      putBack();
      stopText();
      previewed = "";
      previews.clear();
      asking.abort();
      seq += 1;
      unsubscribe();
      unwatch();
      opened = null;
    },
  });
  layer.element.classList.add("search-backdrop");
  opened = {
    layer,
    choose: (next) => {
      if (next !== "all") setScope(next);
      field.element.select();
    },
  };
  for (const { key, search } of pluginSearches()) {
    try {
      search.opened?.();
    } catch (error) {
      reportPluginError(key.split("/")[0]!, "search opened", error);
    }
  }
  if (root && tabId) {
    readFiles(root)
      .then((found) => {
        const changed = files !== found;
        files = found;
        if (!changed || !opened || opened.layer !== layer || !wants("file")) return;
        putFiles();
        paint();
      })
      .catch(() => undefined);
  }
  find();
}
