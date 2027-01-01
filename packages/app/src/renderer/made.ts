import { lastPart } from "@handler/shared/talk/home";
import { tr } from "@handler/shared/i18n";
import type { MadeBy, MadeFile, MadeList, MadePull, MadeScreen, PaneMade } from "@handler/shared";
import { bridge } from "./bridge.js";

const REFRESH_MS = 15_000;
const DAY_MS = 86_400_000;
const LINE = { screens: 2, pulls: 3, files: 2 };

export interface MadeItem {
  kind: "screen" | "pull" | "file";
  target: string;
  label: string;
  about: string;
}

let panes: PaneMade[] = [];
let known = "";
let loading = false;
let again = false;
let loadedAt = 0;
const listeners = new Set<() => void>();

export function madeOf(paneId: string | null): PaneMade | null {
  return panes.find((pane) => pane.pane_id === paneId) ?? null;
}

export function onMade(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function loadMade(): Promise<void> {
  again = true;
  if (loading) return;
  loading = true;
  try {
    while (again) {
      again = false;
      loadedAt = Date.now();
      panes = ((await bridge.request("made.list")) as unknown as MadeList).panes;
    }
  } catch {
    return;
  } finally {
    loading = false;
  }
  const text = JSON.stringify(panes);
  if (text === known) return;
  known = text;
  for (const listener of listeners) listener();
}

export function refreshMade(): void {
  if (Date.now() - loadedAt >= REFRESH_MS) void loadMade();
}

const joined = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");
const byWhom = (by: MadeBy | null) => by?.tab;

export function pullState({ state, draft, conflict, checks }: MadePull): string {
  if (state !== "open") return state === "merged" ? tr("chat.pr_merged") : tr("chat.pr_closed");
  return joined(draft ? tr("chat.pr_draft") : tr("chat.pr_open"), conflict ? tr("chat.pr_conflicts") : "", { none: "", running: tr("chat.pr_checks_running"), passed: tr("chat.pr_checks_passed"), failed: tr("chat.pr_checks_failed") }[checks.state]);
}

export function screenItem({ url, folder, branch, by }: MadeScreen): MadeItem {
  return { kind: "screen", target: url, label: url.replace(/^https?:\/\//, ""), about: joined(folder, branch, byWhom(by)) };
}

export function pullItem(pull: MadePull): MadeItem {
  return { kind: "pull", target: pull.url, label: `${pull.repo.split("/").pop()} #${pull.number}`, about: joined(pull.title, pullState(pull), byWhom(pull.by)) };
}

export function fileItem({ path }: MadeFile): MadeItem {
  return { kind: "file", target: path, label: lastPart(path), about: path };
}

export function madeLine(paneId: string | null, now: number, result: string | null = null): { items: MadeItem[]; more: number } {
  const made = madeOf(paneId);
  if (!made) return { items: [], more: 0 };
  const here = ({ by }: { by: MadeBy | null }) => !by?.pane_id;
  const screens = made.screens.filter(here).map(screenItem);
  const pulls = made.pulls.filter(here).map(pullItem);
  const files = made.files.filter(({ path, at }) => path !== result && now - at < DAY_MS).map(fileItem);
  const items = [...screens.slice(0, LINE.screens), ...pulls.slice(0, LINE.pulls), ...files.slice(0, LINE.files)];
  return { items, more: screens.length + pulls.length + files.length - items.length };
}
