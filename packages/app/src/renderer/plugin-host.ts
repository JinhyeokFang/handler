import { bridgeOf, isHere } from "./far-panes.js";
import { tr } from "@handler/shared/i18n";
import { setGivenAgentNames } from "@handler/shared/agent-names";
import type { PluginConfigKey, PluginPaneInfo, AgentUiAsk } from "@handler/shared";
import { MIDDLE_ORDER, type AppActionHandler, type Dispose, type HostApi, type InvocationContext, type PluginActionOptions, type PluginAppEntry, type PluginBadge, type PluginAgentProfiles, type PluginDashboardPage, type PluginMenuItem, type PluginMissingMember, type PluginNewTaskOption, type PluginScreen, type PluginSearch, type PluginSection, type PluginSectionSlot, type PluginSettingsPage, type PluginSide, type PluginTabEntry, type PluginTabMenu, type PluginTalkLine, type PluginTalkLines, type PluginTaskSection, type PluginTeamButton, type PluginTeamField, type PluginTeamMember, type PluginTeamRecords, type PluginTeamWork, type PluginTeamWorkList, type PluginTextMenu, type PluginView, type PluginViewContext, type PluginViewFactory, type PluginViewOptions, type PluginWaiting, type PluginWaitingList, type TabBarItem } from "@handler/shared/plugin-api";
import type { MenuItem } from "./layers.js";
import { placeOf } from "./plugin-place.js";

export type { AppActionHandler, HostApi, InvocationContext, PluginView, PluginViewContext, PluginViewFactory, TabBarItem } from "@handler/shared/plugin-api";

export interface NamedAction {
  id: string;
  title: string;
  words: string;
}

export interface PluginKey {
  key: string | string[];
  action: string;
  title: string;
  fromUser: boolean;
}

export interface PluginKeyField {
  field: string;
  action: string;
  title: string;
  defaultKey: string;
}

interface Owned<T> {
  pluginId: string;
  value: T;
}

export interface RegisteredSection {
  key: string;
  pluginId: string;
  slot: PluginSectionSlot;
  section: PluginSection;
}

const views = new Map<string, PluginViewFactory>();
const tabEntries = new Map<string, Owned<PluginTabEntry>>();
const actions = new Map<string, AppActionHandler>();
const named = new Map<string, NamedAction>();
const tabBarItems = new Map<string, TabBarItem>();
const screens = new Map<string, Owned<PluginScreen>>();
const badges = new Map<string, PluginBadge>();
const sections = new Map<string, RegisteredSection>();
const sides = new Map<string, Owned<PluginSide>>();
const searches = new Map<string, Owned<PluginSearch>>();
const pages = new Map<string, Owned<PluginDashboardPage>>();
const taskSections = new Map<string, Owned<PluginTaskSection>>();
const waitings = new Map<string, Owned<PluginWaitingList>>();
const teamWorks = new Map<string, Owned<PluginTeamWorkList>>();
const teamRecords = new Map<string, Owned<PluginTeamRecords>>();
const talkLines = new Map<string, Owned<PluginTalkLines>>();
const tabMenus = new Map<string, Owned<PluginTabMenu>>();
const textMenus = new Map<string, Owned<PluginTextMenu>>();
const newTaskOptions = new Map<string, Owned<PluginNewTaskOption>>();
const teamFields = new Map<string, Owned<PluginTeamField>>();
const agentProfiles = new Map<string, PluginAgentProfiles>();
const settingsPages = new Map<string, Owned<PluginSettingsPage>>();
const statuses = new Map<string, HTMLElement>();
const screenActions = new Set<string>();
const unlistedActions = new Set<string>();
let aliases = new Map<string, string>();
let actionAliases = new Map<string, string>();
let withoutTools = new Set<string>();
let configRows: { plugin: string; row: PluginConfigKey }[] = [];
let manifestActions: (NamedAction & { key: string | string[] | null; fromUser: boolean })[] = [];
let keyFields: PluginKeyField[] = [];
let hostApi: HostApi | null = null;

function listeners(): { add(run: Dispose): Dispose; call(): void } {
  const all = new Set<Dispose>();
  return {
    add(run) {
      all.add(run);
      return () => all.delete(run);
    },
    call() {
      for (const run of [...all]) run();
    },
  };
}

const tabBarListeners = listeners();
const viewListeners = listeners();
const screenListeners = listeners();
const sectionListeners = listeners();
const sideListeners = listeners();
const pageListeners = listeners();
const taskListeners = listeners();
const statusListeners = listeners();
const workListeners = listeners();
const profileListeners = listeners();
const settingsPageListeners = listeners();

export const onTabBarItemsChanged = tabBarListeners.add;
export const onPluginViewsChanged = viewListeners.add;
export const onPluginScreensChanged = screenListeners.add;
export const onSectionsChanged = sectionListeners.add;
export const onPluginSidesChanged = sideListeners.add;
export const onDashboardPagesChanged = pageListeners.add;
export const onTaskSectionsChanged = taskListeners.add;
export const onStatusesChanged = statusListeners.add;
export const onPluginWorkChanged = workListeners.add;
export const pluginWorkChanged = workListeners.call;
export const onAgentProfilesChanged = profileListeners.add;
export const onSettingsPagesChanged = settingsPageListeners.add;

function own<T>(map: Map<string, T>, key: string, value: T, changed: () => void = () => undefined): Dispose {
  map.set(key, value);
  changed();
  return () => {
    if (map.get(key) !== value) return;
    map.delete(key);
    changed();
  };
}

export function pluginConfigRows(): { plugin: string; row: PluginConfigKey }[] {
  return configRows;
}

export function setPluginEntries(entries: PluginAppEntry[]): void {
  setGivenAgentNames(entries.flatMap((entry) => entry.agents ?? []));
  configRows = entries.flatMap((entry) => (entry.config_keys ?? []).map((row) => ({ plugin: entry.name, row })));
  withoutTools = new Set(entries.filter((entry) => entry.missing_tools.length > 0).map((entry) => entry.plugin_id));
  aliases = new Map(entries.flatMap((entry) => entry.aliases.map((alias) => [alias, entry.plugin_id])));
  const own = new Set(entries.flatMap((entry) => entry.actions.map((action) => `${entry.plugin_id}.${action.id}`)));
  actionAliases = new Map(entries.flatMap((entry) => entry.actions.flatMap((action) => (action.aliases ?? []).filter((alias) => !own.has(alias)).map((alias) => [alias, `${entry.plugin_id}.${action.id}`]))));
  manifestActions = entries.flatMap((entry) => entry.actions.map((action) => ({ id: `${entry.plugin_id}.${action.id}`, title: action.title, words: entry.name, key: action.key, fromUser: action.key_from_user === true })));
  keyFields = entries.flatMap((entry) => entry.actions.flatMap((action) => (action.config_key ? [{ field: action.config_key, action: `${entry.plugin_id}.${action.id}`, title: action.title, defaultKey: action.default_key ?? "" }] : [])));
}

export function resolvePluginId(id: string): string {
  return aliases.get(id) ?? id;
}

export function resolveActionId(actionId: string): string {
  const renamed = actionAliases.get(actionId);
  if (renamed) return renamed;
  for (const [alias, id] of aliases) if (actionId.startsWith(`${alias}.`)) return `${id}${actionId.slice(alias.length)}`;
  return actionId;
}

export function pluginLacksTool(pluginId: string): boolean {
  return withoutTools.has(pluginId);
}

export function lacksTool(actionId: string): boolean {
  const resolved = resolveActionId(actionId);
  return [...withoutTools].some((id) => resolved.startsWith(`${id}.`));
}

export interface PluginFault {
  what: string;
  text: string;
  place: string | null;
  at: number;
}

const faults = new Map<string, PluginFault>();
let faultTold: (pluginId: string, fault: PluginFault) => void = () => undefined;

export function onPluginFault(run: typeof faultTold): void {
  faultTold = run;
}

export function pluginFault(pluginId: string): PluginFault | null {
  return faults.get(pluginId) ?? null;
}

export function forgetFault(pluginId: string): void {
  faults.delete(pluginId);
}

export function reportPluginError(pluginId: string, what: string, error: unknown, at: string | null = null): void {
  console.error(`plugin ${pluginId}: ${what}`, error);
  const fault = { what, text: error instanceof Error ? error.message : String(error), place: at ?? placeOf(error), at: Date.now() };
  faults.set(pluginId, fault);
  faultTold(pluginId, fault);
}

export function guarded<T extends object>(pluginId: string, value: T): T {
  return new Proxy(value, {
    get(target, name) {
      const found = Reflect.get(target, name, target) as unknown;
      if (typeof found !== "function") return found;
      return (...args: unknown[]) => {
        try {
          const answer = (found as (...given: unknown[]) => unknown).apply(target, args);
          return answer instanceof Promise ? answer.catch((error: unknown) => reportPluginError(pluginId, String(name), error)) : answer;
        } catch (error) {
          reportPluginError(pluginId, String(name), error);
          return undefined;
        }
      };
    },
  });
}

export function brokenPart(text: string): HTMLElement {
  const element = document.createElement("div");
  element.className = "plugin-view-missing";
  element.textContent = text;
  return element;
}

export function registerPluginView(pluginId: string, entrypointId: string, factory: PluginViewFactory, { tab }: PluginViewOptions = {}): Dispose {
  const key = `${pluginId}/${entrypointId}`;
  const offTab = tab ? own(tabEntries, key, { pluginId, value: tab }) : null;
  const offView = own(views, key, factory, viewListeners.call);
  return () => {
    offTab?.();
    offView();
  };
}

export function pluginTabEntries(): { key: string; pluginId: string; entrypoint: string; tab: PluginTabEntry }[] {
  return listed(tabEntries).map(({ key, pluginId, value }) => ({ key, pluginId, entrypoint: key.slice(pluginId.length + 1), tab: value }));
}

export function registerAppAction(actionId: string, handler: AppActionHandler, options: PluginActionOptions = {}): Dispose {
  const offHandler = own(actions, actionId, handler);
  if (options.screen) screenActions.add(actionId);
  else screenActions.delete(actionId);
  if (options.listed === false) unlistedActions.add(actionId);
  else unlistedActions.delete(actionId);
  const offName = options.title ? own(named, actionId, { id: actionId, title: options.title, words: options.words ?? "" }) : null;
  return () => {
    offHandler();
    offName?.();
  };
}

export function isScreenAction(actionId: string): boolean {
  return screenActions.has(resolveActionId(actionId));
}

export function isListedAction(actionId: string): boolean {
  return !unlistedActions.has(resolveActionId(actionId));
}

export function setTabBarItem(key: string, item: TabBarItem | null): Dispose {
  if (item) return own(tabBarItems, key, item, tabBarListeners.call);
  if (tabBarItems.delete(key)) tabBarListeners.call();
  return () => undefined;
}

export function tabBarPluginItems(): TabBarItem[] {
  return [...tabBarItems.values()];
}

export function registerPluginScreen(pluginId: string, screen: PluginScreen): Dispose {
  return own(screens, `${pluginId}/${screen.id}`, { pluginId, value: screen }, screenListeners.call);
}

export function pluginScreens(): { key: string; pluginId: string; screen: PluginScreen; order: number; badge: PluginBadge | null }[] {
  return [...screens]
    .map(([key, { pluginId, value }]) => ({ key, pluginId, screen: value, order: value.order ?? MIDDLE_ORDER, badge: badges.get(key) ?? null }))
    .sort((a, b) => a.order - b.order || a.key.localeCompare(b.key));
}

export function setPluginBadge(key: string, badge: PluginBadge | null): void {
  if (badge && badge.count > 0) badges.set(key, badge);
  else if (!badges.delete(key)) return;
  screenListeners.call();
}

export function registerPluginSection(pluginId: string, slot: PluginSectionSlot, section: PluginSection): Dispose {
  const key = `${slot}/${pluginId}/${section.id}`;
  return own(sections, key, { key, pluginId, slot, section }, sectionListeners.call);
}

export function sectionsOf(slot: PluginSectionSlot): RegisteredSection[] {
  return [...sections.values()].filter((entry) => entry.slot === slot).sort((a, b) => (a.section.order ?? MIDDLE_ORDER) - (b.section.order ?? MIDDLE_ORDER) || a.key.localeCompare(b.key));
}

export function registerPluginSide(pluginId: string, side: PluginSide): Dispose {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(side.id)) throw new Error(tr("plugins.a_side_view_id_can_contain", { id: side.id }));
  return own(sides, `${pluginId}/${side.id}`, { pluginId, value: side }, sideListeners.call);
}

export function pluginSides(): { key: string; pluginId: string; side: PluginSide }[] {
  return [...sides]
    .map(([key, { pluginId, value }]) => ({ key, pluginId, side: value }))
    .sort((a, b) => (a.side.order ?? MIDDLE_ORDER) - (b.side.order ?? MIDDLE_ORDER) || a.key.localeCompare(b.key));
}

function listed<T extends { order?: number }>(map: Map<string, Owned<T>>): { key: string; pluginId: string; value: T }[] {
  return [...map].map(([key, { pluginId, value }]) => ({ key, pluginId, value })).sort((a, b) => (a.value.order ?? MIDDLE_ORDER) - (b.value.order ?? MIDDLE_ORDER) || a.key.localeCompare(b.key));
}

export function registerPluginDashboardPage(pluginId: string, page: PluginDashboardPage): Dispose {
  return own(pages, `${pluginId}/${page.id}`, { pluginId, value: page }, pageListeners.call);
}

export function pluginDashboardPages(): { key: string; pluginId: string; value: PluginDashboardPage }[] {
  return listed(pages);
}

export function registerPluginTaskSection(pluginId: string, section: PluginTaskSection): Dispose {
  return own(taskSections, `${pluginId}/${section.id}`, { pluginId, value: section }, taskListeners.call);
}

export function pluginTaskSections(): { key: string; pluginId: string; value: PluginTaskSection }[] {
  return listed(taskSections);
}

export function registerPluginWaiting(pluginId: string, list: PluginWaitingList): Dispose {
  return own(waitings, `${pluginId}/${list.id}`, { pluginId, value: list }, workListeners.call);
}

export interface PluginWaitings {
  items: PluginWaiting[];
  ready: boolean;
  hides(ask: AgentUiAsk, paneId: string): boolean;
}

function asked<T>(pluginId: string, what: string, run: () => T, otherwise: T): T {
  try {
    return run();
  } catch (error) {
    reportPluginError(pluginId, what, error);
    return otherwise;
  }
}

export function pluginWaitings(): PluginWaitings {
  const lists = listed(waitings);
  const found = lists.map(({ pluginId, value }) => asked(pluginId, "waiting", () => value.list(), null));
  return {
    items: found.flatMap((items) => items ?? []),
    ready: found.every((items) => items !== null),
    hides: (ask, paneId) => lists.some(({ pluginId, value }) => asked(pluginId, "waiting", () => value.hides?.(ask, paneId) ?? false, false)),
  };
}

export function registerPluginTeamWork(pluginId: string, list: PluginTeamWorkList): Dispose {
  return own(teamWorks, `${pluginId}/${list.id}`, { pluginId, value: list }, workListeners.call);
}

export function pluginTeamWork(workspaceId: string): PluginTeamWork[] {
  return listed(teamWorks).flatMap(({ pluginId, value }) => asked(pluginId, "team work", () => value.list(workspaceId), []));
}

export function registerPluginTeamRecords(pluginId: string, records: PluginTeamRecords): Dispose {
  return own(teamRecords, `${pluginId}/${records.id}`, { pluginId, value: records }, workListeners.call);
}

export async function refreshPluginTeams(): Promise<string | null> {
  const answers = await Promise.allSettled(listed(teamRecords).map(async ({ value }) => value.refresh?.()));
  const failed = answers.find((answer) => answer.status === "rejected");
  return failed ? (failed.reason instanceof Error ? failed.reason.message : String(failed.reason)) : null;
}

export const pluginTeams = {
  member: (tabId: string): PluginTeamMember | null => {
    for (const { pluginId, value } of listed(teamRecords)) {
      const member = asked(pluginId, "team member", () => value.member?.(tabId) ?? null, null);
      if (member) return member;
    }
    return null;
  },
  missing: (workspaceId: string): PluginMissingMember[] => listed(teamRecords).flatMap(({ pluginId, value }) => asked(pluginId, "missing members", () => value.missing?.(workspaceId) ?? [], [])),
};

export type PluginTeams = typeof pluginTeams;

export function pluginTeamButtons(workspaceId: string): PluginTeamButton[] {
  return listed(teamRecords).flatMap(({ pluginId, value }) => asked(pluginId, "team button", () => value.button?.(workspaceId) ?? [], []));
}

export function registerPluginTalkLine(pluginId: string, lines: PluginTalkLines): Dispose {
  return own(talkLines, `${pluginId}/${lines.id}`, { pluginId, value: lines });
}

export function pluginTalkLines(paneId: string): PluginTalkLine[] {
  return listed(talkLines).flatMap(({ pluginId, value }) => asked(pluginId, "talk line", () => value.line(paneId) ?? [], []));
}

export function registerPluginTabMenu(pluginId: string, menu: PluginTabMenu): Dispose {
  return own(tabMenus, `${pluginId}/${menu.id}`, { pluginId, value: menu });
}

export function menuItems(items: PluginMenuItem[]): MenuItem[] {
  return items.map((item) => ({ ...item, label: item.label ?? "", action: item.action ?? (() => undefined) }));
}

export async function pluginTabMenuItems(tabId: string): Promise<MenuItem[]> {
  const found = listed(tabMenus).map(async ({ pluginId, value }) => {
    try {
      return await value.items(tabId);
    } catch (error) {
      reportPluginError(pluginId, "tab menu", error);
      return [];
    }
  });
  return menuItems((await Promise.all(found)).flat());
}

export function registerPluginTextMenu(pluginId: string, menu: PluginTextMenu): Dispose {
  return own(textMenus, `${pluginId}/${menu.id}`, { pluginId, value: menu });
}

export function pluginTextMenuItems(text: string, paneId: string): MenuItem[] {
  return menuItems(listed(textMenus).flatMap(({ pluginId, value }) => asked(pluginId, "text menu", () => value.items(text, paneId), [])));
}

export function registerPluginNewTaskOption(pluginId: string, option: PluginNewTaskOption): Dispose {
  return own(newTaskOptions, `${pluginId}/${option.id}`, { pluginId, value: option });
}

export function pluginNewTaskOptions(): { key: string; pluginId: string; value: PluginNewTaskOption }[] {
  return listed(newTaskOptions);
}

export function registerPluginTeamField(pluginId: string, field: PluginTeamField): Dispose {
  return own(teamFields, `${pluginId}/${field.key}`, { pluginId, value: field });
}

export function pluginTeamFields(): { key: string; pluginId: string; value: PluginTeamField }[] {
  return listed(teamFields);
}

export function registerPluginAgentProfiles(pluginId: string, agent: string, profiles: PluginAgentProfiles): Dispose {
  return own(agentProfiles, agent, guarded(pluginId, profiles), profileListeners.call);
}

export function pluginAgentProfiles(agent: string): PluginAgentProfiles | null {
  return agentProfiles.get(agent) ?? null;
}

export function registerPluginSettingsPage(pluginId: string, page: PluginSettingsPage): Dispose {
  return own(settingsPages, page.id, { pluginId, value: page }, settingsPageListeners.call);
}

export function pluginSettingsPages(): { pluginId: string; value: PluginSettingsPage }[] {
  return [...settingsPages.values()];
}

export function setPluginStatus(pluginId: string, element: HTMLElement | null): Dispose {
  if (element) return own(statuses, pluginId, element, statusListeners.call);
  if (statuses.delete(pluginId)) statusListeners.call();
  return () => undefined;
}

export function pluginStatuses(): HTMLElement[] {
  return [...statuses].sort(([a], [b]) => a.localeCompare(b)).map(([, element]) => element);
}

export function isEarly(order: number | undefined): boolean {
  return (order ?? MIDDLE_ORDER) < MIDDLE_ORDER;
}

export function registerPluginSearch(pluginId: string, search: PluginSearch): Dispose {
  return own(searches, `${pluginId}/${search.id}`, { pluginId, value: search });
}

export function pluginSearches(): { key: string; pluginId: string; search: PluginSearch }[] {
  return [...searches]
    .map(([key, { pluginId, value }]) => ({ key, pluginId, search: value }))
    .sort((a, b) => (a.search.order ?? MIDDLE_ORDER) - (b.search.order ?? MIDDLE_ORDER) || a.key.localeCompare(b.key));
}

export function setHostApi(api: HostApi): void {
  hostApi = api;
}

export function host(): HostApi {
  if (!hostApi) throw new Error("plugin host is not ready");
  return hostApi;
}

const hosts = new Map<string, HostApi>();

export function setPluginHost(pluginId: string, api: HostApi | null): void {
  if (api) hosts.set(pluginId, api);
  else hosts.delete(pluginId);
}

export function hostFor(pluginId: string): { host: HostApi; release: Dispose } {
  const base = hosts.get(pluginId) ?? host();
  const kept = new Set<Dispose>();
  const keep = <T extends { dispose(): void }>(one: T): T => {
    const end = one.dispose;
    const off = () => {
      if (kept.delete(off)) end();
    };
    kept.add(off);
    return Object.assign(one, { dispose: off });
  };
  return {
    host: { ...base, mountPane: (paneId) => keep(base.mountPane(paneId)), mirrorTerminal: (paneId, options) => keep(base.mirrorTerminal(paneId, options)) },
    release: () => [...kept].forEach((off) => off()),
  };
}

export function hasAppAction(actionId: string): boolean {
  return actions.has(resolveActionId(actionId));
}

export async function runAppAction(actionId: string, context: InvocationContext): Promise<boolean> {
  const handler = actions.get(resolveActionId(actionId));
  if (!handler) return false;
  await handler(context, host());
  return true;
}

export function namedActions(): NamedAction[] {
  return [...new Map([...manifestActions, ...named.values()].map((action) => [action.id, { id: action.id, title: action.title, words: action.words }])).values()];
}

export function pluginKeys(): PluginKey[] {
  return manifestActions.flatMap(({ id, title, key, fromUser }) => (key ? [{ key, action: id, title, fromUser }] : []));
}

export function pluginKeyFields(): PluginKeyField[] {
  return keyFields;
}

export function hasPluginView(plugin: PluginPaneInfo): boolean {
  return views.has(viewKeyOf(plugin));
}

function viewKeyOf(plugin: PluginPaneInfo): string {
  return `${resolvePluginId(plugin.plugin_id)}/${plugin.entrypoint_id}`;
}

export function pluginViewFactory(plugin: PluginPaneInfo): PluginViewFactory | null {
  return views.get(viewKeyOf(plugin)) ?? null;
}

export function createPluginView(plugin: PluginPaneInfo, target: { paneId: string | null; popupId: string | null }, close: () => void, saved: unknown = null, changed: () => void = () => undefined): PluginView {
  const factory = pluginViewFactory(plugin);
  if (!factory) return stillView(tr("plugins.couldnt_find_the_plugin_view", { pluginId: plugin.plugin_id, entrypointId: plugin.entrypoint_id }));
  const pluginId = resolvePluginId(plugin.plugin_id);
  const { host: own, release } = hostFor(pluginId);
  const context: PluginViewContext = {
    pluginId,
    entrypointId: plugin.entrypoint_id,
    placement: plugin.placement,
    params: plugin.params ?? null,
    paneId: target.paneId,
    popupId: target.popupId,
    host: isHere(target.paneId ?? target.popupId) ? own : { ...own, bridge: bridgeOf(target.paneId ?? target.popupId) },
    saved,
    close,
    changed,
  };
  try {
    const view = factory(context);
    const end = view.dispose as PluginView["dispose"] | undefined;
    return Object.assign(view, {
      dispose: () => {
        end?.call(view);
        release();
      },
    });
  } catch (error) {
    release();
    reportPluginError(context.pluginId, `view ${plugin.entrypoint_id}`, error);
    return stillView(tr("plugins.an_error_occurred_while_opening_the", { detail: error instanceof Error ? error.message : String(error) }));
  }
}

function stillView(text: string): PluginView {
  const element = brokenPart(text);
  return {
    element,
    focus() {
      element.focus();
    },
    dispose() {
      element.remove();
    },
  };
}
