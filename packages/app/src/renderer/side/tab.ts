import { nameOf } from "@handler/shared/talk/home";
import { tr } from "@handler/shared/i18n";
import { workTab } from "@handler/shared/work-tab";
import type { PaneInfo, SessionSnapshot } from "@handler/shared";
import type { HostApi, PluginTabState, PluginView, PluginViewContext } from "@handler/shared/plugin-api";
import type { HandlerBridge } from "../bridge.js";
import { pickFolderAt } from "../far-panes.js";
import { extension, openFileViewer } from "../panes/agent/viewer.js";
import { el, errorText, shortenHome } from "../kit/call.js";
import { icon } from "../kit/icons.js";
import { iconElement } from "../icons.js";
import { iconMarkup } from "../plugin-screens.js";
import { onPluginSidesChanged, pluginSides } from "../plugin-host.js";
import type { FilesView } from "./files.js";
import type { FileViewer } from "./viewer.js";
import { PLUGIN_ID, TAB_ENTRY, workFolder, workPane } from "./follow.js";
import { isByFolder, isPlugin, makeView, rememberTops, restoreTops, sidesIn, VIEWS, type LiveView, type SideHome, type ViewName } from "./views.js";

const DOCUMENT = "document";
const SHOWN = new Set(["csv", "tsv", "xlsx", "xlsm", "png", "jpg", "jpeg", "gif", "webp"]);

export interface SideTabParams {
  view: ViewName | typeof DOCUMENT;
  of_tab_id: string;
  folder: string;
  review?: Record<string, unknown>;
  file?: string;
  line?: number | null;
  parcel?: string;
}

interface KeptTab {
  folder: string;
  state: unknown;
}

export interface Taken {
  live: LiveView | null;
  kept: KeptTab;
  giveBack(): void;
}

const openTabs = new Map<string, { take(): Taken; show(): void }>();
const asked = new Map<string, { path: string; line: number }>();
const parcels = new Map<string, LiveView>();

const isSideTab = (pane: PaneInfo | null | undefined): boolean => pane?.plugin?.plugin_id === PLUGIN_ID && pane.plugin.entrypoint_id === TAB_ENTRY;

const paramsOf = (pane: PaneInfo): SideTabParams => pane.plugin!.params as SideTabParams;

export function sourceOf(pane: PaneInfo | null | undefined): string | null {
  if (!pane) return null;
  return pane.side_of_tab_id ?? (isSideTab(pane) ? paramsOf(pane).of_tab_id : null);
}

export function backTarget(snapshot: SessionSnapshot | null, paneId: string | null | undefined): string | null {
  const pane = snapshot?.panes.find((each) => each.pane_id === paneId);
  const source = sourceOf(pane);
  if (pane && isSideTab(pane) && paramsOf(pane).view === DOCUMENT) return null;
  return pane && source ? workTab(snapshot, pane.workspace_id, source, pane.tab_id) : null;
}

export function takeTab(snapshot: SessionSnapshot | null, paneId: string): (Taken & { params: SideTabParams & { view: ViewName } }) | null {
  const pane = snapshot?.panes.find((each) => each.pane_id === paneId);
  if (!pane || !isSideTab(pane)) return null;
  const params = paramsOf(pane) as SideTabParams & { view: ViewName };
  const kept = (pane.plugin!.kept as KeptTab | undefined) ?? { folder: params.folder, state: null };
  return { params, ...(openTabs.get(paneId)?.take() ?? { live: null, kept, giveBack: () => undefined }) };
}

export function pickBase(snapshot: SessionSnapshot | null, tabId: string): string {
  const pane = snapshot?.panes.find((each) => each.tab_id === tabId && sourceOf(each));
  if (!pane && workPane(snapshot, tabId)) return tabId;
  const workspaceId = snapshot?.tabs.find((each) => each.tab_id === tabId)?.workspace_id;
  return workTab(snapshot, workspaceId, sourceOf(pane), tabId) ?? tabId;
}

export function folderFor(snapshot: SessionSnapshot | null, workspaceId: string | null | undefined): string | null {
  const active = snapshot?.workspaces.find((each) => each.workspace_id === workspaceId)?.active_tab_id;
  return active ? workFolder(snapshot, pickBase(snapshot, active)) : null;
}

export interface OpenTab {
  view: ViewName | typeof DOCUMENT;
  folder?: string | null;
  file?: string;
  line?: number | null;
  beside?: boolean;
}

function tabNameOf(snapshot: SessionSnapshot | null, tabId: string): string {
  const tab = snapshot?.tabs.find((each) => each.tab_id === tabId);
  return tab ? (tab.label === String(tab.number) ? (tab.auto_label ?? tab.label) : tab.label) : "";
}

export const viewLabel = (view: string): string => VIEWS.find((each) => each.view === view)?.label ?? pluginSides().find(({ key }) => key === view)?.side.title ?? view;

export async function openSideTab(host: HostApi, tabId: string, { view, folder, file, line, beside }: OpenTab): Promise<void> {
  const snapshot = host.snapshot();
  const from = pickBase(snapshot, tabId);
  const at = folder ?? snapshot?.tabs.find((tab) => tab.tab_id === from)?.side?.folder ?? workFolder(snapshot, from) ?? host.bridge.home;
  await host.bridge.request("side.tab", { tab_id: from, view, folder: at, title: file ? nameOf(file) : viewLabel(view), focus: true, beside: beside ?? false, params: { ...(file ? { file, line: line ?? null } : {}) } });
}

const inside = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith("/") ? folder : `${folder}/`);

export async function openFileTab(host: HostApi, tabId: string, path: string, line: number | null = null): Promise<void> {
  const snapshot = host.snapshot();
  const from = pickBase(snapshot, tabId);
  const workspace = snapshot?.tabs.find((tab) => tab.tab_id === from)?.workspace_id;
  const same = snapshot?.panes.find((pane) => pane.workspace_id === workspace && isSideTab(pane) && pathIn(pane) === path);
  if (same) {
    if (line !== null) asked.set(same.pane_id, { path, line });
    await host.focusPane(same.pane_id);
    return openTabs.get(same.pane_id)?.show();
  }
  const near = workFolder(snapshot, from);
  await openSideTab(host, from, { view: SHOWN.has(extension(path)) ? DOCUMENT : "folder", folder: near && inside(path, near) ? near : path.slice(0, path.lastIndexOf("/")) || "/", file: path, line, beside: true });
}

function pathIn(pane: PaneInfo): string | null {
  const state = (pane.plugin?.kept as KeptTab | undefined)?.state as { path?: string } | null | undefined;
  return state?.path ?? paramsOf(pane).file ?? null;
}

export async function moveToTab(host: HostApi, tabId: string, view: ViewName, folder: string, live: LiveView | null, review: Record<string, unknown> | null): Promise<void> {
  const parcel = live ? crypto.randomUUID() : null;
  const state = live?.view.save?.() ?? null;
  if (live) {
    rememberTops(live);
    live.view.shown?.(false);
    parcels.set(parcel!, live);
  }
  try {
    await host.bridge.request("side.tab", {
      tab_id: tabId,
      view,
      folder,
      title: viewLabel(view),
      focus: true,
      move: true,
      beside: true,
      ...(review ? { review } : {}),
      ...(live ? { kept: { folder, state }, params: { parcel } } : {}),
    });
  } catch (error) {
    if (parcel) parcels.delete(parcel);
    throw error;
  }
}

export function createSideTab(ctx: PluginViewContext): PluginView {
  const { host } = ctx;
  const params = ctx.params as SideTabParams;
  const { view: name } = params;
  const own = host.snapshot()?.panes.find((pane) => pane.pane_id === ctx.paneId);
  const saved = ctx.saved as KeptTab | null;
  const root = el("div", "side-root side-tab-root");
  root.tabIndex = -1;
  const stage = el("div", "side-stage");
  root.append(stage);

  let folder = saved?.folder ?? params.folder;
  let live: LiveView | null = null;
  let visible = false;
  let working = false;
  let leaving = false;
  let source = "";

  const folderButton = el("button", "side-folder");
  folderButton.type = "button";
  const folderName = el("span", "side-folder-name");
  folderButton.append(icon("folder"), folderName, icon("chevronDown"));
  folderButton.addEventListener("click", () =>
    void pickFolderAt(folder).then((picked) => {
      if (!picked || picked === folder) return;
      folder = picked;
      paintBar();
      mount(null);
      ctx.changed();
    }),
  );

  const paintBar = () => {
    folderName.textContent = nameOf(folder);
    folderButton.title = `${shortenHome(folder)} · ${tr("side.choose_folder")}`;
  };

  const sourceNow = () => workTab(host.snapshot(), own?.workspace_id, params.of_tab_id, own?.tab_id) ?? params.of_tab_id;
  const close = () => {
    if (!leaving) ctx.close();
  };
  const homeOf = (tabId: string): SideHome => ({
    tabId,
    get paneId() {
      return ctx.paneId;
    },
    folder: () => folder,
    name: () => tabNameOf(host.snapshot(), tabId),
    close,
    endReview: close,
    openFile: (path, line) => void openFileTab(host, source, path, line).catch((error: unknown) => host.notify(tr("side.couldnt_open_the_tab"), errorText(error))),
    changed: () => ctx.changed(),
  });

  const mount = (state: unknown, first = false) => {
    const held = root.contains(document.activeElement);
    live?.view.dispose();
    live?.frame.remove();
    live = null;
    source = sourceNow();
    if (isPlugin(name) && !pluginSides().some(({ key }) => key === name)) return void stage.replaceChildren(el("div", "side-gone", tr("side.view_is_gone", { name: viewLabel(name) })));
    if (name === "console") return;
    if (name === DOCUMENT) {
      const frame = el("div", "side-document agent-text");
      stage.replaceChildren(frame);
      openFileViewer(host.bridge as unknown as HandlerBridge, frame, params.file!, () => ctx.close());
      return;
    }
    live = makeView(host, name, homeOf(source), folder, params.review ?? null, state, first && !state && params.file ? { file: params.file, line: params.line ?? null } : {});
    settle();
    if (held) live.view.focus();
  };

  const settle = () => {
    live!.frame.classList.remove("off");
    if (isByFolder(name)) live!.frame.querySelector(".hx-header")!.prepend(folderButton);
    stage.replaceChildren(live!.frame);
    if (visible) {
      live!.view.shown?.(true);
      live!.view.layout?.();
    }
  };

  const parcel = params.parcel ? parcels.get(params.parcel) : undefined;
  if (parcel) {
    parcels.delete(params.parcel!);
    source = parcel.home.tabId;
    parcel.home = homeOf(source);
    live = parcel;
    settle();
  } else mount(saved?.state ?? null, true);
  paintBar();

  const sync = () => {
    if (!live) return;
    if (!isByFolder(name) && name !== "review" && sourceNow() !== source) return mount(live.view.save?.() ?? null);
    if (visible) {
      if (name === "tasks") (live.view as PluginView & { sync(): void }).sync();
      live.render();
    }
    const was = working;
    working = workPane(host.snapshot(), source)?.agent_status === "working";
    if (was && !working && visible && isByFolder(name)) live.view.shown?.(true);
  };
  const offSnapshot = host.onSnapshot(sync);
  const offSides = onPluginSidesChanged(() => {
    if (isPlugin(name) && pluginSides().find(({ key }) => key === name)?.side !== live?.made) mount(live?.view.save?.() ?? saved?.state ?? null);
  });

  const show = () => {
    const wanted = ctx.paneId ? asked.get(ctx.paneId) : undefined;
    if (!wanted || name !== "folder" || !live) return;
    asked.delete(ctx.paneId!);
    (live.view as FileViewer).openFile(wanted.path, wanted.line);
  };

  const stateNow = (): KeptTab => ({ folder, state: live?.view.save?.() ?? saved?.state ?? null });

  if (ctx.paneId) {
    const take = (): Taken => {
      const taken: Taken = {
        live,
        kept: stateNow(),
        giveBack() {
          if (!taken.live) return;
          live = taken.live;
          live.home = homeOf(source);
          settle();
        },
      };
      if (live) {
        rememberTops(live);
        live.view.shown?.(false);
        live.frame.remove();
        folderButton.remove();
      }
      live = null;
      return taken;
    };
    openTabs.set(ctx.paneId, { take, show });
    show();
  }

  const title = (): string => {
    if (name === DOCUMENT) return nameOf(params.file!);
    const label = viewLabel(name);
    if (name === "files") return (live?.view as FilesView | undefined)?.title() ?? label;
    if (name === "review") return nameOf(String(params.review?.file ?? params.review?.root ?? "")) || label;
    if (name === "tasks" || isPlugin(name)) return label;
    const open = name === "folder" ? (live?.view.save?.() as { path?: string | null } | null | undefined)?.path : null;
    return open ? nameOf(open) : `${label} · ${nameOf(folder)}`;
  };

  return {
    element: root,
    focus: () => (live ? live.view.focus() : root.focus()),
    layout() {
      if (live?.tops.length) restoreTops(live);
      live?.view.layout?.();
    },
    shown(next) {
      if (visible === next) return;
      visible = next;
      live?.view.shown?.(next);
      if (next) sync();
    },
    find: () => live?.view.find?.(),
    handleKey(event) {
      leaving = event.key === "Escape";
      const handled = live?.view.handleKey?.(event) ?? false;
      leaving = false;
      return handled;
    },
    copySelection: () => live?.view.copySelection?.() ?? null,
    holdsFocus: () => live?.view.holdsFocus?.() ?? false,
    save: stateNow,
    tab: (): PluginTabState => ({ title: title(), kept: light(stateNow()) }),
    dispose() {
      offSnapshot();
      offSides();
      if (ctx.paneId) openTabs.delete(ctx.paneId);
      live?.view.dispose();
      root.remove();
    },
  };
}

function light(kept: KeptTab): KeptTab {
  const { state } = kept;
  return state && typeof state === "object" && "undo" in state ? { ...kept, state: { ...state, undo: null } } : kept;
}

export const newTabViews = (tabId: string | null) => [
  ...VIEWS.filter(({ view }) => view !== "review").map(({ view, label, icon: name, key, detail }) => ({ view: view as ViewName, label, image: icon(name) as Element, key, detail })),
  ...sidesIn(tabId).map(({ key, side }) => ({ view: key as ViewName, label: side.title, image: iconElement(iconMarkup(side.icon)) as Element, key: "", detail: "" })),
];
