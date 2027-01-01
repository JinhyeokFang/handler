import type { PluginPaneInfo, PopupInfo, PopupSize } from "@handler/shared";
import type { Daemon } from "../daemon.js";
import { ApiFailure } from "../state.js";

const MIN_COLS = 6;
const MIN_ROWS = 4;
const BORDER = 2;
const SCROLLBAR_FROM = 4;

export interface PopupOpenRequest {
  width: PopupSize | null;
  height: PopupSize | null;
  title: string | null;
  argv?: string[] | null;
  cwd?: string | null;
  env?: Record<string, string>;
  plugin?: PluginPaneInfo | null;
}

function cells(size: PopupSize | null, available: number, least: number): number {
  const asked = size === null ? Math.floor(available / 2) : typeof size === "number" ? size : Math.floor((available * Number(size.slice(0, -1))) / 100);
  return Math.min(available, Math.max(least, asked));
}

export function popupTerminalSize(width: PopupSize | null, height: PopupSize | null, area: { width: number; height: number }): { cols: number; rows: number } | null {
  const outer = { cols: cells(width, area.width, MIN_COLS), rows: cells(height, area.height, MIN_ROWS) };
  if (outer.cols < MIN_COLS || outer.rows < MIN_ROWS) return null;
  const inner = outer.cols - BORDER;
  return { cols: inner <= SCROLLBAR_FROM ? inner : inner - 1, rows: outer.rows - BORDER };
}

export class PopupManager {
  private current: PopupInfo | null = null;
  private counter = 0;

  constructor(private readonly daemon: Daemon) {
    daemon.on("popup_pane_closed", (paneId) => {
      if (this.current?.pane_id === paneId) this.finish();
    });
  }

  get popup(): PopupInfo | null {
    return this.current;
  }

  open(request: PopupOpenRequest): PopupInfo {
    if (this.current) throw new ApiFailure("ui_busy", "a popup pane is already open");
    const workspace = this.daemon.state.focusedWorkspace();
    const tab = workspace ? this.daemon.state.activeTab(workspace) : null;
    const popupId = `popup-${++this.counter}`;
    let paneId: string | null = null;
    if (request.argv) {
      if (!tab) throw new ApiFailure("workspace_not_found", "no active workspace");
      const size = popupTerminalSize(request.width, request.height, this.daemon.terminalArea);
      if (!size) throw new ApiFailure("popup_too_small", "terminal area too small for popup");
      const pane = this.daemon.state.createDetachedPane(tab.id, {
        cwd: request.cwd ?? this.daemon.paneCwd(tab.focusedPaneId) ?? process.env.HOME ?? "/",
        kind: "terminal",
        label: request.title,
        popupId,
        launchArgv: request.argv,
      });
      if (request.env && Object.keys(request.env).length > 0) this.daemon.paneEnv.set(pane.id, request.env);
      this.daemon.spawnTerminal(pane, null, size);
      if (pane.restoreError) {
        const reason = pane.restoreError;
        this.daemon.closePane(pane.id);
        throw new ApiFailure("popup_open_failed", reason);
      }
      paneId = pane.id;
      this.daemon.publish("pane_created", { pane: this.daemon.paneInfo(pane) }, "window");
    }
    this.current = {
      popup_id: popupId,
      workspace_id: workspace?.id ?? null,
      tab_id: tab?.id ?? null,
      width: request.width,
      height: request.height,
      pane_id: paneId,
      plugin: request.plugin ?? null,
      title: request.title,
    };
    this.daemon.publish("popup_opened", { popup: this.current });
    return this.current;
  }

  close(): void {
    const popup = this.current;
    if (!popup) throw new ApiFailure("popup_not_open", "no popup is open");
    if (popup.pane_id && this.daemon.state.panes.has(popup.pane_id)) this.daemon.closePane(popup.pane_id);
    else this.finish();
  }

  private finish(): void {
    const popup = this.current;
    if (!popup) return;
    this.current = null;
    this.daemon.publish("popup_closed", { popup_id: popup.popup_id });
  }
}
