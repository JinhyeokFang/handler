import type { ListRow } from "./dialogs.js";

export interface PaneTalk {
  pick(title: string, rows: ListRow[], current: string | null, chosen: (value: string) => void): void;
  say(text: string): void;
  fail(error: unknown): void;
}

const panes = new Map<string, PaneTalk>();

export function provideTalk(paneId: string, talk: PaneTalk): () => void {
  panes.set(paneId, talk);
  return () => {
    if (panes.get(paneId) === talk) panes.delete(paneId);
  };
}

export const paneTalk = (paneId: string): PaneTalk | null => panes.get(paneId) ?? null;
