import type { PaneInfo, PaneKind } from "@handler/shared";
import type { HandlerBridge } from "../bridge.js";

export interface PaneRenderer {
  readonly element: HTMLElement;
  screen(data: string, cols: number, rows: number): void;
  output(data: string): void;
  layout(): void;
  focus(): void;
  dispose(): void;
  update?(info: PaneInfo): void;
  handleKey?(event: KeyboardEvent): boolean;
  paste?(text: string): void;
  pasteFiles?(files: File[]): void;
  quote?(text: string): void;
  copySelection?(): string | null;
  find?(): void;
  show?(uuid: string, tool?: string): void;
  holdsFocus?(): boolean;
  reconnect?(): void;
  limit?(size: { cols: number; rows: number } | null): void;
  saveView?(): unknown;
  restoreView?(saved: unknown): void;
  settled?(): Promise<unknown>;
  shown?(visible: boolean): void;
  keep?(): void;
  linkPath?(link: HTMLElement): { path: string; line: number | null } | null;
}

export type PaneRendererFactory = (paneId: string, bridge: HandlerBridge, info: PaneInfo | undefined) => PaneRenderer;

const factories = new Map<PaneKind, PaneRendererFactory>();

export function registerPaneRenderer(kind: PaneKind, factory: PaneRendererFactory): void {
  factories.set(kind, factory);
}

export function createPaneRenderer(kind: PaneKind, paneId: string, bridge: HandlerBridge, info?: PaneInfo): PaneRenderer {
  const factory = factories.get(kind) ?? factories.get("terminal");
  if (!factory) throw new Error(`no renderer for pane kind ${kind}`);
  return factory(paneId, bridge, info);
}
