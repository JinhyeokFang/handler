import { tr } from "@handler/shared/i18n";
import type { HostApi, PluginSideView, PluginView, PluginViewContext } from "@handler/shared/plugin-api";
import { el, errorText } from "../kit/call.js";
import { brokenPart, guarded, pluginSides, reportPluginError } from "../plugin-host.js";
import { createChanges } from "./changes.js";
import { createFiles } from "./files.js";
import { ENTRY, PLUGIN_ID, workPane } from "./follow.js";
import { createReview, type ReviewParams } from "./review.js";
import { createTasks } from "./tasks.js";
import { createViewer } from "./viewer.js";

export type SideView = "files" | "folder" | "changes" | "console" | "tasks" | "review";
export type PluginSideName = `${string}/${string}`;
export type ViewName = SideView | PluginSideName;

export const VIEWS: { view: SideView; label: string; icon: string; key: string; detail: string }[] = [
  { view: "files", label: tr("side.file"), icon: "file", key: "F", detail: tr("side.file_detail") },
  { view: "folder", label: tr("side.folder"), icon: "folder", key: "O", detail: tr("side.folder_detail") },
  { view: "changes", label: tr("side.changes"), icon: "changes", key: "H", detail: tr("side.changes_detail") },
  { view: "console", label: tr("side.console"), icon: "terminal", key: "S", detail: tr("side.console_detail") },
  { view: "tasks", label: tr("side.tasks"), icon: "tasks", key: "K", detail: tr("side.tasks_detail") },
  { view: "review", label: tr("side.review"), icon: "pencil", key: "", detail: "" },
];

export const isPlugin = (view: string): view is PluginSideName => view.includes("/");

export const isByFolder = (view: string): boolean => view === "folder" || view === "changes";

export const sidesIn = (tabId: string | null) => pluginSides().filter(({ side }) => !!tabId && (side.here?.(tabId) ?? true));

export interface SideHome {
  readonly tabId: string;
  readonly paneId: string | null;
  folder(): string;
  name(): string | null;
  close(): void;
  endReview(): void;
  openFile(path: string, line: number | null): void;
  changed(): void;
}

export interface LiveView {
  readonly key: string;
  readonly name: ViewName;
  readonly frame: HTMLElement;
  readonly view: PluginView;
  readonly made: unknown;
  render(): void;
  home: SideHome;
  tops: [Element, number, number][];
}

export const keyOf = (view: ViewName, folder: string, review: Record<string, unknown> | null): string => (isByFolder(view) ? `${view} ${folder}` : view === "review" ? `review ${String(review?.opened_at)}` : view);

export function makeView(host: HostApi, name: Exclude<ViewName, "console">, home: SideHome, folder: string, review: Record<string, unknown> | null, saved: unknown, params: Record<string, unknown> = {}): LiveView {
  let now = home;
  let made: unknown = null;
  let render = () => undefined as void;
  const contextFor = (given: unknown, close = () => now.close()): PluginViewContext => ({
    pluginId: PLUGIN_ID,
    entrypointId: ENTRY,
    placement: "split",
    params: given,
    get paneId() {
      return now.paneId;
    },
    popupId: null,
    host,
    saved,
    close,
    changed: () => now.changed(),
  });
  const openFile = (path: string, line: number | null = null) => now.openFile(path, line);

  const fromPlugin = (): PluginView => {
    const { pluginId, side } = pluginSides().find(({ key }) => key === name)!;
    let view: PluginSideView;
    try {
      view = side.create({ host, tabId: home.tabId, saved, folder: () => now.folder(), close: () => now.close() });
    } catch (error) {
      reportPluginError(pluginId, `side ${side.id}`, error);
      view = { element: brokenPart(tr("side.a_plugin_error_occurred_while_opening", { error: errorText(error) })) };
    }
    const safe = guarded(pluginId, view);
    made = side;
    render = () => safe.render?.();
    return {
      element: view.element,
      focus: () => (safe.focus ? safe.focus() : frame.closest<HTMLElement>("[tabindex]")?.focus()),
      shown: (visible) => safe.shown?.(visible),
      layout: () => safe.layout?.(),
      find: () => safe.find?.(),
      handleKey: (event) => safe.handleKey?.(event) === true,
      copySelection: () => safe.copySelection?.() ?? null,
      save: () => safe.save?.() ?? null,
      dispose: () => safe.dispose?.(),
    };
  };

  const create = (): PluginView => {
    if (isPlugin(name)) return fromPlugin();
    if (name === "folder") return createViewer(contextFor({ ...params, root: folder }));
    if (name === "changes") {
      return createChanges(
        contextFor({
          mode: "diff",
          docked: true,
          root: folder,
          open: openFile,
          get target_pane() {
            return workPane(host.snapshot(), now.tabId)?.pane_id ?? null;
          },
        }),
      );
    }
    if (name === "tasks") return createTasks(contextFor(null), home.tabId, openFile, () => now.name());
    if (name === "review") {
      const asked = review as unknown as ReviewParams;
      const context = contextFor(asked, () => now.endReview());
      return asked.mode === "diff" ? createChanges(context) : createReview(context);
    }
    return createFiles(contextFor(null), home.tabId);
  };

  const frame = el("div", "side-view off");
  const view = create();
  frame.append(view.element);
  return {
    key: keyOf(name, folder, review),
    name,
    frame,
    view,
    made,
    render: () => render(),
    get home() {
      return now;
    },
    set home(next) {
      now = next;
    },
    tops: [],
  };
}

export function rememberTops(live: LiveView): void {
  live.tops = [live.frame, ...live.frame.querySelectorAll("*")].filter((element) => element.scrollTop > 0 || element.scrollLeft > 0).map((element) => [element, element.scrollTop, element.scrollLeft]);
}

export function restoreTops(live: LiveView): void {
  for (const [element, top, left] of live.tops) {
    if (element.scrollTop === 0) element.scrollTop = top;
    if (element.scrollLeft === 0) element.scrollLeft = left;
  }
  live.tops = [];
}
