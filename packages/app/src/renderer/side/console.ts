import { tr } from "@handler/shared/i18n";
import type { TabSideInfo } from "@handler/shared";
import type { HostApi, PluginView } from "../plugin-host.js";
import { rendererFor } from "../panes-view.js";
import { el, errorText, shortenHome } from "../kit/call.js";

export interface ConsoleView extends PluginView {
  shown(visible: boolean): void;
  sync(info: TabSideInfo, folder: string | null): void;
}

export function createConsole(host: HostApi, tabId: string): ConsoleView {
  const root = el("div", "side-console-view");
  const strip = el("div", "side-console-strip off");
  const where = el("span", "side-console-where");
  const go = el("button", "hx-button", tr("side.go_to_this_folder"));
  strip.append(where, go);
  const stage = el("div", "side-console");
  const ended = el("div", "side-console-ended off");
  const message = el("span");
  const again = el("button", "hx-button hx-primary", tr("side.new_console"));
  ended.append(message, again);
  root.append(strip, stage, ended);

  let info: TabSideInfo | null = null;
  let folder: string | null = null;
  let mounted: string | null = null;
  let visible = false;
  let starting = false;
  let started = false;

  const paint = () => {
    const away = !!mounted && !!folder && !!info?.console_cwd && info.console_cwd !== folder && !info.console_busy;
    strip.classList.toggle("off", !away);
    if (away) where.textContent = tr("side.console_folder", { consoleCwd: shortenHome(info!.console_cwd!) });
    ended.classList.toggle("off", mounted !== null || starting);
    stage.classList.toggle("off", mounted === null);
  };

  const mount = () => {
    const paneId = info?.console_pane_id ?? null;
    if (paneId === mounted && (!paneId || rendererFor(paneId, "terminal").element.parentElement === stage)) return;
    mounted = paneId;
    if (!paneId) {
      delete stage.dataset.paneId;
      message.textContent = tr("side.the_console_ended");
      return;
    }
    started = true;
    stage.dataset.paneId = paneId;
    const renderer = rendererFor(paneId, "terminal");
    stage.replaceChildren(renderer.element);
    if (visible) {
      renderer.layout();
      if (root.closest(".pane.focused")) renderer.focus();
    }
  };

  const start = async () => {
    if (starting || !folder) return;
    starting = true;
    paint();
    try {
      const result = (await host.bridge.request("side.console", { tab_id: tabId, cwd: folder })) as unknown as TabSideInfo;
      info = result;
      mount();
    } catch (error) {
      message.textContent = errorText(error);
      started = true;
    }
    starting = false;
    paint();
  };

  again.addEventListener("click", () => void start());
  go.addEventListener("click", () => {
    if (!mounted || !folder) return;
    if (/[\x00-\x1f\x7f]/.test(folder)) return host.notify(tr("side.cant_go_to_this_folder"), tr("side.the_folder_name_contains_invisible_control"));
    host.bridge.notify("pane.write", { pane_id: mounted, data: `\x15cd '${folder.replaceAll("'", "'\\''")}'\r` });
    rendererFor(mounted, "terminal").focus();
  });

  return {
    element: root,
    shown(next) {
      visible = next;
      if (!visible) return;
      if (mounted) rendererFor(mounted, "terminal").layout();
      else if (!started) void start();
    },
    sync(next, at) {
      folder = at;
      if (!starting) {
        info = next;
        mount();
      }
      if (visible && !mounted && !started) void start();
      paint();
    },
    layout() {
      if (visible && mounted) rendererFor(mounted, "terminal").layout();
    },
    focus() {
      if (mounted) rendererFor(mounted, "terminal").focus();
      else again.focus();
    },
    copySelection() {
      return mounted ? (rendererFor(mounted, "terminal").copySelection?.() ?? null) : null;
    },
    dispose() {
      root.remove();
    },
  };
}
