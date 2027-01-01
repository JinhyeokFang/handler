import { pathIn } from "@handler/shared/talk/home";
import { tr } from "@handler/shared/i18n";
import { prefs } from "../prefs.js";
import type { PluginView, PluginViewContext } from "../plugin-host.js";
import { agoText, el, errorText, ext, keyName } from "../kit/call.js";
import { shareWriting } from "../kit/kept.js";
import { createFindBar, findInside, type SavedFindBar } from "../kit/find-bar.js";
import { escapeHtml, highlightLines, parseDiff, splitPatch, type DiffLine } from "../kit/render.js";
import { deliverToAgent } from "./deliver.js";
import { formatReview } from "./review.js";

export interface ChangesParams {
  docked?: boolean;
  mode: "diff";
  root: string;
  target_pane: string | null;
  gate?: boolean;
  pick?: boolean;
  open?(path: string, line: number | null): void;
}

type ChangeKind = "uncommitted" | "unstaged" | "staged" | "branch" | "commit" | "range" | "pr";

interface ChangeRow {
  id: ChangeKind;
  label: string;
  from: string | null;
  to: string | null;
  added: number;
  removed: number;
  files: number;
  time: number | null;
}

interface CommitRow {
  sha: string;
  short: string;
  subject: string;
  author: string;
  time: number;
  added: number;
  removed: number;
  files: number;
}

interface Target {
  kind: ChangeKind;
  from?: string;
  to?: string;
  pr?: string;
  title: string;
}

interface Changeset {
  title: string;
  diff: string;
  base_rev: string | null;
  head_rev: string | null;
}

interface Note {
  id: string;
  file: string | null;
  start: number | null;
  end: number | null;
  old: boolean;
  selection: string;
  comment: string;
  suggestion: string | null;
  scope: "lines" | "file" | "global";
  outside: boolean;
  outdated: boolean;
}

interface Unfinished {
  note: Note;
  text: string;
}

interface Drafts {
  words: Unfinished | null;
  code: Unfinished | null;
}

interface Spot {
  file: string | null;
  kind: DiffLine["kind"];
  old: number | null;
  now: number | null;
}

interface SavedChanges {
  target: Target | null;
  view: "picker" | "diff" | "file";
  top: number;
  cursor: Spot | null;
  anchor: Spot | null;
  picking: boolean;
  file: { path: string; rev: string | null; cursor: number; anchor: number | null; readOnly: boolean } | null;
  viewed: [path: string, mark: number][];
  limits: [string, number][];
  kind: FileKind | "all";
  hideViewed: boolean;
  showNotes: boolean;
  filter: string;
  picked: number;
  composing: { scope: Note["scope"]; suggest: boolean; caret?: [from: number, to: number] } | null;
  find?: SavedFindBar | null;
  drafts: Drafts;
}

interface KeptNote {
  id: string;
  target: string;
  note: Note;
}

const slotOf = (note: Note): keyof Drafts => (note.suggestion === null ? "words" : "code");

interface FileView {
  path: string;
  rev: string | null;
  text: string;
  cursor: number;
  anchor: number | null;
  changed: Set<number>;
  readOnly: boolean;
}

interface FileEntry {
  path: string;
  kind: FileKind;
  added: number;
  removed: number;
  first: number;
  text: string;
}

type FileKind = "code" | "tests" | "docs" | "config" | "generated" | "other";
const KIND_CYCLE: (FileKind | "all")[] = ["all", "code", "tests", "docs", "config", "generated", "other"];

interface Settings {
  layout: "unified" | "split";
  wrap: boolean;
  lineNumbers: boolean;
  whitespace: boolean;
  tabWidth: number;
  notes: "panel" | "inline" | "both";
  fileList: boolean;
}

const DEFAULTS: Settings = { layout: "unified", wrap: false, lineNumbers: true, whitespace: true, tabWidth: 4, notes: "panel", fileList: true };
const STORE_KEY = "handler.annotate.review-settings";

function loadSettings(): Settings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(prefs.getItem(STORE_KEY) ?? "{}") as Partial<Settings>) };
  } catch {
    return { ...DEFAULTS };
  }
}

const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|java|kt|kts|swift|c|cc|cpp|h|hpp|m|mm|cs|php|scala|sh|bash|zsh|lua|sql|vue|svelte|css|scss|less|html|ex|exs|erl|dart|r|pl|clj|hs|ml|zig|nim)$/i;

function kindOf(path: string): FileKind {
  const lower = path.toLowerCase();
  const name = lower.split("/").pop() ?? lower;
  if (/(^|\/)(tests?|__tests__|spec|fixtures)\//.test(lower) || /\.(test|spec)\.[a-z]+$/.test(name) || /_test\.go$/.test(name) || /^test_.*\.py$/.test(name) || name.endsWith(".snap") || /\.stories\.[a-z]+$/.test(name)) return "tests";
  if (/(^|\/)(vendor|node_modules|dist)\//.test(lower) || /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|cargo\.lock|poetry\.lock|gemfile\.lock|composer\.lock|go\.sum|bun\.lockb?)$/.test(lower) || /\.(min\.js|map|pb\.go|g\.dart)$/.test(name)) return "generated";
  if (/\.(md|markdown|mdx|rst|txt)$/.test(name) || /^(readme|license|changelog)(\.|$)/.test(name) || /(^|\/)docs\//.test(lower)) return "docs";
  if (/\.(json|ya?ml|toml|ini|cfg|conf|env)$/.test(name) || name.startsWith(".") || /^(dockerfile|makefile|procfile)$/.test(name) || /\.config\.[a-z]+$/.test(name)) return "config";
  if (CODE_EXT.test(name)) return "code";
  return "other";
}

const KEYWORDS = new Set(["const", "let", "var", "function", "return", "if", "else", "for", "while", "import", "export", "from", "new", "this", "true", "false", "null", "undefined", "async", "await", "class", "def", "self", "type", "interface", "public", "private", "static", "void", "string", "number", "boolean", "int", "fn", "pub", "use", "mod", "struct", "impl", "let", "in", "of", "case", "switch", "break", "continue", "default", "try", "catch", "throw", "and", "or", "not", "is", "None", "True", "False", "elif", "with", "as"]);

function targetKey(target: Target): string {
  return [target.kind, target.from ?? "", target.to ?? "", target.pr ?? ""].join(":");
}

function hunkHead(head: string): string {
  if (!/^(rename from|copy from|old mode) /m.test(head)) return head;
  const path = /^\+\+\+ ("?)b\/(.*)$/m.exec(head);
  return path ? `--- ${path[1]}a/${path[2]}\n+++ ${path[1]}b/${path[2]}\n` : head;
}

function statText(added: number, removed: number, files: number): string {
  return files === 0 ? tr("review.no_changes") : tr("review.file", { added, removed, files });
}

function markOf(text: string): number {
  let mark = text.length;
  for (let at = 0; at < text.length; at += 1) mark = (mark * 31 + text.charCodeAt(at)) >>> 0;
  return mark;
}

const FILE_ROWS = 1500;
const MORE_ROWS = 3000;

const UNCOMMITTED: Target = { kind: "uncommitted", from: undefined, to: undefined, title: tr("review.uncommitted_changes") };

export function createChanges(ctx: PluginViewContext): PluginView {
  const host = ctx.host;
  const params = ctx.params as ChangesParams;
  const settings = loadSettings();
  const root = el("div", "hx-root hx-review");
  root.tabIndex = 0;
  const header = el("div", "hx-header");
  const title = el("span", "hx-title", tr("review.changes"));
  const subtitle = el("span", "hx-muted");
  const chips = el("span");
  const grow = el("span");
  grow.style.flex = "1";
  const layoutButton = el("button", "hx-button");
  const pickButton = el("button", "hx-button", tr("review.choose_what_to_review_p"));
  const sendButton = el("button", "hx-button hx-primary", tr("review.send_e"));
  const approveButton = el("button", "hx-button hx-primary", tr("review.approve_a"));
  const closeButton = el("button", "hx-button", tr("review.close_q"));
  header.append(title, subtitle, chips, grow, layoutButton, pickButton);
  if (params.gate) header.appendChild(approveButton);
  header.append(sendButton);
  if (!params.docked) header.append(closeButton);
  const body = el("div", "hx-body hx-annotate");
  const fileBox = el("div", "hx-filebox");
  const filter = el("input", "hx-input");
  filter.dataset.carried = "";
  filter.placeholder = tr("review.find_a_file");
  const fileList = el("div", "hx-list");
  fileBox.append(filter, fileList);
  const content = el("div", "hx-code-view");
  const notesBox = el("div", "hx-side");
  const stage = el("div", "hx-review-stage");
  const undoBar = el("div", "hx-edit-notice");
  undoBar.hidden = true;
  stage.append(undoBar, content);
  body.append(fileBox, stage, notesBox);
  const finder = createFindBar(findInside(content, content, () => root.focus()), () => stage);
  const watcher = new MutationObserver(() => finder.refresh());
  watcher.observe(content, { childList: true, subtree: true });
  const footer = el("div", "hx-footer");
  const hint = el("span", "hx-hint");
  const status = el("span", "hx-status");
  footer.append(hint, el("span", "hx-grow"), status);
  root.append(header, body, footer);

  let view: "picker" | "diff" | "file" = "picker";
  let target: Target | null = null;
  let changeset: Changeset | null = null;
  let lines: DiffLine[] = [];
  let files: FileEntry[] = [];
  let cursor = -1;
  let anchor: number | null = null;
  let dragging = false;
  let picking = false;
  const viewed = new Set<string>();
  let kindFilter: FileKind | "all" = "all";
  let hideViewed = false;
  let showNotes = true;
  const notesByTarget = new Map<string, Note[]>();
  let lastRemoved: { note: Note; index: number } | null = null;
  let composing: { note: Note; textarea: HTMLTextAreaElement } | null = null;
  let drafts: Drafts = { words: null, code: null };
  const limits = new Map<string, number>();
  let picker: { items: ChangeRow[]; commits: CommitRow[]; more: boolean; index: number; marks: number[] } = { items: [], commits: [], more: false, index: 0, marks: [] };
  let fileView: FileView | null = null;
  const back: { cursor: number; file: FileView | null }[] = [];
  const forward: { cursor: number; file: FileView | null }[] = [];
  let chooser: { box: HTMLElement; items: string[]; index: number; done: (index: number | null) => void } | null = null;
  let menu: { box: HTMLElement; index: number } | null = null;
  let drawn: DiffLine[] | null = null;
  let repoRoot = params.root;
  let reverted: { patch: string; staged: boolean; text: string } | null = null;
  let reverting = false;
  let seenTop = 0;
  let owedTop: number | null = null;
  const placed = new Map<number, HTMLElement[]>();
  const fileRows = new Map<string, HTMLElement>();

  const setStatus = (text: string) => {
    status.textContent = text;
  };

  const notes = (): Note[] => {
    if (!target) return [];
    const key = targetKey(target);
    if (!notesByTarget.has(key)) notesByTarget.set(key, []);
    return notesByTarget.get(key)!;
  };

  const written = (): Drafts => {
    if (!composing) return drafts;
    const { note, textarea } = composing;
    return { ...drafts, [slotOf(note)]: textarea.value.trim() && textarea.value !== (note.suggestion ?? "") ? { note, text: textarea.value } : null };
  };

  const kept = shareWriting<KeptNote, Drafts>(`changes ${params.root} ${params.target_pane ?? ""}`, {
    rows: () => [...notesByTarget].flatMap(([key, list]) => list.map((note) => ({ id: note.id, target: key, note }))),
    draft() {
      const now = written();
      return now.words || now.code ? now : null;
    },
    adopt(rows) {
      notesByTarget.clear();
      for (const { target: key, note } of rows) notesByTarget.set(key, [...(notesByTarget.get(key) ?? []), note]);
      if (target && !composing) rerender();
    },
    older(value) {
      const { notes: lists = [], drafts: before } = value as { notes?: [string, Note[]][]; drafts?: Drafts };
      const rows = lists.flatMap(([key, list]) => list.map((note) => ({ id: `${key} ${JSON.stringify(note)}`, target: key, note })));
      return { rows: rows.map((row) => ({ ...row, note: { ...row.note, id: row.id } })), open: (before?.words || before?.code ? { older: before } : {}) as Record<string, Drafts> };
    },
  });

  const saveSettings = () => {
    prefs.setItem(STORE_KEY, JSON.stringify(settings));
  };

  const applySettings = () => {
    root.classList.toggle("hx-wrap", settings.wrap);
    root.classList.toggle("hx-no-ln", !settings.lineNumbers);
    content.style.tabSize = String(settings.tabWidth);
    layoutButton.textContent = settings.layout === "split" ? tr("review.split_unified_u") : tr("review.unified_split_u");
    fileBox.style.display = view === "picker" || !settings.fileList ? "none" : "";
    notesBox.style.display = view === "picker" || !showNotes || settings.notes === "inline" ? "none" : "";
    chips.replaceChildren();
    if (!settings.whitespace) chips.appendChild(el("span", "hx-chip", tr("review.whitespace_changes_hidden")));
    if (kindFilter !== "all") chips.appendChild(el("span", "hx-chip", kindFilter));
    if (hideViewed) chips.appendChild(el("span", "hx-chip", tr("review.viewed_files_hidden")));
  };

  const updateHint = () => {
    if (view === "picker") hint.textContent = tr("review.j_k_to_move_space_to");
    else if (view === "file") hint.textContent = fileView?.readOnly ? tr("review.esc_for_changes_o_to_go") : tr("review.drag_or_press_v_to_select");
    else hint.textContent = tr(params.gate ? "review.keys_in_changes_with_approval" : "review.keys_in_changes");
  };

  const fileOfIndex = (index: number): string | null => lines[index]?.file ?? null;

  const hunkOf = (index: number): number => {
    for (let i = index; i >= 0; i -= 1) if (lines[i]!.kind === "hunk" || lines[i]!.kind === "file") return i;
    return 0;
  };

  const isContent = (line: DiffLine | undefined) => !!line && (line.kind === "add" || line.kind === "del" || line.kind === "ctx");

  const range = (): [number, number] | null => {
    if (cursor < 0) return null;
    if (anchor === null) return [cursor, cursor];
    return [Math.min(anchor, cursor), Math.max(anchor, cursor)];
  };

  const visibleFiles = (): FileEntry[] => {
    const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean);
    return files.filter((file) => (kindFilter === "all" || file.kind === kindFilter) && (!hideViewed || !viewed.has(file.path)) && words.every((word) => file.path.toLowerCase().includes(word)));
  };

  const renderFiles = () => {
    fileList.replaceChildren();
    fileRows.clear();
    const current = fileOfIndex(cursor);
    const shown = visibleFiles();
    for (const file of shown) {
      const row = el("div", `hx-row${file.path === current ? " hx-selected" : ""}`);
      const tick = el("span", "hx-tick", viewed.has(file.path) ? "✓" : "");
      const count = notes().filter((note) => note.file === file.path).length;
      row.append(tick, el("span", "hx-main", file.path), el("span", "hx-meta", `${count > 0 ? `${count}✎ ` : ""}+${file.added} −${file.removed}`));
      row.title = `${file.path} (${file.kind})`;
      row.addEventListener("mousedown", () => jumpToFile(file.path));
      fileRows.set(file.path, row);
      fileList.appendChild(row);
    }
    if (shown.length === 0) fileList.appendChild(el("div", "hx-empty", files.length === 0 ? tr("review.no_files") : tr("review.no_results")));
  };

  const locationOf = (note: Note): string | null => {
    if (note.scope !== "lines" || note.start === null) return null;
    const span = note.end !== null && note.end !== note.start ? `lines ${note.start}-${note.end}` : `line ${note.start}`;
    return `${span}${note.old ? " (old)" : ""}${note.outside ? ` (${tr("review.not_in_changes")})` : ""}${note.outdated ? " (outdated)" : ""}`;
  };

  const whereText = (note: Note): string | null => {
    if (note.scope !== "lines" || note.start === null) return null;
    const several = note.end !== null && note.end !== note.start;
    const marks = [note.old ? tr("review.old_version") : "", note.outside ? tr("review.not_in_changes") : "", note.outdated ? tr("review.code_changed") : ""].filter(Boolean);
    return [several ? tr("review.lines", { lines: `${note.start}-${note.end}` }) : tr("review.line", { line: note.start }), ...marks.map((mark) => `(${mark})`)].join(" ");
  };

  const renderNotes = () => {
    notesBox.replaceChildren();
    const list = notes();
    notesBox.classList.toggle("hx-side-empty", list.length === 0 && !composing);
    notesBox.appendChild(el("div", "hx-header hx-muted", tr("review.comment", { count: list.length })));
    const scroll = el("div", "hx-list");
    if (composing && settings.notes === "panel") scroll.appendChild(composerSection());
    const groups = new Map<string, Note[]>();
    for (const note of list) {
      const key = note.scope === "global" ? tr("review.all_changes") : (note.file ?? "");
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(note);
    }
    for (const [group, items] of groups) {
      scroll.appendChild(el("div", "hx-group", group));
      for (const note of items) scroll.appendChild(noteSection(note));
    }
    notesBox.appendChild(scroll);
  };

  const noteSection = (note: Note): HTMLElement => {
    const section = el("div", "hx-section");
    const where = whereText(note) ?? (note.scope === "file" ? tr("review.whole_file") : "");
    if (where) section.appendChild(el("div", "hx-muted", where));
    if (note.selection) section.appendChild(el("pre", "hx-quote", note.selection));
    const text = el("div", undefined, note.comment);
    text.style.whiteSpace = "pre-wrap";
    section.appendChild(text);
    if (note.suggestion !== null) section.appendChild(el("pre", "hx-quote hx-suggest", note.suggestion));
    const actions = el("div");
    const remove = el("button", "hx-button", tr("review.delete"));
    remove.addEventListener("click", () => {
      const list = notes();
      const index = list.indexOf(note);
      if (index >= 0) {
        list.splice(index, 1);
        lastRemoved = { note, index };
        setStatus(tr("review.comment_deleted_u_to_restore"));
        rerender();
      }
    });
    if (note.scope === "lines" && note.file) {
      const go = el("button", "hx-button", tr("review.view"));
      go.addEventListener("click", () => {
        const index = lines.findIndex((line) => line.file === note.file && (note.old ? line.oldLine : line.newLine) === note.start);
        if (index >= 0) moveCursor(index, false);
      });
      actions.append(go);
    }
    actions.append(remove);
    section.appendChild(actions);
    return section;
  };

  const composerSection = (): HTMLElement => {
    const section = el("div", "hx-section hx-composer");
    if (!composing) return section;
    const note = composing.note;
    const where = whereText(note) ?? (note.scope === "file" ? tr("review.whole_file_2", { file: note.file }) : note.scope === "global" ? tr("review.all_changes") : "");
    if (where) section.appendChild(el("div", "hx-muted", where));
    if (note.selection && note.suggestion === null) section.appendChild(el("pre", "hx-quote", note.selection));
    section.append(composing.textarea, el("div", "hx-dim", note.suggestion !== null ? tr("review.edit_the_code_s_to_save") : tr("review.s_to_save_esc_to_cancel")));
    return section;
  };

  const lineNo = (value: number | null) => el("span", "hx-ln", value === null ? "" : String(value));

  const colored = new WeakMap<DiffLine, string>();
  const cellText = (line: DiffLine) => {
    const text = el("span", "hx-text");
    let html = colored.get(line);
    if (html === undefined) {
      html = line.file ? highlightLines(line.text, line.file)[0]! : escapeHtml(line.text);
      colored.set(line, html);
    }
    text.innerHTML = html;
    return text;
  };

  const place = (index: number, node: HTMLElement) => {
    const nodes = placed.get(index);
    if (nodes) nodes.push(node);
    else placed.set(index, [node]);
  };

  const rowFor = (index: number, selected: boolean): HTMLElement => {
    const line = lines[index]!;
    const row = el("div", `hx-diff-row hx-diff-${line.kind}`);
    row.dataset.index = String(index);
    place(index, row);
    if (selected) row.classList.add("hx-range");
    if (index === cursor) row.classList.add("hx-cursor");
    if (line.kind === "file") {
      row.textContent = line.text;
      if (viewed.has(line.text)) row.appendChild(el("span", "hx-chip", tr("review.viewed")));
      row.append(actions(index));
      return row;
    }
    if (line.kind === "hunk" || line.kind === "meta") {
      row.textContent = line.text;
      if (line.kind === "hunk") row.append(actions(index));
      return row;
    }
    const sign = el("span", "hx-sign", line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ");
    row.append(lineNo(line.oldLine), lineNo(line.newLine), sign, cellText(line));
    if (notes().some((note) => note.file === line.file && note.scope === "lines" && note.start !== null && (note.old ? line.oldLine : line.newLine) !== null && (note.old ? line.oldLine! : line.newLine!) >= note.start && (note.old ? line.oldLine! : line.newLine!) <= (note.end ?? note.start))) row.classList.add("hx-noted");
    return row;
  };

  const canRevert = () => settings.whitespace && (target?.kind === "uncommitted" || target?.kind === "unstaged");
  const canOpen = () => !!params.open && changeset?.head_rev === null && target?.kind !== "pr";

  const actions = (index: number): HTMLElement => {
    const box = el("span", "hx-row-actions");
    const add = (label: string, title: string, run: () => void) => {
      const button = el("button", "hx-button", label);
      button.type = "button";
      button.title = title;
      button.addEventListener("mousedown", (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
      button.addEventListener("click", run);
      box.append(button);
    };
    const whole = lines[index]!.kind === "file";
    if (canOpen()) add(tr("review.open"), tr("review.open_in_the_folder_view_and"), () => openForEdit(index));
    if (canRevert()) add(tr("review.revert"), whole ? tr("review.revert_all_changes_in_this_file") : tr("review.revert_only_this_part_r"), () => void revert(index));
    return box;
  };

  const openForEdit = (index: number) => {
    const line = lines[index];
    if (!line?.file || !canOpen()) return;
    if (/^deleted file/m.test(splitPatch(changeset!.diff)[files.findIndex((file) => file.path === line.file)]?.head ?? "")) {
      setStatus(tr("review.deleted_files_cant_be_opened"));
      return;
    }
    let at = line.newLine;
    for (let next = index; at === null && next < lines.length && lines[next]!.file === line.file; next += 1) at = lines[next]!.newLine;
    params.open!(pathIn(repoRoot, line.file), at);
  };

  const patchAt = (index: number): { patch: string; text: string; fresh?: string } | null => {
    const first = lines.findLastIndex((line, at) => at <= index && line.kind === "file");
    if (first < 0) return null;
    const file = splitPatch(changeset!.diff)[lines.slice(0, first).filter((line) => line.kind === "file").length];
    if (!file) return null;
    const name = lines[first]!.text;
    if (/^new file mode/m.test(file.head)) return { patch: file.head + file.hunks.join(""), text: tr("review.moved_the_new_file_to_the", { name }), fresh: name };
    if (index === first) return { patch: file.head + file.hunks.join(""), text: tr("review.reverted_all_changes_in", { name }) };
    const hunk = file.hunks[lines.slice(first, index + 1).filter((line) => line.kind === "hunk").length - 1];
    return hunk ? { patch: hunkHead(file.head) + hunk, text: tr("review.reverted_one_part_of", { name }) } : null;
  };

  const apply = async (patch: string, undo: boolean, staged: boolean, fresh?: string): Promise<boolean | null> => {
    if (reverting || !target) return null;
    reverting = true;
    try {
      if (fresh) await ext(host, "ext.fs.trash", { root: repoRoot, path: fresh });
      const done = !fresh && (await ext<{ staged: boolean }>(host, "ext.git.revert", { root: params.root, patch, undo, staged })).staged;
      const at = content.scrollTop;
      if (!(await openTarget(target, true))) {
        changeset = null;
        lines = [];
        files = [];
        cursor = -1;
        rerender();
      }
      content.scrollTop = at;
      return done;
    } catch (error) {
      setStatus(errorText(error));
      return null;
    } finally {
      reverting = false;
    }
  };

  const paintUndo = () => {
    undoBar.hidden = !reverted;
    if (!reverted) return;
    const undo = el("button", "hx-button hx-head-button", tr("review.undo"));
    undo.title = tr("review.put_the_reverted_change_back_z");
    undo.addEventListener("click", () => void undoRevert());
    const close = el("button", "hx-button hx-head-button", tr("review.close"));
    close.addEventListener("click", () => {
      reverted = null;
      paintUndo();
      root.focus();
    });
    undoBar.replaceChildren(el("span", "hx-main", reverted.text), undo, close);
  };

  const revert = async (index: number) => {
    if (!canRevert()) {
      setStatus(settings.whitespace ? tr("review.only_uncommitted_changes_can_be_reverted") : tr("review.changes_cant_be_reverted_while_whitespace"));
      return;
    }
    const found = patchAt(index);
    if (!found) return;
    const staged = await apply(found.patch, false, target!.kind === "uncommitted", found.fresh);
    if (staged === null) return;
    reverted = { ...found, staged };
    paintUndo();
    root.focus();
  };

  const undoRevert = async () => {
    if (!reverted || (await apply(reverted.patch, true, reverted.staged)) === null) return;
    reverted = null;
    paintUndo();
    root.focus();
  };

  const splitCell = (index: number | null, side: "old" | "new", selected: [number, number] | null): HTMLElement => {
    const cell = el("div", "hx-split-cell");
    if (index === null) {
      cell.classList.add("hx-split-empty");
      return cell;
    }
    const line = lines[index]!;
    cell.dataset.index = String(index);
    place(index, cell);
    cell.classList.add(`hx-diff-${line.kind}`);
    if (selected && index >= selected[0] && index <= selected[1]) cell.classList.add("hx-range");
    if (index === cursor) cell.classList.add("hx-cursor");
    const sign = el("span", "hx-sign", line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ");
    cell.append(lineNo(side === "old" ? line.oldLine : line.newLine), sign, cellText(line));
    return cell;
  };

  const inlineNotesAfter = (index: number, container: HTMLElement) => {
    const line = lines[index]!;
    if (!isContent(line)) return;
    const next = lines[index + 1];
    const value = line.newLine ?? line.oldLine;
    for (const note of notes()) {
      if (note.scope !== "lines" || note.file !== line.file || note.end === null) continue;
      const end = note.old ? line.oldLine : line.newLine;
      if (end !== note.end && !(value === note.end && !next)) continue;
      if (settings.notes === "panel") continue;
      const box = el("div", "hx-inline-note");
      box.appendChild(noteSection(note));
      container.appendChild(box);
    }
  };

  const renderDiff = () => {
    content.className = `hx-code-view hx-diff${settings.layout === "split" ? " hx-split" : ""}`;
    content.replaceChildren();
    placed.clear();
    const selected = range();
    const shown = new Set(visibleFiles().map((file) => file.path));
    const notedFiles = new Set(notes().map((note) => note.file));
    const composerAt = composing && composing.note.scope === "lines" && selected ? selected[1] : null;
    const starts = new Map<string, number>();
    const sizes = new Map<string, number>();
    lines.forEach((line, index) => {
      if (!line.file) return;
      if (!starts.has(line.file)) starts.set(line.file, index);
      sizes.set(line.file, (sizes.get(line.file) ?? 0) + 1);
    });
    const limitOf = (file: string) => limits.get(file) ?? FILE_ROWS;
    for (const index of selected ? [...selected, cursor] : [cursor]) {
      const file = lines[index]?.file;
      if (file && index - starts.get(file)! >= limitOf(file)) limits.set(file, index - starts.get(file)! + FILE_ROWS);
    }
    for (const file of notedFiles) if (file && (sizes.get(file) ?? 0) > FILE_ROWS) limits.set(file, sizes.get(file)!);
    let pendingDel: number[] = [];
    let pendingAdd: number[] = [];
    const flushSplit = () => {
      const count = Math.max(pendingDel.length, pendingAdd.length);
      for (let i = 0; i < count; i += 1) {
        const row = el("div", "hx-split-row");
        row.append(splitCell(pendingDel[i] ?? null, "old", selected), splitCell(pendingAdd[i] ?? null, "new", selected));
        content.appendChild(row);
        const last = Math.max(pendingDel[i] ?? -1, pendingAdd[i] ?? -1);
        if (composerAt !== null && (pendingDel.includes(composerAt) || pendingAdd.includes(composerAt)) && i === count - 1) appendComposer();
        if (last >= 0) inlineNotesAfter(last, content);
      }
      pendingDel = [];
      pendingAdd = [];
    };
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!;
      if (line.file && !shown.has(line.file) && !notedFiles.has(line.file) && files.length > 0) continue;
      if (line.file && index - starts.get(line.file)! >= limitOf(line.file)) {
        flushSplit();
        const file = line.file;
        const end = starts.get(file)! + sizes.get(file)!;
        const rest = end - index;
        const more = el("button", "hx-button hx-more", rest > MORE_ROWS ? tr("review.show_more_line_left", { count: MORE_ROWS, rest }) : tr("review.show_the_remaining_line", { rest }));
        more.addEventListener("click", () => {
          limits.set(file, limitOf(file) + MORE_ROWS);
          const at = content.scrollTop;
          rerender();
          content.scrollTop = at;
        });
        content.appendChild(more);
        index = end - 1;
        continue;
      }
      if (settings.layout === "split" && isContent(line)) {
        if (line.kind === "del") {
          if (pendingAdd.length > 0) flushSplit();
          pendingDel.push(index);
          continue;
        }
        if (line.kind === "add") {
          pendingAdd.push(index);
          continue;
        }
        flushSplit();
        const row = el("div", "hx-split-row");
        row.append(splitCell(index, "old", selected), splitCell(index, "new", selected));
        content.appendChild(row);
        if (composerAt === index) appendComposer();
        inlineNotesAfter(index, content);
        continue;
      }
      flushSplit();
      content.appendChild(rowFor(index, !!selected && index >= selected[0] && index <= selected[1] && isContent(line)));
      if (composerAt === index) appendComposer();
      if (settings.layout === "unified") inlineNotesAfter(index, content);
    }
    flushSplit();
    if (composing && composing.note.scope !== "lines" && settings.notes !== "panel") appendComposer();
    if (lines.length === 0) content.appendChild(el("div", "hx-empty", tr("review.no_changes_2")));
    showToolbar();
  };

  const appendComposer = () => {
    if (!composing || settings.notes === "panel") return;
    const box = el("div", "hx-inline-note");
    box.appendChild(composerSection());
    content.appendChild(box);
  };

  const toolbar = el("div", "hx-toolbar");
  const toolComment = el("button", "hx-button", tr("review.comment_c"));
  const toolSuggest = el("button", "hx-button", tr("review.suggest_a_code_change_s"));
  toolbar.append(toolComment, toolSuggest);
  toolComment.addEventListener("mousedown", (event) => {
    event.preventDefault();
    startNote("lines", false);
  });
  toolSuggest.addEventListener("mousedown", (event) => {
    event.preventDefault();
    startNote("lines", true);
  });

  const showToolbar = () => {
    toolbar.remove();
    if (view !== "diff" || composing || anchor === null || cursor < 0) return;
    const rows = content.querySelectorAll<HTMLElement>(".hx-range");
    const last = rows[rows.length - 1];
    if (!last) return;
    last.appendChild(toolbar);
  };

  const rerender = () => {
    drawn = null;
    applySettings();
    updateHint();
    if (view === "picker") renderPicker();
    else if (view === "file") renderFileView();
    else {
      renderFiles();
      renderDiff();
      if (!composing) drawn = lines;
    }
    renderNotes();
    kept.hold();
  };

  const markCursor = () => {
    if (view !== "diff" || composing || drawn !== lines || !placed.has(cursor)) {
      rerender();
      return;
    }
    for (const node of content.querySelectorAll(".hx-range, .hx-cursor")) node.classList.remove("hx-range", "hx-cursor");
    const [from, to] = range()!;
    for (let index = from; index <= to; index += 1) {
      if (isContent(lines[index])) for (const node of placed.get(index) ?? []) node.classList.add("hx-range");
    }
    for (const node of placed.get(cursor)!) node.classList.add("hx-cursor");
    const row = fileRows.get(fileOfIndex(cursor) ?? "");
    if (!row?.classList.contains("hx-selected")) {
      for (const node of fileRows.values()) node.classList.remove("hx-selected");
      row?.classList.add("hx-selected");
      row?.scrollIntoView({ block: "nearest" });
    }
    showToolbar();
  };

  const scrollToCursor = () => {
    const node = content.querySelector<HTMLElement>(view === "file" ? ".hx-code-line.hx-cursor" : ".hx-cursor");
    node?.scrollIntoView({ block: "nearest" });
  };

  const moveCursor = (index: number, extend: boolean) => {
    if (index < 0 || index >= lines.length) return;
    if (extend) {
      if (anchor === null) anchor = cursor >= 0 ? cursor : index;
      if (hunkOf(anchor) !== hunkOf(index)) return;
    } else if (!dragging) {
      anchor = null;
      picking = false;
    }
    cursor = index;
    markCursor();
    scrollToCursor();
  };

  const stepContent = (from: number, delta: number): number => {
    for (let i = from + delta; i >= 0 && i < lines.length; i += delta) if (isContent(lines[i])) return i;
    return from;
  };

  const jumpToFile = (path: string) => {
    const index = lines.findIndex((line) => line.kind === "file" && line.text === path);
    if (index < 0) return;
    const first = stepContent(index, 1);
    view = "diff";
    moveCursor(first, false);
    content.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: "start" });
  };

  const fileStep = (delta: number, unviewedOnly = false) => {
    const list = visibleFiles();
    const current = fileOfIndex(cursor);
    let position = list.findIndex((file) => file.path === current);
    for (let i = 0; i < list.length; i += 1) {
      position = (position + delta + list.length) % list.length;
      if (!unviewedOnly || !viewed.has(list[position]!.path)) {
        jumpToFile(list[position]!.path);
        return;
      }
    }
    setStatus(tr("review.youve_viewed_every_file"));
  };

  const hunkStep = (delta: number) => {
    for (let i = cursor + delta; i >= 0 && i < lines.length; i += delta) {
      if (lines[i]!.kind === "hunk") {
        moveCursor(stepContent(i, 1), false);
        return;
      }
    }
  };

  const selectedText = (from: number, to: number): string =>
    lines
      .slice(from, to + 1)
      .filter(isContent)
      .map((line) => line.text)
      .join("\n");

  const startNote = (scope: Note["scope"], suggest: boolean, take = true) => {
    if (composing) return;
    if (!drafts.words && !drafts.code) drafts = kept.takeDraft() ?? drafts;
    const id = crypto.randomUUID();
    let note: Note;
    if (scope === "global") note = { id, file: null, start: null, end: null, old: false, selection: "", comment: "", suggestion: null, scope, outside: false, outdated: false };
    else if (view === "file" && fileView) {
      if (fileView.readOnly) {
        setStatus(tr("review.you_cant_comment_on_the_old"));
        return;
      }
      const from = Math.min(fileView.anchor ?? fileView.cursor, fileView.cursor);
      const to = Math.max(fileView.anchor ?? fileView.cursor, fileView.cursor);
      const text = fileView.text.split("\n").slice(from, to + 1).join("\n");
      const outside = [...Array(to - from + 1).keys()].every((offset) => !fileView!.changed.has(from + offset + 1));
      note = { id, file: fileView.path, start: from + 1, end: to + 1, old: false, selection: text, comment: "", suggestion: suggest ? text : null, scope: "lines", outside, outdated: false };
    } else {
      const file = fileOfIndex(cursor);
      if (scope === "file") {
        if (!file) {
          setStatus(tr("review.move_to_a_file_and_try"));
          return;
        }
        note = { id, file, start: null, end: null, old: false, selection: "", comment: "", suggestion: null, scope, outside: false, outdated: false };
      } else {
        const span = range();
        if (!span || !isContent(lines[span[0]]) && !isContent(lines[span[1]])) {
          setStatus(tr("review.select_lines_first_drag_or_press"));
          return;
        }
        const chosen = lines.slice(span[0], span[1] + 1).filter(isContent);
        const newSide = chosen.filter((line) => line.newLine !== null);
        const old = newSide.length === 0;
        const numbers = chosen.map((line) => (old ? line.oldLine : line.newLine)).filter((value): value is number => value !== null);
        const text = selectedText(span[0], span[1]);
        const suggestion = suggest ? newSide.map((line) => line.text).join("\n") : null;
        note = { id, file, start: numbers[0] ?? null, end: numbers[numbers.length - 1] ?? null, old, selection: text, comment: "", suggestion, scope, outside: false, outdated: false };
      }
    }
    const textarea = el("textarea", "hx-textarea");
    textarea.dataset.carried = "";
    textarea.rows = Math.min(8, Math.max(3, (note.suggestion ?? "").split("\n").length + 1));
    if (note.suggestion !== null) textarea.value = note.suggestion;
    const before = drafts[slotOf(note)];
    if (before && (note.suggestion === null || (before.note.file === note.file && before.note.start === note.start && before.note.end === note.end))) textarea.value = before.text;
    textarea.addEventListener("input", kept.hold);
    textarea.addEventListener("keydown", (event) => {
      const name = keyName(event);
      event.stopPropagation();
      if (name === "ctrl+s" || name === "cmd+s" || name === "cmd+enter") {
        event.preventDefault();
        saveNote();
      } else if (name === "esc") {
        event.preventDefault();
        drafts = written();
        composing = null;
        rerender();
        root.focus();
        if (drafts[slotOf(note)]) setStatus(tr(note.suggestion === null ? "review.draft_kept_press_c" : "review.draft_kept_press_s"));
      }
    });
    composing = { note, textarea };
    if (settings.notes === "panel") showNotes = true;
    rerender();
    if (take) textarea.focus();
  };

  function saveNote() {
    if (!composing) return;
    const value = composing.textarea.value;
    const note = composing.note;
    const slot = slotOf(note);
    if (note.suggestion !== null) {
      note.suggestion = value.replace(/\s+$/, "");
      note.comment = tr("review.suggest_a_code_change");
    } else {
      if (!value.trim()) {
        setStatus(tr("review.enter_some_text_then_save"));
        return;
      }
      note.comment = value.trim();
    }
    notes().push(note);
    composing = null;
    drafts = { ...drafts, [slot]: null };
    anchor = null;
    picking = false;
    if (fileView) fileView.anchor = null;
    rerender();
    root.focus();
  }

  const reviewText = (approve: boolean): string | null => {
    const list = notes();
    const global = list.filter((note) => note.scope === "global");
    const others = list.filter((note) => note.scope !== "global");
    const heading = target?.title ?? "changes";
    const comments = others.map((note) => ({
      source: note.file ?? "",
      location: locationOf(note) ?? (note.scope === "file" ? "whole file" : null),
      selection: note.suggestion !== null ? note.selection : note.selection,
      comment: note.suggestion !== null ? `${note.comment}:\n\n\`\`\`suggestion\n${note.suggestion}\n\`\`\`` : note.comment,
    }));
    let text = comments.length > 0 ? formatReview(heading, comments) : `# Annotations on ${heading}\n`;
    if (global.length > 0) {
      const block = `## Global comments\n${global.map((note) => `> ${note.comment.replaceAll("\n", "\n> ")}`).join("\n\n")}\n`;
      const [first, ...rest] = text.split("\n\n");
      text = `${first}\n\n${block}${rest.length > 0 ? `\n${rest.join("\n\n")}` : ""}`;
    }
    if (approve) return list.length > 0 ? `The user approved.\n\nNon-blocking notes:\n\n${text}` : "The user approved.";
    return list.length > 0 ? text : null;
  };

  const send = async (approve: boolean, closeAfter: boolean) => {
    const text = reviewText(approve);
    if (text === null) {
      setStatus(tr("review.add_at_least_one_comment_then"));
      return;
    }
    const list = notes();
    const sent = new Set(list.map((note) => note.id));
    const key = target && targetKey(target);
    const failed = await deliverToAgent(host, params.target_pane, text, "send");
    if (failed) {
      setStatus(failed);
      return;
    }
    if (key) notesByTarget.set(key, (notesByTarget.get(key) ?? []).filter((note) => !sent.has(note.id)));
    rerender();
    kept.flush();
    setStatus(approve ? tr("review.approval_sent") : tr("review.comments_sent"));
    if (closeAfter) ctx.close();
  };

  const buildFiles = () => {
    files = [];
    let current: FileEntry | null = null;
    lines.forEach((line, index) => {
      if (line.kind === "file") {
        current = { path: line.text, kind: kindOf(line.text), added: 0, removed: 0, first: index, text: "" };
        files.push(current);
      } else if (current) {
        if (line.kind === "add") current.added += 1;
        if (line.kind === "del") current.removed += 1;
        current.text += `${line.kind}${line.text}\n`;
      }
    });
  };

  const markOutdated = (previous: FileEntry[]) => {
    const before = new Map(previous.map((file) => [file.path, file.text]));
    for (const file of files) if (before.has(file.path) && before.get(file.path) !== file.text) viewed.delete(file.path);
    for (const note of notes()) {
      if (note.scope !== "lines" || note.start === null || note.outside) continue;
      const span = lines.filter((line) => line.file === note.file && isContent(line) && (note.old ? line.oldLine : line.newLine) !== null && (note.old ? line.oldLine! : line.newLine!) >= note.start! && (note.old ? line.oldLine! : line.newLine!) <= (note.end ?? note.start!));
      const now = span.map((line) => line.text).join("\n");
      if (now !== note.selection) note.outdated = true;
    }
  };

  const openTarget = async (next: Target, quiet = false): Promise<boolean> => {
    if (!quiet) setStatus(tr("review.loading"));
    try {
      const result = await ext<Changeset & { repo_root: string }>(host, "ext.git.changeset", { root: params.root, kind: next.kind, from: next.from, to: next.to, pr: next.pr, title: next.title, ignore_whitespace: !settings.whitespace });
      const sameTarget = target && targetKey(target) === targetKey(next);
      if (quiet && sameTarget && view === "diff" && result.diff === changeset?.diff) return true;
      const previous = files;
      repoRoot = result.repo_root;
      target = next;
      changeset = result;
      lines = parseDiff(result.diff);
      buildFiles();
      if (sameTarget) markOutdated(previous);
      else {
        markOutdated([]);
        viewed.clear();
        limits.clear();
        anchor = null;
        picking = false;
        cursor = stepContent(-1, 1);
      }
      if (cursor >= lines.length) cursor = stepContent(-1, 1);
      view = "diff";
      fileView = null;
      title.textContent = tr("review.changes");
      subtitle.textContent = next.title;
      setStatus("");
      rerender();
      scrollToCursor();
      return true;
    } catch (error) {
      setStatus(errorText(error));
      if (view === "file" || (view === "picker" && picker.items.length > 0)) rerender();
      return false;
    }
  };

  const loadPicker = async (more = false) => {
    try {
      const result = await ext<{ items: ChangeRow[]; commits: CommitRow[]; more: boolean }>(host, "ext.git.changes", { root: params.root, skip: more ? picker.commits.length : 0 });
      if (more) picker = { ...picker, commits: [...picker.commits, ...result.commits], more: result.more };
      else {
        picker = { items: result.items, commits: result.commits, more: result.more, index: 0, marks: [] };
        const firstWithChanges = [...picker.items.map((item) => item.files), ...picker.commits.map((commit) => commit.files)].findIndex((count) => count > 0);
        picker.index = Math.max(0, firstWithChanges);
      }
      view = "picker";
      title.textContent = tr("review.choose_changes");
      subtitle.textContent = params.root;
      rerender();
    } catch (error) {
      view = "picker";
      rerender();
      content.replaceChildren(el("div", "hx-empty", errorText(error)));
    }
  };

  type PickerEntry = { kind: "item"; row: ChangeRow } | { kind: "commit"; row: CommitRow; position: number } | { kind: "more" } | { kind: "pr" };

  const pickerEntries = (): PickerEntry[] => [
    ...picker.items.map((row) => ({ kind: "item" as const, row })),
    ...picker.commits.map((row, position) => ({ kind: "commit" as const, row, position })),
    ...(picker.more ? [{ kind: "more" as const }] : []),
    { kind: "pr" as const },
  ];

  const unsentFor = (next: Target) => (notesByTarget.get(targetKey(next)) ?? []).length;

  const targetForItem = (row: ChangeRow): Target => ({ kind: row.id, from: row.from ?? undefined, to: row.to ?? undefined, title: row.label });
  const targetForCommit = (row: CommitRow): Target => ({ kind: "commit", to: row.sha, title: `${row.short} ${row.subject}` });

  const renderPicker = () => {
    content.className = "hx-list hx-picker";
    content.replaceChildren();
    pickerEntries().forEach((entry, index) => {
      const row = el("div", `hx-row${index === picker.index ? " hx-selected" : ""}`);
      if (entry.kind === "item") {
        const unsent = unsentFor(targetForItem(entry.row));
        row.append(el("span", "hx-main", entry.row.label), el("span", "hx-meta", `${statText(entry.row.added, entry.row.removed, entry.row.files)}${entry.row.time ? `   ${ago(entry.row.time)}` : ""}${unsent ? `   ${tr("review.unsent_comments", { count: unsent })}` : ""}`));
        if (entry.row.files === 0) row.classList.add("hx-dimmed");
      } else if (entry.kind === "commit") {
        const marked = picker.marks.includes(entry.position);
        const unsent = unsentFor(targetForCommit(entry.row));
        row.append(el("span", "hx-tick", marked ? "●" : ""), el("span", "hx-main", `${entry.row.short} ${entry.row.subject}`), el("span", "hx-meta", `${statText(entry.row.added, entry.row.removed, entry.row.files)}   ${ago(entry.row.time)}  ${entry.row.author}${unsent ? `   ${tr("review.unsent_comments", { count: unsent })}` : ""}`));
      } else if (entry.kind === "more") row.append(el("span", "hx-main hx-muted", tr("review.show_more")));
      else row.append(el("span", "hx-main hx-muted", "Pull request…"), el("span", "hx-meta", tr("review.number_or_url_requires_gh")));
      row.addEventListener("mousedown", () => {
        picker.index = index;
        renderPicker();
      });
      row.addEventListener("dblclick", () => void choosePicker());
      content.appendChild(row);
    });
    (content.children[picker.index] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
  };

  const choosePicker = async () => {
    const entries = pickerEntries();
    if (picker.marks.length === 2) {
      const [a, b] = [...picker.marks].sort((x, y) => x - y);
      const newest = picker.commits[a!]!;
      const oldest = picker.commits[b!]!;
      await openTarget({ kind: "range", from: oldest.sha, to: newest.sha, title: `${oldest.short}..${newest.short}` });
      return;
    }
    const entry = entries[picker.index];
    if (!entry) return;
    if (entry.kind === "item") await openTarget(targetForItem(entry.row));
    else if (entry.kind === "commit") await openTarget(targetForCommit(entry.row));
    else if (entry.kind === "more") await loadPicker(true);
    else askPullRequest();
  };

  const askPullRequest = () => {
    const box = el("div", "hx-section");
    const input = el("input", "hx-input");
    input.placeholder = "123, #123, https://github.com/owner/repo/pull/123";
    box.append(el("div", "hx-muted", tr("review.pull_request_to_view")), input);
    content.appendChild(box);
    input.focus();
    input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter") {
        const value = input.value.trim().replace(/^#/, "");
        if (value) void openTarget({ kind: "pr", pr: value, title: `pull request ${value}` });
      } else if (event.key === "Escape") {
        box.remove();
        root.focus();
      }
    });
  };

  const ago = (epoch: number) => agoText(Date.now() / 1000 - epoch);

  const changedLines = (file: string, before: boolean) => new Set(lines.filter((line) => line.file === file && line.kind === (before ? "del" : "add")).map((line) => (before ? line.oldLine : line.newLine)!));

  const openFileView = async (before: boolean) => {
    const file = fileOfIndex(cursor);
    if (!file || !changeset) {
      setStatus(tr("review.move_to_a_file_and_try"));
      return;
    }
    if (target?.kind === "pr") {
      setStatus(tr("review.whole_files_cant_be_shown_for"));
      return;
    }
    const rev = before ? changeset.base_rev : changeset.head_rev;
    if (before && rev === null) {
      setStatus(tr("review.this_file_has_no_earlier_version"));
      return;
    }
    const result = await ext<{ missing: boolean; binary: boolean; too_large: boolean; text: string }>(host, "ext.git.file", { root: params.root, path: file, rev });
    if (result.missing) return setStatus(before ? tr("review.this_is_a_new_file_so") : tr("review.this_file_was_deleted_so_it"));
    if (result.binary) return setStatus(tr("review.files_that_arent_text_cant_be"));
    if (result.too_large) return setStatus(tr("review.files_larger_than_5_mb_cant"));
    const changed = changedLines(file, before);
    const at = lines[cursor];
    const line = (before ? at?.oldLine : at?.newLine) ?? 1;
    back.push({ cursor, file: fileView });
    forward.length = 0;
    fileView = { path: file, rev, text: result.text, cursor: line - 1, anchor: null, changed, readOnly: before };
    view = "file";
    rerender();
    scrollToCursor();
  };

  const renderFileView = () => {
    if (!fileView) return;
    title.textContent = fileView.readOnly ? tr("review.before") : tr("review.now");
    subtitle.textContent = fileView.path;
    content.className = "hx-code-view";
    content.replaceChildren();
    const highlighted = highlightLines(fileView.text, fileView.path);
    const from = Math.min(fileView.anchor ?? fileView.cursor, fileView.cursor);
    const to = Math.max(fileView.anchor ?? fileView.cursor, fileView.cursor);
    highlighted.forEach((html, index) => {
      const row = el("div", "hx-code-line");
      row.dataset.line = String(index);
      if (fileView!.changed.has(index + 1)) row.classList.add(fileView!.readOnly ? "hx-diff-del" : "hx-diff-add");
      if (index === fileView!.cursor) row.classList.add("hx-cursor");
      if (fileView!.anchor !== null && index >= from && index <= to) row.classList.add("hx-range");
      const text = el("span", "hx-text");
      text.innerHTML = html;
      row.append(lineNo(index + 1), text);
      content.appendChild(row);
      if (composing && composing.note.file === fileView!.path && index === to && settings.notes !== "panel") appendComposer();
    });
  };

  const navigate = (from: typeof back, to: typeof forward) => {
    const step = from.pop();
    if (!step) return;
    to.push({ cursor, file: fileView });
    cursor = step.cursor;
    fileView = step.file;
    view = fileView ? "file" : "diff";
    rerender();
    scrollToCursor();
  };

  const choose = (heading: string, items: string[]): Promise<number | null> =>
    new Promise((done) => {
      const box = el("div", "hx-overlay-box hx-chooser");
      box.appendChild(el("div", "hx-header hx-muted", heading));
      const list = el("div", "hx-list");
      box.appendChild(list);
      chooser = { box, items, index: 0, done };
      const draw = () => {
        list.replaceChildren();
        items.forEach((item, index) => {
          const row = el("div", `hx-row${index === chooser?.index ? " hx-selected" : ""}`, item);
          row.addEventListener("mousedown", () => finish(index));
          list.appendChild(row);
        });
      };
      const finish = (index: number | null) => {
        box.remove();
        chooser = null;
        done(index);
        root.focus();
      };
      (chooser as { draw?: () => void; finish?: (index: number | null) => void }).draw = draw;
      (chooser as { draw?: () => void; finish?: (index: number | null) => void }).finish = finish;
      draw();
      root.appendChild(box);
    });

  const goToDefinition = async () => {
    const text = view === "file" && fileView ? (fileView.text.split("\n")[fileView.cursor] ?? "") : (lines[cursor]?.text ?? "");
    const picked = window.getSelection()?.toString().trim() ?? "";
    let words = /^[A-Za-z_$][\w$]*$/.test(picked) ? [picked] : [...new Set(text.match(/[A-Za-z_$][\w$]*/g) ?? [])].filter((word) => word.length > 1 && !KEYWORDS.has(word));
    if (words.length === 0) {
      setStatus(tr("review.theres_no_name_on_this_line"));
      return;
    }
    if (words.length > 1) {
      const index = await choose(tr("review.name_to_look_up"), words);
      if (index === null) return;
      words = [words[index]!];
    }
    const word = words[0]!;
    const result = await ext<{ matches: { path: string; line: number; text: string }[] }>(host, "ext.git.definition", { root: params.root, word });
    if (result.matches.length === 0) {
      setStatus(tr("review.no_definition_found_for", { word }));
      return;
    }
    let match = result.matches[0]!;
    if (result.matches.length > 1) {
      const index = await choose(tr("review.definition", { word, count: result.matches.length }), result.matches.map((item) => `${item.path}:${item.line}  ${item.text}`));
      if (index === null) return;
      match = result.matches[index]!;
    }
    const file = await ext<{ missing: boolean; binary: boolean; too_large: boolean; text: string }>(host, "ext.git.file", { root: params.root, path: match.path, rev: null });
    if (file.missing || file.binary || file.too_large) {
      setStatus(`${match.path}:${match.line}`);
      return;
    }
    back.push({ cursor, file: fileView });
    forward.length = 0;
    const changed = changedLines(match.path, false);
    fileView = { path: match.path, rev: null, text: file.text, cursor: match.line - 1, anchor: null, changed, readOnly: false };
    view = "file";
    rerender();
    scrollToCursor();
  };

  const MENU_ROWS = [tr("review.layout"), tr("review.wrap_lines"), tr("review.line_numbers"), tr("review.whitespace_changes"), tr("review.tab_width"), tr("review.comments"), tr("review.use_defaults")];

  const menuValue = (index: number): string => {
    switch (index) {
      case 0:
        return settings.layout;
      case 1:
        return settings.wrap ? "on" : "off";
      case 2:
        return settings.lineNumbers ? "on" : "off";
      case 3:
        return settings.whitespace ? "shown" : "hidden";
      case 4:
        return String(settings.tabWidth);
      case 5:
        return settings.notes;
      default:
        return "";
    }
  };

  const changeMenu = (index: number, delta: number) => {
    const cycle = <T,>(values: T[], value: T) => values[(values.indexOf(value) + delta + values.length) % values.length]!;
    let reload = false;
    if (index === 0) settings.layout = cycle(["unified", "split"] as const, settings.layout) as Settings["layout"];
    if (index === 1) settings.wrap = !settings.wrap;
    if (index === 2) settings.lineNumbers = !settings.lineNumbers;
    if (index === 3) {
      settings.whitespace = !settings.whitespace;
      reload = true;
    }
    if (index === 4) settings.tabWidth = cycle([2, 4, 8], settings.tabWidth);
    if (index === 5) settings.notes = cycle(["panel", "inline", "both"] as const, settings.notes) as Settings["notes"];
    if (index === 6) {
      reload = settings.whitespace !== DEFAULTS.whitespace;
      Object.assign(settings, DEFAULTS);
    }
    saveSettings();
    if (reload && target) void openTarget(target);
    else rerender();
    drawMenu();
  };

  const drawMenu = () => {
    if (!menu) return;
    const list = menu.box.querySelector(".hx-list")!;
    list.replaceChildren();
    MENU_ROWS.forEach((label, index) => {
      const row = el("div", `hx-row${index === menu!.index ? " hx-selected" : ""}`);
      row.append(el("span", "hx-main", label), el("span", "hx-meta", menuValue(index) ? `‹ ${menuValue(index)} ›` : ""));
      row.addEventListener("mousedown", () => {
        menu!.index = index;
        changeMenu(index, 1);
      });
      list.appendChild(row);
    });
  };

  const openMenu = () => {
    const box = el("div", "hx-overlay-box hx-chooser");
    box.append(el("div", "hx-header hx-muted", tr("review.view_options_to_move_to_change")), el("div", "hx-list"));
    menu = { box, index: 0 };
    drawMenu();
    root.appendChild(box);
  };

  const toggleViewed = () => {
    const file = view === "file" ? fileView?.path : fileOfIndex(cursor);
    if (!file) return;
    if (viewed.has(file)) viewed.delete(file);
    else viewed.add(file);
    rerender();
  };

  const close = () => {
    const count = [...notesByTarget.values()].flat().length;
    if (count > 0) host.notify(tr("review.your_unsent_comments_were_kept"), tr("review.comment_is_still_here_when_you", { count }));
    ctx.close();
  };

  const handleKey = (event: KeyboardEvent): boolean => {
    if (composing) return false;
    const name = keyName(event);
    if (chooser) {
      const state = chooser as typeof chooser & { draw: () => void; finish: (index: number | null) => void };
      if (name === "j" || name === "down") state.index = Math.min(state.items.length - 1, state.index + 1);
      else if (name === "k" || name === "up") state.index = Math.max(0, state.index - 1);
      else if (name === "enter") state.finish(state.index);
      else if (name === "esc" || name === "q") state.finish(null);
      state.draw();
      return true;
    }
    if (menu) {
      if (name === "down" || name === "j") menu.index = Math.min(MENU_ROWS.length - 1, menu.index + 1);
      else if (name === "up" || name === "k") menu.index = Math.max(0, menu.index - 1);
      else if (name === "right" || name === "l" || name === "enter") changeMenu(menu.index, 1);
      else if (name === "left" || name === "h") changeMenu(menu.index, -1);
      else if (name === "esc" || name === ",") {
        menu.box.remove();
        menu = null;
        return true;
      }
      drawMenu();
      return true;
    }
    if (name === "q") {
      close();
      return true;
    }
    if (view === "picker") {
      const entries = pickerEntries();
      if (name === "j" || name === "down") picker.index = Math.min(entries.length - 1, picker.index + 1);
      else if (name === "k" || name === "up") picker.index = Math.max(0, picker.index - 1);
      else if (name === "enter") void choosePicker();
      else if (name === "space") {
        const entry = entries[picker.index];
        if (entry?.kind === "commit") {
          const at = picker.marks.indexOf(entry.position);
          if (at >= 0) picker.marks.splice(at, 1);
          else picker.marks = [...picker.marks.slice(-1), entry.position];
          setStatus(picker.marks.length === 2 ? tr("review.press_enter_to_view_the_range") : tr("review.press_space_to_mark_the_other"));
        }
      } else if (name === "r") {
        void loadPicker();
        return true;
      } else if (name === "p" || name === "esc") {
        if (target) {
          view = "diff";
          rerender();
        } else close();
        return true;
      } else return false;
      renderPicker();
      return true;
    }
    if (name === "ctrl+o") {
      navigate(back, forward);
      return true;
    }
    if (name === "ctrl+i" || name === "tab" && event.ctrlKey) {
      navigate(forward, back);
      return true;
    }
    if (view === "file" && fileView) {
      const count = fileView.text.split("\n").length;
      if (name === "esc") {
        back.push({ cursor, file: fileView });
        fileView = null;
        view = "diff";
        rerender();
        scrollToCursor();
      } else if (name === "j" || name === "down") fileView.cursor = Math.min(count - 1, fileView.cursor + 1);
      else if (name === "k" || name === "up") fileView.cursor = Math.max(0, fileView.cursor - 1);
      else if (name === "v") fileView.anchor = fileView.anchor === null ? fileView.cursor : null;
      else if (name === "c") startNote("lines", false);
      else if (name === "s") startNote("lines", true);
      else if (name === "d") void goToDefinition();
      else if (name === "x") toggleViewed();
      else return false;
      if (view === "file") {
        renderFileView();
        scrollToCursor();
      }
      return true;
    }
    switch (name) {
      case "j":
      case "down":
        moveCursor(stepContent(cursor, 1), event.shiftKey || (picking && anchor !== null));
        return true;
      case "k":
      case "up":
        moveCursor(stepContent(cursor, -1), event.shiftKey || (picking && anchor !== null));
        return true;
      case "J":
      case "K":
        moveCursor(stepContent(cursor, name === "J" ? 1 : -1), true);
        return true;
      case "]":
        hunkStep(1);
        return true;
      case "[":
        hunkStep(-1);
        return true;
      case "n":
        fileStep(1);
        return true;
      case "N":
        fileStep(-1);
        return true;
      case "ctrl+n":
        fileStep(1, true);
        return true;
      case "v":
        if (anchor === null) {
          anchor = cursor;
          picking = true;
          setStatus(tr("review.j_k_to_extend_c_to"));
        } else {
          setStatus(tr("review.c_to_comment_s_to_suggest"));
        }
        markCursor();
        return true;
      case "esc":
        if (anchor !== null) {
          anchor = null;
          picking = false;
          markCursor();
          return true;
        }
        return false;
      case "c":
        startNote("lines", false);
        return true;
      case "s":
        startNote("lines", true);
        return true;
      case "C":
        startNote("file", false);
        return true;
      case "M":
        startNote("global", false);
        return true;
      case "x":
        toggleViewed();
        return true;
      case "U":
        if (lastRemoved) {
          notes().splice(lastRemoved.index, 0, lastRemoved.note);
          lastRemoved = null;
          rerender();
        }
        return true;
      case "enter":
        if (!canOpen()) return false;
        openForEdit(cursor);
        return true;
      case "R":
        if (cursor >= 0) void revert(cursor);
        return true;
      case "Z":
        void undoRevert();
        return true;
      case "o":
        void openFileView(false);
        return true;
      case "O":
        void openFileView(true);
        return true;
      case "d":
        void goToDefinition();
        return true;
      case "/":
        if (!settings.fileList) {
          settings.fileList = true;
          applySettings();
        }
        filter.focus();
        return true;
      case "t":
        kindFilter = KIND_CYCLE[(KIND_CYCLE.indexOf(kindFilter) + 1) % KIND_CYCLE.length]!;
        rerender();
        return true;
      case "H":
        hideViewed = !hideViewed;
        rerender();
        return true;
      case "f":
        settings.fileList = !settings.fileList;
        saveSettings();
        rerender();
        return true;
      case "z":
        showNotes = !showNotes;
        rerender();
        return true;
      case "u":
        settings.layout = settings.layout === "split" ? "unified" : "split";
        saveSettings();
        rerender();
        scrollToCursor();
        return true;
      case "w":
        settings.wrap = !settings.wrap;
        saveSettings();
        rerender();
        return true;
      case "W":
        settings.whitespace = !settings.whitespace;
        saveSettings();
        if (target) void openTarget(target);
        return true;
      case ",":
        openMenu();
        return true;
      case "p":
        void loadPicker();
        return true;
      case "r":
        if (target) void openTarget(target);
        return true;
      case "E":
        void send(false, false);
        return true;
      case "S":
        void send(false, true);
        return true;
      case "A":
        if (params.gate) void send(true, true);
        return params.gate === true;
    }
    return false;
  };

  const indexAt = (node: EventTarget | null): number | null => {
    const holder = (node as HTMLElement | null)?.closest?.<HTMLElement>("[data-index]");
    return holder ? Number(holder.dataset.index) : null;
  };

  content.addEventListener("mousedown", (event) => {
    if (view === "file" && fileView) {
      const line = (event.target as HTMLElement).closest<HTMLElement>("[data-line]");
      if (!line) return;
      fileView.cursor = Number(line.dataset.line);
      fileView.anchor = fileView.cursor;
      dragging = true;
      window.addEventListener("mouseup", released, { once: true });
      renderFileView();
      return;
    }
    if (view !== "diff" || (event.target as HTMLElement).closest(".hx-toolbar, .hx-inline-note")) return;
    const index = indexAt(event.target);
    if (index === null || !isContent(lines[index])) return;
    dragging = true;
    window.addEventListener("mouseup", released, { once: true });
    anchor = null;
    picking = false;
    cursor = index;
    markCursor();
  });
  content.addEventListener("mousemove", (event) => {
    if (!dragging) return;
    if (view === "file" && fileView) {
      const line = (event.target as HTMLElement).closest<HTMLElement>("[data-line]");
      if (line && Number(line.dataset.line) !== fileView.cursor) {
        fileView.cursor = Number(line.dataset.line);
        renderFileView();
      }
      return;
    }
    const index = indexAt(event.target);
    if (index === null || index === cursor || !isContent(lines[index])) return;
    if (anchor === null) anchor = cursor;
    if (hunkOf(anchor) !== hunkOf(index)) return;
    cursor = index;
    markCursor();
  });
  const released = () => {
    if (!dragging) return;
    dragging = false;
    if (view === "file" && fileView && fileView.anchor === fileView.cursor) fileView.anchor = null;
    if (view === "diff" && anchor === cursor) anchor = null;
    if (view === "diff") showToolbar();
  };

  filter.addEventListener("input", () => rerender());
  filter.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Enter") {
      if (event.key === "Escape") filter.value = "";
      rerender();
      root.focus();
    }
  });
  root.addEventListener("keydown", (event) => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
    if (handleKey(event)) {
      event.preventDefault();
      event.stopPropagation();
    }
  });
  layoutButton.addEventListener("click", () => {
    settings.layout = settings.layout === "split" ? "unified" : "split";
    saveSettings();
    rerender();
  });
  pickButton.addEventListener("click", () => void loadPicker());
  sendButton.addEventListener("click", () => void send(false, false));
  approveButton.addEventListener("click", () => void send(true, true));
  closeButton.addEventListener("click", close);

  drafts = kept.takeDraft((ctx.saved as SavedChanges | null)?.drafts) ?? drafts;

  const placeTop = (top: number) => {
    seenTop = top;
    owedTop = root.offsetParent ? null : top;
    if (owedTop === null) content.scrollTop = top;
  };
  content.addEventListener("scroll", () => {
    if (root.offsetParent) seenTop = content.scrollTop;
  });

  const spotAt = (index: number | null): Spot | null => {
    const line = index === null ? undefined : lines[index];
    return line ? { file: line.file, kind: line.kind, old: line.oldLine, now: line.newLine } : null;
  };
  const indexOf = (spot: Spot | null): number | null => {
    if (!spot) return null;
    const index = lines.findIndex((line) => line.file === spot.file && line.kind === spot.kind && line.oldLine === spot.old && line.newLine === spot.now);
    return index < 0 ? null : index;
  };

  const pickAt = (index: number) => {
    picker.index = Math.min(index, pickerEntries().length - 1);
    renderPicker();
  };

  const goBack = async (from: SavedChanges): Promise<boolean> => {
    if (!from.target || !(await openTarget(from.target))) return false;
    for (const [path, mark] of from.viewed) if (files.some((file) => file.path === path && markOf(file.text) === mark)) viewed.add(path);
    for (const [path, limit] of from.limits) limits.set(path, limit);
    cursor = indexOf(from.cursor) ?? files.find((file) => file.path === from.cursor?.file)?.first ?? cursor;
    anchor = indexOf(from.anchor);
    picking = from.picking && anchor !== null;
    if (from.view === "picker") {
      await loadPicker();
      pickAt(from.picked);
    } else {
      if (from.file) {
        const { path, rev, readOnly } = from.file;
        const found = await ext<{ missing: boolean; binary: boolean; too_large: boolean; text: string }>(host, "ext.git.file", { root: params.root, path, rev }).catch(() => null);
        if (found && !found.missing && !found.binary && !found.too_large) {
          fileView = { ...from.file, text: found.text, changed: changedLines(path, readOnly) };
          view = "file";
        }
      }
      rerender();
      if (from.composing) {
        startNote(from.composing.scope, from.composing.suggest, root.contains(document.activeElement));
        if (from.composing.caret) composing?.textarea.setSelectionRange(...from.composing.caret);
      }
    }
    placeTop(from.top);
    if (from.find && view !== "picker") finder.restore(from.find);
    return true;
  };

  let returning = ctx.saved as SavedChanges | null;
  if (returning) {
    ({ kind: kindFilter, hideViewed, showNotes } = returning);
    filter.value = returning.filter;
  }

  let starting = false;
  const start = async () => {
    if (starting) return;
    starting = true;
    applySettings();
    if (!returning || !(await goBack(returning))) {
      if (params.pick || !(await openTarget(UNCOMMITTED))) await loadPicker();
      if (returning && !returning.target) pickAt(returning.picked);
    }
    returning = null;
    starting = false;
  };
  void start();

  let shownOnce = false;
  const refresh = async () => {
    if (composing || menu || chooser) return;
    if (!target) {
      if (!params.pick) await start();
      return;
    }
    if (view !== "diff") return;
    const at = content.scrollTop;
    await openTarget(target, true);
    if (content.scrollTop !== at) content.scrollTop = at;
  };

  return {
    element: root,
    shown(visible) {
      if (visible && shownOnce) void refresh();
      shownOnce = true;
    },
    focus() {
      if (composing) composing.textarea.focus();
      else root.focus();
    },
    handleKey(event) {
      if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) return false;
      return handleKey(event);
    },
    find() {
      if (view !== "picker") finder.open();
    },
    layout() {
      if (owedTop !== null) placeTop(owedTop);
      finder.settle();
    },
    save(): SavedChanges | null {
      if (returning) return returning;
      kept.flush();
      if (!target && picker.items.length === 0) return null;
      return {
        target,
        view,
        top: seenTop,
        cursor: spotAt(cursor),
        anchor: spotAt(anchor),
        picking,
        file: fileView && { path: fileView.path, rev: fileView.rev, cursor: fileView.cursor, anchor: fileView.anchor, readOnly: fileView.readOnly },
        viewed: files.filter((file) => viewed.has(file.path)).map((file) => [file.path, markOf(file.text)]),
        limits: [...limits],
        kind: kindFilter,
        hideViewed,
        showNotes,
        filter: filter.value,
        picked: picker.index,
        composing: composing && { scope: composing.note.scope, suggest: composing.note.suggestion !== null, caret: [composing.textarea.selectionStart, composing.textarea.selectionEnd] },
        find: finder.save(),
        drafts: written(),
      };
    },
    dispose() {
      kept.dispose();
      watcher.disconnect();
      finder.dispose();
      root.remove();
    },
  };
}
