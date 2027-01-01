import { language, tr, translator } from "@handler/shared/i18n";
import type { EventEnvelope } from "@handler/shared";
import { addTalkPatterns } from "@handler/shared/talk-patterns";
import type { Dispose, HostApi, PluginActivate, PluginApi, PluginAppEntry, PluginSettingValue, PluginUi } from "@handler/shared/plugin-api";
import { josa, type Josa } from "./kit/josa.js";
import { errorText } from "./kit/call.js";
import { openFile, openSide } from "./side/side.js";
import { folderFor } from "./side/tab.js";
import { CORE_PARTS } from "./core-parts.js";
import { bridge } from "./bridge.js";
import { shortenHome } from "./home.js";
import { iconElement } from "./icons.js";
import { contextMenu, h, promptDialog, pushLayer, showToast } from "./layers.js";
import { on, patch } from "./patch.js";
import { host, menuItems, pluginWorkChanged, registerAppAction, registerPluginDashboardPage, registerPluginNewTaskOption, registerPluginScreen, registerPluginSearch, registerPluginSection, registerPluginSide, registerPluginTabMenu, registerPluginTalkLine, registerPluginTaskSection, registerPluginTeamField, registerPluginClaudeProfiles, registerPluginSettingsPage, registerPluginTeamRecords, registerPluginTeamWork, registerPluginTextMenu, registerPluginView, registerPluginWaiting, reportPluginError, setPluginBadge, setPluginEntries, setPluginStatus, setTabBarItem } from "./plugin-host.js";
import { openDashboard } from "./dashboard.js";
import * as parts from "./plugin-parts.js";
import { iconMarkup, openPluginScreen, togglePluginScreen } from "./plugin-screens.js";
import { prefs } from "./prefs.js";
import { closeScreen } from "./screens.js";
import { openConversation } from "./search.js";
import { isSeen, onSeen } from "./seen.js";
import { openSettingsPage } from "./settings/index.js";
import { store } from "./store.js";
import { registerWorkspaceKind, teamInView } from "./workspace-kinds.js";

interface Active {
  entry: PluginAppEntry;
  settings: Record<string, PluginSettingValue>;
  settingListeners: Set<(values: Record<string, PluginSettingValue>) => void>;
  disposers: Dispose[];
  ended: boolean;
}

(globalThis as { handlerApp?: typeof parts }).handlerApp = parts;

const LOAD_LIMIT_MS = 1_500;
const active = new Map<string, Active>();
const configListeners = new Set<() => void>();
const seenListeners = new Set<(visible: boolean) => void>();
const problems = new Map<string, string>();
const turns = new Map<string, number>();
let pluginEvents = new Set<string>();
const daemonProblems = new Map<string, string>();
let changed: Dispose = () => undefined;
let syncing: Promise<void> | null = null;
let again = false;

window.addEventListener("error", (event) => {
  const plugin = /^handler-plugin:\/\/[^/]+\/([^/]+)\//.exec(event.filename)?.[1];
  if (plugin) reportPluginError(decodeURIComponent(plugin), "uncaught error", event.error);
});

function urlOf(entry: PluginAppEntry, file: string): string {
  return `handler-plugin://local/${encodeURIComponent(entry.plugin_id)}/${encodeURIComponent(entry.revision)}/${file.split("/").map(encodeURIComponent).join("/")}`;
}

function hostOf(plugin: Active): HostApi {
  const shared = host();
  const safely =
    <T>(what: string, listener: (value: T) => void) =>
    (value: T) => {
      try {
        listener(value);
      } catch (error) {
        reportPluginError(plugin.entry.plugin_id, what, error);
      }
    };
  return {
    ...shared,
    onSnapshot: (listener) => track(plugin, shared.onSnapshot(safely("onSnapshot", listener))),
    bridge: {
      ...shared.bridge,
      onEvent: (listener) => track(plugin, shared.bridge.onEvent(safely("onEvent", listener))),
      onReconnect: (listener) => track(plugin, shared.bridge.onReconnect(() => safely("onReconnect", listener)(undefined))),
    },
  };
}

function uiOf(plugin: Active): PluginUi {
  const id = plugin.entry.plugin_id;
  const screenOf = (screen: string) => (screen.includes("/") ? screen : `${id}/${screen}`);
  const toast = (title: string, body?: string | null) => showToast({ title, body, position: store.config.ui.toast.handler.position });
  return {
    h: h as PluginUi["h"],
    on,
    patch,
    josa: (word, particle) => josa(word, particle as Josa),
    errorText,
    shortenHome,
    toast,
    confirm: (title, detail, confirmLabel = tr("plugins.ok")) => bridge.confirm(title, detail, confirmLabel),
    prompt: (title, initial = "", options = {}) =>
      new Promise((resolve) => {
        let answer: string | null = null;
        const layer = promptDialog(title, initial, (value) => (answer = value), { ...options, submitLabel: options.submitLabel ?? tr("plugins.ok") });
        const off = track(plugin, () => layer.close());
        const observer = new MutationObserver(() => {
          if (layer.element.isConnected) return;
          observer.disconnect();
          off();
          resolve(answer);
        });
        observer.observe(document.getElementById("layers")!, { childList: true });
      }),
    menu: (x, y, items) => contextMenu(x, y, menuItems(items)),
    layer: ({ element, focus, handleKey, closed }) => {
      const layer = pushLayer({
        element,
        kind: `plugin ${id}`,
        focus,
        handleKey: (event) => {
          if (handleKey?.(event)) return true;
          if (event.key !== "Escape") return false;
          layer.close();
          return true;
        },
        onClose: () => {
          off();
          closed?.();
        },
      });
      const off = track(plugin, () => layer.close());
      return { close: () => layer.close() };
    },
    icon: (name) => iconElement(iconMarkup(name)),
    openScreen: (screen, params) => openPluginScreen(screenOf(screen), params ?? null),
    toggleScreen: (screen) => togglePluginScreen(screenOf(screen)),
    openDashboard: (section) => openDashboard(section ? `dashboard/${id}/${section}` : undefined),
    closeScreen,
    openFile: async (path, line = null) => {
      const tabId = store.focusedTab()?.tab_id;
      if (!tabId) throw new Error(tr("plugins.theres_no_tab_to_open_the"));
      closeScreen();
      await openFile(host(), tabId, path, line);
    },
    openSideView: async (view) => {
      const tabId = store.focusedTab()?.tab_id;
      if (!tabId) throw new Error(tr("plugins.theres_no_tab_to_open_the_2"));
      closeScreen();
      await openSide(host(), tabId, { view: `${id}/${view}`, focus: true });
    },
    openTab: async (entrypoint, params = {}, workspaceId = null) => {
      const workspace = workspaceId ?? teamInView()?.workspace_id;
      await bridge.request("plugin.pane.open", { plugin_id: id, entrypoint, placement: "tab", workspace_id: workspace, focus: true, params, cwd: folderFor(store.snapshot, workspace) ?? undefined });
    },
    openConversation: (sessionId, cwd = null) => openConversation(sessionId, cwd),
    openSettings: () => openSettingsPage("plugins", undefined, plugin.entry.name),
    visible: isSeen,
    onVisible: (listener) => {
      seenListeners.add(listener);
      return track(plugin, () => seenListeners.delete(listener));
    },
  };
}

function track(plugin: Active, dispose: () => unknown): Dispose {
  const once = () => {
    const at = plugin.disposers.indexOf(once);
    if (at < 0) return;
    plugin.disposers.splice(at, 1);
    dispose();
  };
  if (plugin.ended) {
    dispose();
    return () => undefined;
  }
  plugin.disposers.push(once);
  return once;
}

function apiOf(plugin: Active): PluginApi {
  const id = plugin.entry.plugin_id;
  return {
    id,
    language: language(),
    t: translator(() => plugin.entry.messages ?? {}),
    host: hostOf(plugin),
    ui: uiOf(plugin),
    settings: {
      get: <T extends PluginSettingValue>(key: string) => plugin.settings[key] as T,
      all: () => ({ ...plugin.settings }),
      onChange: (listener) => {
        plugin.settingListeners.add(listener);
        return track(plugin, () => plugin.settingListeners.delete(listener));
      },
    },
    storage: {
      get: (key) => prefs.getItem(`plugin.${id}.${key}`),
      set: (key, value) => prefs.setItem(`plugin.${id}.${key}`, value),
    },
    config: () => store.config,
    onConfig: (listener) => {
      const run = () => listener(store.config);
      configListeners.add(run);
      return track(plugin, () => configListeners.delete(run));
    },
    request: async <T>(method: string, params: Record<string, unknown> = {}) => (await bridge.request(method, params)) as unknown as T,
    call: async <T>(method: string, params: unknown = {}) => ((await bridge.request(`ext.${id}.${method}`, params as Record<string, unknown>)) as unknown as { result: T }).result,
    registerView: (entrypoint, factory, options) => track(plugin, registerPluginView(id, entrypoint, factory, options)),
    registerAction: (action, handler, options) => track(plugin, registerAppAction(`${id}.${action}`, handler, options)),
    registerScreen: (screen) => {
      const off = registerPluginScreen(id, screen);
      return track(plugin, () => {
        setPluginBadge(`${id}/${screen.id}`, null);
        off();
      });
    },
    setScreenBadge: (screen, badge) => plugin.ended || setPluginBadge(`${id}/${screen}`, badge),
    registerSection: (slot, section) => track(plugin, registerPluginSection(id, slot, section)),
    registerWorkspaceKind: (kind) => track(plugin, registerWorkspaceKind({ ...kind, screen: kind.screen && `${id}/${kind.screen}` })),
    registerDashboardPage: (page) => track(plugin, registerPluginDashboardPage(id, page)),
    registerTaskSection: (section) => track(plugin, registerPluginTaskSection(id, section)),
    registerSideView: (side) => track(plugin, registerPluginSide(id, side)),
    registerSearch: (search) => track(plugin, registerPluginSearch(id, search)),
    setTabBarItem: (item) => track(plugin, setTabBarItem(id, item)),
    registerWaiting: (list) => track(plugin, registerPluginWaiting(id, list)),
    registerTeamWork: (list) => track(plugin, registerPluginTeamWork(id, list)),
    registerTeamRecords: (records) => track(plugin, registerPluginTeamRecords(id, records)),
    registerTalkLine: (lines) => track(plugin, registerPluginTalkLine(id, lines)),
    registerTalkPatterns: (patterns) => track(plugin, addTalkPatterns(patterns)),
    registerTabMenu: (menu) => track(plugin, registerPluginTabMenu(id, menu)),
    registerTextMenu: (menu) => track(plugin, registerPluginTextMenu(id, menu)),
    registerNewTaskOption: (option) => track(plugin, registerPluginNewTaskOption(id, option)),
    registerTeamField: (field) => track(plugin, registerPluginTeamField(id, field)),
    registerClaudeProfiles: (profiles) => track(plugin, registerPluginClaudeProfiles(id, profiles)),
    registerSettingsPage: (page) => track(plugin, registerPluginSettingsPage(id, page)),
    refresh: () => pluginWorkChanged(),
    setStatus: (element) => track(plugin, setPluginStatus(id, element)),
    onDispose: (run) => track(plugin, run),
  };
}

function deactivate(plugin: Active): void {
  active.delete(plugin.entry.plugin_id);
  plugin.ended = true;
  for (const dispose of [...plugin.disposers].reverse()) {
    try {
      dispose();
    } catch (error) {
      reportPluginError(plugin.entry.plugin_id, "dispose", error);
    }
  }
}

function linkStyle(plugin: Active): void {
  const { entry } = plugin;
  if (!entry.style) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = urlOf(entry, entry.style);
  document.head.append(link);
  track(plugin, () => link.remove());
}

function activate(entry: PluginAppEntry): Promise<void> | void {
  const id = entry.plugin_id;
  const corePart = entry.terminal ? undefined : CORE_PARTS[id];
  problems.delete(id);
  if (!entry.script && !corePart) return;
  if (entry.script && store.configPayload?.remote) return void problems.set(id, tr("plugins.windows_connected_to_handler_on_another"));
  const plugin: Active = { entry, settings: entry.settings, settingListeners: new Set(), disposers: [], ended: false };
  active.set(id, plugin);
  const failed = (error: unknown) => {
    reportPluginError(id, "activate", error);
    if (plugin.ended) return;
    deactivate(plugin);
    active.set(id, { ...plugin, ended: true });
    problems.set(id, errorText(error));
    showToast({ title: tr("plugins.couldnt_turn_on_the_plugin", { name: entry.name }), body: errorText(error), position: store.config.ui.toast.handler.position });
  };
  const run = (start: PluginActivate) => {
    const answer = start(apiOf(plugin));
    if (typeof answer === "function") track(plugin, answer);
    else if (answer instanceof Promise) return answer.then((dispose) => void (dispose && track(plugin, dispose)));
    return undefined;
  };
  try {
    if (!entry.script) return run(corePart!)?.catch(failed);
    linkStyle(plugin);
    const turn = (turns.get(id) ?? 0) + 1;
    turns.set(id, turn);
    return import(`${urlOf(entry, entry.script)}?${turn}`)
      .then((module: { activate?: unknown }) => {
        if (plugin.ended) return undefined;
        if (typeof module.activate !== "function") throw new Error(tr("plugins.has_no_activate_function", { script: entry.script }));
        return run(module.activate as PluginActivate);
      })
      .catch(failed);
  } catch (error) {
    failed(error);
  }
}

async function listEntries(): Promise<PluginAppEntry[]> {
  try {
    return ((await bridge.request("plugin.app.list")) as unknown as { plugins: PluginAppEntry[] }).plugins;
  } catch (error) {
    if (!/unknown variant/.test(errorText(error))) throw error;
    return Object.keys(CORE_PARTS).map((id) => ({ plugin_id: id, aliases: [], missing_tools: [], name: id, version: "", script: null, style: null, revision: "", settings: {}, actions: [] }));
  }
}

function same(a: PluginAppEntry, b: PluginAppEntry): boolean {
  return a.terminal === b.terminal && a.script === b.script && a.style === b.style && a.revision === b.revision && a.version === b.version;
}

async function arrange(): Promise<void> {
  const entries = await listEntries();
  setPluginEntries(entries);
  pluginEvents = new Set(entries.flatMap((entry) => entry.events ?? []));
  daemonProblems.clear();
  for (const { plugin_id, problem } of entries) if (problem) daemonProblems.set(plugin_id, problem);
  const usable = entries.filter((entry) => entry.missing_tools.length === 0);
  const wanted = new Map(usable.map((entry) => [entry.plugin_id, entry]));
  for (const plugin of [...active.values()]) {
    const entry = wanted.get(plugin.entry.plugin_id);
    if (!entry || !same(plugin.entry, entry)) deactivate(plugin);
    else settingsChanged(entry.plugin_id, entry.settings);
  }
  for (const id of [...problems.keys()]) if (!wanted.has(id)) problems.delete(id);
  const loading = usable.filter((entry) => !active.has(entry.plugin_id)).map(activate);
  changed();
  await Promise.all(loading);
}

export function syncPlugins(): Promise<void> {
  again = true;
  syncing ??= (async () => {
    try {
      while (again) {
        again = false;
        await arrange();
      }
    } catch (error) {
      console.error("plugins", error);
    } finally {
      syncing = null;
    }
  })();
  return Promise.race([syncing, new Promise<void>((resolve) => setTimeout(resolve, LOAD_LIMIT_MS))]);
}

function settingsChanged(pluginId: string, values: Record<string, PluginSettingValue>): void {
  const plugin = active.get(pluginId);
  if (!plugin || plugin.ended || JSON.stringify(plugin.settings) === JSON.stringify(values)) return;
  plugin.settings = values;
  for (const listener of [...plugin.settingListeners]) {
    try {
      listener({ ...values });
    } catch (error) {
      reportPluginError(pluginId, "settings.onChange", error);
    }
  }
}

export function pluginConfigChanged(): void {
  for (const run of [...configListeners]) {
    try {
      run();
    } catch (error) {
      console.error("plugin onConfig", error);
    }
  }
}

export function pluginEvent(event: EventEnvelope): boolean {
  if (event.event === "plugins_changed") void syncPlugins();
  else if (event.event === "plugin_settings_changed") settingsChanged(String(event.data.plugin_id), event.data.values as Record<string, PluginSettingValue>);
  else return pluginEvents.has(event.event);
  return true;
}

export function pluginProblem(pluginId: string): string | null {
  return problems.get(pluginId) ?? daemonProblems.get(pluginId) ?? null;
}

export function initPlugins(afterChange: Dispose): void {
  changed = afterChange;
  onSeen(() => seenListeners.forEach((listener) => listener(isSeen())));
}
