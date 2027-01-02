import { language, tr, translator } from "@handler/shared/i18n";
import type { EventEnvelope, ToastCorner } from "@handler/shared";
import { addTalkPatterns } from "@handler/shared/talk-patterns";
import type { Dispose, HostApi, PluginActivate, PluginPart, PluginApi, PluginAppEntry, PluginSettingValue, PluginUi } from "@handler/shared/plugin-api";
import { josa, type Josa } from "./kit/josa.js";
import { errorText } from "./kit/call.js";
import { openFile, openSide } from "./side/side.js";
import { folderFor } from "./side/tab.js";
import { CORE_PARTS } from "./core-parts.js";
import { chooseAction, runAction } from "./actions.js";
import { bridge, requestFrom } from "./bridge.js";
import { addIntercept, onInterceptFailed } from "./intercepts.js";
import { forgetSetAside, registerLayout } from "./layouts.js";
import { setMenuBar } from "./menu-bar.js";
import { registerPart, refreshPart } from "./parts.js";
import { setPluginCovers, type Hider } from "./plugin-cover.js";
import { SAFE_MODE, startingPlugins } from "./safe-mode.js";
import { PluginServices } from "@handler/shared/plugin-services";
import { shortenHome } from "./home.js";
import { iconElement } from "./icons.js";
import { contextMenu, h, promptDialog, pushLayer, showToast } from "./layers.js";
import { on, patch } from "./patch.js";
import { host, menuItems, pluginWorkChanged, registerAppAction, registerPluginDashboardPage, registerPluginNewTaskOption, registerPluginScreen, registerPluginSearch, registerPluginSection, registerPluginSide, registerPluginTabMenu, registerPluginTalkLine, registerPluginTaskSection, registerPluginTeamField, registerPluginAgentProfiles, registerPluginSettingsPage, registerPluginTeamRecords, registerPluginTeamWork, registerPluginTextMenu, registerPluginView, registerPluginWaiting, forgetFault, onPluginFault, pluginFault, reportPluginError, setPluginBadge, setPluginEntries, setPluginHost, setPluginStatus, setTabBarItem } from "./plugin-host.js";
import { openDashboard } from "./dashboard.js";
import * as parts from "./plugin-parts.js";
import { iconMarkup, openPluginScreen, togglePluginScreen } from "./plugin-screens.js";
import { blamed, blaming } from "./plugin-blame.js";
import { placeAt, pluginIn } from "./plugin-place.js";
import { prefs } from "./prefs.js";
import { closeScreen } from "./screens.js";
import { openConversation } from "./search.js";
import { isSeen, onSeen } from "./seen.js";
import { openSettingsPage } from "./settings/index.js";
import { store } from "./store.js";
import { turnOffThemes } from "./themes/index.js";
import { registerWorkspaceKind, teamInView } from "./workspace-kinds.js";

interface Active {
  entry: PluginAppEntry;
  settings: Record<string, PluginSettingValue>;
  settingListeners: Set<(values: Record<string, PluginSettingValue>) => void>;
  disposers: Dispose[];
  ended: boolean;
}

(globalThis as { handlerApp?: typeof parts }).handlerApp = parts;

type PluginFault = NonNullable<ReturnType<typeof pluginFault>>;

const LOAD_LIMIT_MS = 1_500;
const PROBE_LIMIT_MS = 1_000;
const active = new Map<string, Active>();
const configListeners = new Set<() => void>();
const seenListeners = new Set<(visible: boolean) => void>();
const problems = new Map<string, string>();
const turns = new Map<string, number>();
let pluginEvents = new Set<string>();
const services = new PluginServices((owner, error) => reportPluginError(owner, "service", error));
const AGAIN_MS = 3_000;
const toldFaults = new Map<string, Map<string, number>>();
const daemonProblems = new Map<string, string>();
let changed: Dispose = () => undefined;
let syncing: Promise<void> | null = null;
let again = false;
let started = false;

const probing = new Set<string>();

function syntaxPlace(id: string, url: string): Promise<string | null> {
  return new Promise((resolve) => {
    const script = document.createElement("script");
    let place: string | null = null;
    const heard = (event: ErrorEvent) => {
      if (pluginIn(event.filename) !== id) return;
      place ??= placeAt(event.filename, event.lineno);
      event.preventDefault();
    };
    const end = () => {
      clearTimeout(timer);
      window.removeEventListener("error", heard);
      probing.delete(id);
      script.remove();
      resolve(place);
    };
    const timer = setTimeout(end, PROBE_LIMIT_MS);
    probing.add(id);
    window.addEventListener("error", heard);
    script.addEventListener("load", end);
    script.addEventListener("error", end);
    script.type = "module";
    script.src = url;
    document.head.append(script);
  });
}

window.addEventListener("error", (event) => {
  const plugin = pluginIn(event.filename);
  if (plugin && !probing.has(plugin)) reportPluginError(plugin, "uncaught error", event.error ?? new Error(event.message), placeAt(event.filename, event.lineno));
});

window.addEventListener("unhandledrejection", ({ reason }) => {
  const blame = blamed(reason);
  if (blame) reportPluginError(blame.owner, "uncaught rejection", new Error(errorText(reason), { cause: reason }), blame.place);
});

function urlOf(entry: PluginAppEntry, file: string): string {
  return `handler-plugin://local/${encodeURIComponent(entry.plugin_id)}/${encodeURIComponent(entry.revision)}/${file.split("/").map(encodeURIComponent).join("/")}`;
}

function owned<T extends { dispose(): void }>(plugin: Active, one: T): T {
  return Object.assign(one, { dispose: track(plugin, one.dispose) });
}

function requestOf(id: string): HostApi["bridge"]["request"] {
  return (method, params) => blaming(id, () => requestFrom(id, method, params));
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
    mountPane: (paneId) => owned(plugin, shared.mountPane(paneId)),
    mirrorTerminal: (paneId, options) => owned(plugin, shared.mirrorTerminal(paneId, options)),
    onSnapshot: (listener) => track(plugin, shared.onSnapshot(safely("onSnapshot", listener))),
    bridge: {
      ...shared.bridge,
      request: requestOf(plugin.entry.plugin_id),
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
      await requestOf(id)("plugin.pane.open", { plugin_id: id, entrypoint, placement: "tab", workspace_id: workspace, focus: true, params, folder: folderFor(store.snapshot, workspace) });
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
  const ask = requestOf(id);
  const own = hostOf(plugin);
  setPluginHost(id, own);
  return {
    id,
    language: language(),
    t: translator(() => plugin.entry.messages ?? {}),
    host: own,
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
    assets: {
      url: (file) => urlOf(plugin.entry, file),
      worker: (file) => {
        const source = URL.createObjectURL(new Blob([`import ${JSON.stringify(urlOf(plugin.entry, file))};`], { type: "text/javascript" }));
        const worker = new Worker(source, { type: "module", name: `${id} ${file}` });
        worker.addEventListener("error", (event) => {
          event.preventDefault();
          reportPluginError(id, `worker ${file}`, event.error ?? new Error(event.message || tr("plugins.the_worker_failed", { file })), placeAt(event.filename, event.lineno));
        });
        track(plugin, () => {
          worker.terminate();
          URL.revokeObjectURL(source);
        });
        return worker;
      },
    },
    config: () => store.config,
    onConfig: (listener) => {
      const run = () => listener(store.config);
      configListeners.add(run);
      return track(plugin, () => configListeners.delete(run));
    },
    request: async <T>(method: string, params: Record<string, unknown> = {}) => (await ask(method, params)) as unknown as T,
    call: async <T>(method: string, params: unknown = {}) => ((await ask(`ext.${id}.${method}`, params as Record<string, unknown>)) as unknown as { result: T }).result,
    registerView: (entrypoint, factory, options) => track(plugin, registerPluginView(id, entrypoint, factory, options)),
    registerAction: (action, handler, options) => track(plugin, registerAppAction(`${id}.${action}`, (context) => handler(context, own), options)),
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
    registerAgentProfiles: (agent, profiles) => track(plugin, registerPluginAgentProfiles(id, agent, profiles)),
    registerClaudeProfiles: (profiles) => track(plugin, registerPluginAgentProfiles(id, "claude", profiles)),
    registerSettingsPage: (page) => track(plugin, registerPluginSettingsPage(id, page)),
    runAction: (action) => {
      if (action === "search" || action.includes(".")) return runAction(action, id);
      chooseAction(action, id);
    },
    registerPart: (name, part) => track(plugin, registerPart(id, name, part as unknown as PluginPart)),
    refreshPart,
    intercept: (point, handler, options) => track(plugin, addIntercept(id, point, handler, options?.order)),
    registerLayout: (layout) => track(plugin, registerLayout(id, layout)),
    setMenuBar: (items) => track(plugin, setMenuBar(id, items)),
    provide: (service, version, value) => track(plugin, services.provide(id, service, version, value)),
    use: <T>(service: string, version?: string) => services.use(service, version) as T | null,
    onService: <T>(service: string, version: string, listener: (value: T | null) => void) => track(plugin, services.on(id, service, version, listener as (value: unknown) => void)),
    refresh: () => pluginWorkChanged(),
    setStatus: (element) => track(plugin, setPluginStatus(id, element)),
    onDispose: (run) => track(plugin, run),
  };
}

function deactivate(plugin: Active): void {
  active.delete(plugin.entry.plugin_id);
  setPluginHost(plugin.entry.plugin_id, null);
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
  link.dataset.plugin = entry.plugin_id;
  document.head.append(link);
  track(plugin, () => link.remove());
}

function activate(entry: PluginAppEntry): Promise<void> | void {
  const id = entry.plugin_id;
  const corePart = entry.terminal ? undefined : CORE_PARTS[id];
  problems.delete(id);
  toldFaults.delete(id);
  forgetFault(id);
  if (!entry.script && !corePart) return;
  if (entry.script && SAFE_MODE) return void problems.set(id, tr("plugins.off_in_safe_mode"));
  if (entry.script && store.configPayload?.remote) return void problems.set(id, tr("plugins.windows_connected_to_handler_on_another"));
  const plugin: Active = { entry, settings: entry.settings, settingListeners: new Set(), disposers: [], ended: false };
  active.set(id, plugin);
  const failed = (error: unknown, at: string | null = null) => {
    reportPluginError(id, "activate", error, at);
    if (plugin.ended) return;
    deactivate(plugin);
    active.set(id, { ...plugin, ended: true });
    problems.set(id, [pluginFault(id)?.place, errorText(error)].filter(Boolean).join(" · "));
    showToast({ title: tr("plugins.couldnt_turn_on_the_plugin", { name: entry.name }), body: [pluginFault(id)?.place, errorText(error)].filter(Boolean).join(" · "), position: store.config.ui.toast.handler.position });
  };
  const run = (start: PluginActivate) => {
    const answer = start(apiOf(plugin));
    if (typeof answer === "function") track(plugin, answer);
    else if (answer instanceof Promise) return answer.then((dispose) => void (dispose && track(plugin, dispose)));
    return undefined;
  };
  try {
    if (!entry.script) return run(corePart!)?.catch((error: unknown) => failed(error));
    linkStyle(plugin);
    const turn = (turns.get(id) ?? 0) + 1;
    turns.set(id, turn);
    return import(`${urlOf(entry, entry.script)}?${turn}`)
      .then((module: { activate?: unknown }) => {
        if (plugin.ended) return undefined;
        if (typeof module.activate !== "function") throw new Error(tr("plugins.has_no_activate_function", { script: entry.script }));
        return run(module.activate as PluginActivate);
      })
      .catch(async (error: unknown) => failed(error, error instanceof SyntaxError ? await syntaxPlace(id, `${urlOf(entry, entry.script!)}?${turn}-check`) : null));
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
  forgetSetAside(new Set(wanted.keys()));
  const loading = usable.filter((entry) => !active.has(entry.plugin_id)).map(activate);
  changed();
  await Promise.all(loading);
}

function awayFromApproval(): ToastCorner {
  return store.config.ui.toast.handler.position.replace("bottom", "top") as ToastCorner;
}

function haltPlugin(id: string, reason: string): boolean {
  const plugin = active.get(id);
  if (!plugin || plugin.ended) return false;
  deactivate(plugin);
  active.set(id, { ...plugin, ended: true });
  problems.set(id, reason);
  changed();
  showToast({ title: tr("plugins.turned_off", { name: plugin.entry.name }), body: reason, position: awayFromApproval() });
  return true;
}

function stopHiding(hider: Hider): void {
  if (hider === "theme") {
    turnOffThemes();
    showToast({ title: tr("plugins.the_theme_is_off"), body: tr("plugins.the_theme_covered_the_approval"), position: awayFromApproval() });
  } else if (!hider || !haltPlugin(hider.plugin, tr("plugins.it_covered_the_approval"))) bridge.setSafeMode(true, "covered");
}

function tellFault(id: string, { what, text, place }: PluginFault): void {
  const plugin = active.get(id);
  if (!plugin || plugin.ended || what === "activate") return;
  const body = [place, text].filter(Boolean).join(" · ");
  const told = toldFaults.get(id) ?? new Map<string, number>();
  const last = told.get(body);
  if (last !== undefined && (!navigator.userActivation.isActive || performance.now() - last < AGAIN_MS)) return;
  toldFaults.set(id, told.set(body, performance.now()));
  showToast({ title: tr("plugins.error_in", { name: plugin.entry.name }), body, kind: "request", position: store.config.ui.toast.handler.position });
}

export function tellSafeMode(): void {
  bridge.request("plugin.safe_mode", { on: SAFE_MODE }).catch(() => undefined);
}

export function syncPlugins(): Promise<void> {
  if (!started) {
    startingPlugins();
    tellSafeMode();
  }
  started = true;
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
  const fault = pluginFault(pluginId);
  return problems.get(pluginId) ?? daemonProblems.get(pluginId) ?? (fault && [fault.place, fault.text].filter(Boolean).join(" · "));
}

export function initPlugins(afterChange: Dispose): void {
  changed = afterChange;
  onPluginFault(tellFault);
  onInterceptFailed(reportPluginError);
  setPluginCovers(stopHiding);
  onSeen(() => seenListeners.forEach((listener) => listener(isSeen())));
}
