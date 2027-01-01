import { tr } from "@handler/shared/i18n";
import { icon } from "./icons.js";
import type { Item, ToolItem } from "./transcript.js";
import { countDiff, editHunks, el, relativePath, renderDiff, type Hunk } from "./view.js";

export interface TurnChanges {
  key: string;
  edits: ToolItem[];
}

interface FileChange {
  path: string;
  hunks: Hunk[];
}

const EDITS = new Set(["Edit", "MultiEdit", "Write"]);

function editsIn(items: Item[]): ToolItem[] {
  return items.flatMap((item) => {
    if (item.kind !== "tool") return [];
    if (EDITS.has(item.name)) return item.result && !item.result.isError && !item.denied ? [item] : [];
    return editsIn(item.children);
  });
}

function starts(item: Item): boolean {
  return item.kind === "incoming" || (item.kind === "user" && !item.text.startsWith("[Request interrupted by user"));
}

export function turnChanges(items: Item[], focus: boolean, working: boolean): Map<Item, TurnChanges> {
  const found = new Map<Item, TurnChanges>();
  let turn: Item[] = [];
  const close = () => {
    const edits = editsIn(turn);
    const last = focus ? turn.findLast((item) => item.kind === "text") : turn.at(-1);
    if (edits.length && last) found.set(last, { key: edits.map((edit) => edit.id).join(" "), edits });
    turn = [];
  };
  for (const item of items) {
    if (starts(item)) close();
    turn.push(item);
  }
  if (!working) close();
  return found;
}

function filesOf(edits: ToolItem[]): FileChange[] {
  const files = new Map<string, FileChange>();
  for (const edit of edits) {
    const path = String(edit.input.file_path ?? "");
    const file = files.get(path) ?? { path, hunks: [] };
    file.hunks.push(...(editHunks(edit) ?? []));
    files.set(path, file);
  }
  return [...files.values()];
}

function counts(hunks: Hunk[]): HTMLElement[] {
  const { added, removed } = countDiff(hunks);
  return [el("span", "ag-changes-add", `+${added}`), el("span", "ag-changes-del", `−${removed}`)];
}

function fold(className: string, head: HTMLElement[], fill: () => HTMLElement[]): HTMLDetailsElement {
  const box = el("details", className);
  const summary = el("summary");
  summary.append(icon("chevron", "ag-chevron"), ...head);
  box.append(summary);
  box.addEventListener("toggle", () => {
    if (box.open && box.childElementCount === 1) box.append(...fill());
  });
  return box;
}

function fileRow({ path, hunks }: FileChange, cwd: string | null): HTMLElement {
  const name = el("span", "ag-turn-path", relativePath(path, cwd));
  name.title = path;
  const open = el("a", "ag-path", tr("chat.open"));
  open.dataset.path = path;
  if (hunks[0]) open.dataset.line = String(hunks[0].newStart);
  return fold("ag-turn-file", [name, ...counts(hunks), open], () => [renderDiff(hunks, true)]);
}

export function renderTurnChanges({ edits }: TurnChanges, cwd: string | null): HTMLElement {
  const files = filesOf(edits);
  return fold("ag-turn", [el("span", "ag-turn-label", tr("chat.file_edited", { count: files.length })), ...counts(files.flatMap((file) => file.hunks))], () => files.map((file) => fileRow(file, cwd)));
}
