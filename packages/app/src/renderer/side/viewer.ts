import { folderOf, isAbsolutePath, pathIn, withinFolder } from "@handler/shared/talk/home";
import { keySigns } from "@handler/shared/os-text";
import { tr } from "@handler/shared/i18n";
import { createLiveDocument, type Spot as DocSpot, type Writing } from "../live-document.js";
import { contextMenu, promptDialog, type MenuItem } from "../layers.js";
import { on, patch } from "../patch.js";
import type { PluginView, PluginViewContext } from "../plugin-host.js";
import { el, errorText, ext, keyName, shortenHome } from "../kit/call.js";
import { createFindBar, findInside, type FindBar, type SavedFindBar } from "../kit/find-bar.js";
import { isMarkdownPath, parseDiff, renderDiffInto } from "../kit/render.js";
import { Prepared, Term, matchPrepared, splitQuery } from "../fuzzy.js";
import { icon } from "../kit/icons.js";
import type { KeptUndo } from "../kit/undo.js";
import { createFileEditor, draftedFiles, focusedEditor, moveFileDrafts, readFileDraft, writeFileDraft, type Caret } from "./editor.js";
import { treeOrder } from "./tree-order.js";
import { moveRecent, recentFiles, rememberFile } from "./recent.js";

type GitLetter = "M" | "A" | "D" | "?";
type TextMode = "doc" | "source";
type ViewMode = TextMode | "diff";
type Focus = "tree" | "content" | "pin";

const SCROLL_PX = 20;
const TYPED_MS = 300;
const SPOT_MS = 150;
const REST_MS = 300;
const FINDER_ROWS = 200;

interface GitStatus {
  repo_root: string | null;
  branch: string | null;
  base: "head" | "merge-base";
  base_label: string | null;
  base_ref: string | null;
  files: { path: string; status: GitLetter }[];
}

interface Node {
  path: string;
  name: string;
  dir: boolean;
  depth: number;
  status: GitLetter | null;
}

interface FileText {
  text: string;
  binary: boolean;
  truncated: boolean;
  size: number;
}

interface Saved {
  saved: boolean;
  disk: string;
  merged: string | null;
}

interface Surface {
  readonly mode: TextMode;
  readonly element: HTMLElement;
  readonly scroller: HTMLElement;
  readonly finder: FindBar;
  text(): string;
  setText(text: string): void;
  line(): number | null;
  near(): number | null;
  focus(line: number | null): void;
  reveal(anchor: string): void;
  caret(): Caret | Writing | null;
  setCaret(caret: Caret | Writing, take: boolean): void;
  undo(): KeptUndo | null;
  setUndo(kept: KeptUndo | null | undefined): void;
  spot(): DocSpot | null;
  stand(spot: DocSpot): void;
  close(): void;
}

interface Opened {
  path: string;
  file: string;
  base: string;
  crlf: boolean;
  locked: string | null;
  surface: Surface;
  top: number;
  ratio: number;
  diffTop: number;
  conflict: (Saved & { sent: string }) | null;
  saving: boolean;
  draft: string;
}

interface OpenOptions {
  line?: number | null;
  anchor?: string | null;
  mode?: ViewMode | null;
  focus?: boolean;
}

export interface FileViewer extends PluginView {
  openFile(path: string, line: number | null): void;
}

interface TreePart {
  files: string[];
  ignored: string[];
  unread: string[];
  digest: string | null;
}

interface SavedViewer {
  path: string | null;
  mode: ViewMode | null;
  top: number;
  spot?: DocSpot | null;
  find?: SavedFindBar | null;
  caret: Caret | Writing | null;
  undo?: KeptUndo | null;
  draft: string;
  focus: Focus;
  cursor: string | null;
  expanded: string[];
  changedOnly: boolean;
  showIgnored: boolean;
  showHidden: boolean;
  treeHidden: boolean;
  treeWidth: number;
  treeSized: boolean;
  base: "head" | "merge-base";
  pin: { path: string; mode: ViewMode } | null;
}

interface Pinned {
  path: string;
  root: string;
  mode: ViewMode;
  shown: string | null;
  surface: Surface | null;
}

const HELP: [string, string][] = [
  ["↑/k ↓/j", tr("side.move_in_the_file_list_or")],
  ["→/l ←/h", tr("side.expand_or_collapse_a_folder")],
  ["Enter", tr("side.expand_a_folder_open_a_file")],
  ["Esc", tr("side.from_the_text_to_the_list")],
  ["⌘S", tr("side.save")],
  ["⌘F / ⌥⌘F", tr("side.find_in_file_replace")],
  ["⌃G", tr("side.go_to_line_number")],
  ["⌥↑ / ⌥↓", tr("side.move_line_add_to_copy_it")],
  ["⌘/ · ⇧⌘K", tr("side.turn_into_a_comment_delete_line")],
  ["n / R / ⌘⌫", tr("side.new_file_rename_move_to_trash")],
  ["Tab / ⇧Tab", tr("side.move_between_the_list_the_file")],
  ["v", tr("side.switch_view_document_source_diff")],
  ["c", tr("side.changed_files_only")],
  ["] / [", tr("side.next_or_previous_changed_file")],
  ["b", tr("side.compare_with_where_the_branch_started")],
  ["f", tr("side.find_by_file_name_recent_files")],
  ["s", tr("side.find_in_contents")],
  ["p", tr("side.pin_the_current_file_to_keep")],
  ["W", tr("side.switch_worktree")],
  ["L", tr("side.copy_path_line_of_the_current")],
  ["y / Y", tr("side.copy_relative_or_absolute_path")],
  ["z", tr("side.hide_the_file_list")],
  ["Z", tr("side.enlarge_the_file")],
  ["i / .", tr("side.show_ignored_and_hidden_files")],
  ["x", tr("side.collapse_all_folders")],
  ["r", tr("side.refresh_git_status")],
  ["?", tr("side.this_help")],
  ["q", tr("side.close_from_the_list")],
];

const byName = new Intl.Collator();

function parentDirs(path: string): string[] {
  const parts = path.split("/");
  const out: string[] = [];
  for (let index = 1; index < parts.length; index += 1) out.push(parts.slice(0, index).join("/"));
  return out;
}

function ratioOf(scroller: HTMLElement): number {
  return scroller.scrollTop / Math.max(1, scroller.scrollHeight - scroller.clientHeight);
}

function labelOf(mode: ViewMode, path: string): string {
  if (mode === "diff") return tr("side.diff");
  if (mode === "doc") return tr("side.document");
  return isMarkdownPath(path) ? tr("side.source") : tr("side.code");
}

function textKind(read: FileText): { crlf: boolean; locked: string | null } {
  const crlf = read.text.includes("\r\n");
  const plain = crlf ? read.text.replaceAll("\r\n", "\n") : read.text;
  if (read.truncated) return { crlf, locked: tr("side.this_file_is_larger_than_2") };
  if (read.text.includes("\uFFFD")) return { crlf, locked: tr("side.this_file_isnt_utf_8_text") };
  if (plain.includes("\r") || (crlf && plain.replaceAll("\n", "\r\n") !== read.text)) return { crlf, locked: tr("side.this_file_mixes_line_endings_so") };
  return { crlf, locked: null };
}

function joinPath(folder: string, target: string): string {
  const out: string[] = [];
  const whole = isAbsolutePath(target) ? target : `${folder}/${target}`;
  const windows = !whole.startsWith("/");
  for (const part of whole.split(windows ? /[\\/]/ : "/")) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return `${windows ? (whole.startsWith("\\\\") ? "\\\\" : "") : "/"}${out.join("/")}`;
}

function nearbyFolder(ctx: PluginViewContext): string | null {
  const panes = ctx.host.snapshot()?.panes ?? [];
  const own = panes.find((pane) => pane.pane_id === ctx.paneId);
  const others = panes.filter((pane) => !pane.plugin && pane.cwd);
  const near = others.find((pane) => pane.tab_id === own?.tab_id) ?? others.find((pane) => pane.workspace_id === own?.workspace_id);
  return near?.foreground_cwd ?? near?.cwd ?? null;
}

export function createViewer(ctx: PluginViewContext): FileViewer {
  const host = ctx.host;
  const initial = (ctx.params ?? {}) as { root?: string; file?: string | null; line?: number | null };
  let root = initial.root ?? nearbyFolder(ctx) ?? "/";

  const shell = el("div", "hx-root");
  shell.tabIndex = 0;
  const header = el("div", "hx-header");
  const rootLabel = el("span", "hx-title hx-path");
  const rootName = el("bdi");
  rootLabel.append(rootName);
  const branchLabel = el("span", "hx-muted hx-hint");
  const chips = el("span", "hx-muted");
  chips.style.marginLeft = "auto";
  const tools = el("span", "hx-tools");
  header.append(rootLabel, branchLabel, chips, tools);
  const body = el("div", "hx-body");
  const treePane = el("div", "hx-list");
  treePane.style.flex = "none";
  treePane.style.borderRight = "1px solid var(--hd-separator)";
  const contentWrap = el("div");
  contentWrap.style.cssText = "flex:1;min-width:0;display:flex;flex-direction:column";
  const contentHead = el("div", "hx-header hx-muted");
  const content = el("div", "hx-code-view");
  const editNotice = el("div", "hx-edit-notice");
  editNotice.hidden = true;
  contentWrap.append(contentHead, editNotice, content);
  const pinWrap = el("div");
  pinWrap.style.cssText = "flex:1;min-width:0;display:none;flex-direction:column;border-left:1px solid var(--hd-separator)";
  const pinHead = el("div", "hx-header hx-muted");
  const pinBody = el("div", "hx-code-view");
  pinWrap.append(pinHead, pinBody);
  body.append(treePane, contentWrap, pinWrap);
  const footer = el("div", "hx-footer");
  const hint = el("span", "hx-hint", tr("side.enter_to_open_esc_for_the"));
  const status = el("span", "hx-status");
  footer.append(hint, el("span", "hx-grow"), status);
  shell.append(header, body, footer);

  let files: string[] = [];
  let ignored: string[] = [];
  let unread = new Set<string>();
  const parts = new Map<string, TreePart>();
  const reading = new Set<string>();
  let git: GitStatus | null = null;
  let letters = new Map<string, GitLetter>();
  let base: "head" | "merge-base" = "merge-base";
  const expanded = new Set<string>();
  let rows: Node[] = [];
  let cursor = 0;
  let focus: Focus = "tree";
  let changedOnly = false;
  let showIgnored = false;
  let showHidden = false;
  let treeHidden = false;
  let treeWidth = 280;
  let treeSized = false;
  let tight = false;
  let drawnRows = "";
  const isTight = () => shell.offsetWidth > 0 && shell.offsetWidth < 640;
  let viewMode: ViewMode | null = null;
  let openPath: string | null = null;
  let pin: Pinned | null = null;
  let overlay: HTMLElement | null = null;
  let disposed = false;
  let loadSeq = 0;
  let listed = false;
  let opened: Opened | null = null;
  let owedUndo: { path: string; undo: KeptUndo } | null = null;
  let shownDiff: string | null = null;
  let loading = false;
  let refreshing = false;
  let typedTimer = 0;
  let shownFind: FindBar | null = null;
  let drafted = new Set<string>();
  let seenTop = 0;
  let owedTop: number | null = null;
  let seenSpot: DocSpot | null = null;
  let spotTimer = 0;
  let untouched = false;
  let owedRow: string | null = null;

  const absolute = (path: string) => (isAbsolutePath(path) ? path : pathIn(root, path));

  const flash = (text: string) => {
    status.textContent = text;
    window.setTimeout(() => {
      if (status.textContent === text) status.textContent = "";
    }, 2500);
  };

  const statusOf = (path: string): GitLetter | null => letters.get(path) ?? null;

  const changedSet = () => new Set(git?.files.map((file) => file.path) ?? []);

  const visible = (path: string) => showHidden || !path.split("/").some((part) => part.startsWith("."));

  const allFiles = () => {
    const set = new Set(files);
    for (const file of git?.files ?? []) if (file.status === "D") set.add(file.path);
    if (showIgnored) for (const file of ignored) set.add(file);
    return [...set].filter(visible).sort(byName.compare);
  };

  const buildRows = () => {
    const changed = changedSet();
    const list = changedOnly ? allFiles().filter((file) => changed.has(file)) : allFiles();
    const dirs = new Set<string>();
    for (const file of list) for (const dir of parentDirs(file)) dirs.add(dir);
    if (!changedOnly) for (const dir of unread) if (visible(dir)) for (const each of [...parentDirs(dir), dir]) dirs.add(each);
    const dirChanged = new Set<string>();
    for (const file of changed) for (const dir of parentDirs(file)) dirChanged.add(dir);
    const children = new Map<string, Node[]>();
    const add = (parent: string, node: Node) => {
      const nodes = children.get(parent);
      if (nodes) nodes.push(node);
      else children.set(parent, [node]);
    };
    for (const dir of dirs) {
      const slash = dir.lastIndexOf("/");
      add(slash < 0 ? "" : dir.slice(0, slash), { path: dir, name: dir.slice(slash + 1), dir: true, depth: dir.split("/").length - 1, status: dirChanged.has(dir) ? "M" : null });
    }
    for (const file of list) {
      const slash = file.lastIndexOf("/");
      add(slash < 0 ? "" : file.slice(0, slash), { path: file, name: file.slice(slash + 1), dir: false, depth: file.split("/").length - 1, status: statusOf(file) });
    }
    const out: Node[] = [];
    const walk = (parent: string) => {
      const nodes = (children.get(parent) ?? []).sort((a, b) => (a.dir === b.dir ? byName.compare(a.name, b.name) : a.dir ? -1 : 1));
      for (const node of nodes) {
        out.push(node);
        if (node.dir && (changedOnly || expanded.has(node.path))) walk(node.path);
      }
    };
    walk("");
    const keep = rows[cursor]?.path;
    rows = out;
    const index = keep ? rows.findIndex((row) => row.path === keep) : -1;
    cursor = index >= 0 ? index : Math.min(cursor, Math.max(rows.length - 1, 0));
    void readOpened();
  };

  const renderHeader = () => {
    rootName.textContent = shortenHome(root);
    rootLabel.title = root;
    branchLabel.textContent = git?.repo_root ? `${git.branch ?? ""} · ${git.base === "merge-base" ? tr("side.compared_with_branch_point", { base: git.base_label }) : tr("side.compared_with_head")}` : tr("side.not_a_git_repository");
    const changedCount = git?.files.length ?? 0;
    const changedButton = changedCount > 0 || changedOnly ? headButton("changed", tr("side.changed", { changedCount }), changedOnly ? tr("side.show_all_files_c") : tr("side.show_changed_files_only_c"), toggleChanged) : null;
    changedButton?.setAttribute("aria-pressed", String(changedOnly));
    patch(tools, [changedButton, headButton("new", tr("side.new_file"), tr("side.create_a_file_n"), () => createFile(rows[cursor]))]);
    chips.textContent = [showIgnored ? tr("side.includes_ignored_files") : "", showHidden ? tr("side.includes_hidden_files") : "", drafted.size > 0 ? tr("side.unsaved_file", { size: drafted.size }) : "", pin ? tr("side.pinned", { path: pin.path }) : ""].filter(Boolean).join(" · ");
  };

  const renderTree = () => {
    treePane.style.display = treeHidden && openPath ? "none" : "";
    treePane.style.flex = openPath ? "none" : "1";
    treePane.style.borderRight = openPath ? "1px solid var(--hd-separator)" : "";
    contentWrap.style.display = openPath ? "flex" : "none";
    treePane.style.width = `min(${treeWidth}px, ${treeSized ? 75 : 40}%)`;
    tight = isTight();
    const shape = JSON.stringify([listed, tight, changedOnly, rows.map((node) => [node.path, node.status, changedOnly || expanded.has(node.path), drafted.has(node.path)])]);
    if (shape === drawnRows) {
      treePane.querySelector(".hx-selected")?.classList.remove("hx-selected");
      if (rows.length > 0) treePane.children[cursor]?.classList.add("hx-selected");
      treePane.children[cursor]?.scrollIntoView({ block: "nearest" });
      return;
    }
    drawnRows = shape;
    const scrolled = treePane.scrollTop;
    treePane.replaceChildren();
    rows.forEach((node, index) => {
      const row = el("div", `hx-row${index === cursor ? " hx-selected" : ""}`);
      row.style.paddingLeft = `${8 + node.depth * (tight ? 8 : 14)}px`;
      const open = changedOnly || expanded.has(node.path);
      const disclosure = node.dir ? icon(open ? "chevronDown" : "chevronRight", "hx-dim") : el("span");
      if (!node.dir) (disclosure as HTMLElement).style.width = "14px";
      if (node.dir || !tight) row.append(disclosure);
      row.append(icon(node.dir ? "folder" : "file", node.dir ? "hx-muted" : "hx-dim"), el("span", `hx-main${node.status === "D" ? " hx-dim" : ""}`, node.name));
      if (drafted.has(node.path)) {
        const unsaved = el("span", "hx-badge hx-st-working", "●");
        unsaved.title = tr("side.edited_but_not_saved");
        row.append(unsaved);
      }
      if (node.status) {
        const color = node.status === "D" ? "hx-st-blocked" : node.status === "M" ? "hx-st-working" : "hx-st-idle";
        row.appendChild(node.dir ? icon("none", color) : el("span", `hx-badge ${color}`, node.status));
      }
      row.addEventListener("mousedown", (event) => {
        event.preventDefault();
        if (event.button !== 0) return;
        cursor = index;
        focus = "tree";
        shell.focus();
        if (node.dir) return activate();
        render();
        rememberFile(absolute(node.path));
        void preview();
      });
      row.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        event.stopPropagation();
        cursor = index;
        focus = "tree";
        shell.focus();
        render();
        contextMenu(event.clientX, event.clientY, menuFor(node));
      });
      treePane.appendChild(row);
    });
    if (rows.length === 0) treePane.appendChild(el("div", "hx-empty", !listed ? tr("side.loading_the_file_list") : changedOnly ? tr("side.no_changed_files") : tr("side.this_folder_is_empty")));
    treePane.scrollTop = scrolled;
    treePane.children[cursor]?.scrollIntoView({ block: "nearest" });
  };

  const render = () => {
    if (disposed) return;
    renderHeader();
    renderTree();
    paintHead();
    pinWrap.style.display = pin ? "flex" : "none";
    contentWrap.style.outline = focus === "content" ? "1px solid var(--hd-accent)" : "";
    pinWrap.style.outline = focus === "pin" ? "1px solid var(--hd-accent)" : "";
  };

  const modesFor = (path: string): ViewMode[] => {
    const letter = statusOf(path);
    if (letter === "D") return ["diff"];
    return [...(isMarkdownPath(path) ? (["doc"] as const) : []), "source", ...(letter ? (["diff"] as const) : [])];
  };

  const readFile = (file: string) => ext<FileText>(host, "ext.fs.read", { path: file });

  const readDiff = async (path: string) => {
    const top = git?.repo_root ?? null;
    const result = await ext<{ diff: string }>(host, "ext.git.diff", { root: top ?? root, path: top ? absolute(path).slice(top.length + 1) : path, ref: git?.base_ref ?? "HEAD", untracked: statusOf(path) === "?" });
    return result.diff;
  };

  const paintDiff = (target: HTMLElement, diff: string) => {
    target.className = "hx-code-view";
    if (diff.trim()) renderDiffInto(target, parseDiff(diff));
    else target.replaceChildren(el("div", "hx-empty", tr("side.no_changes")));
  };

  const sayInstead = (target: HTMLElement, text: string) => {
    target.className = "hx-code-view";
    target.replaceChildren(el("div", "hx-empty", text));
  };

  const pathLabel = (path: string, title: string) => {
    const where = el("span", "hx-path");
    where.append(el("bdi", undefined, path));
    where.title = title;
    return where;
  };

  function headButton(key: string, label: string, title: string, run: () => void, primary = false): HTMLButtonElement {
    const button = el("button", `hx-button hx-head-button${primary ? " hx-primary" : ""}`, label);
    button.type = "button";
    button.title = title;
    button.dataset.key = key;
    on(button, "mousedown", (event) => event.preventDefault());
    on(button, "click", run);
    return button;
  }

  function createSurface(path: string, mode: TextMode, text: string, crlf: boolean, locked: boolean): Surface {
    if (mode === "doc") {
      const doc = createLiveDocument({
        text,
        changed: () => {
          window.clearTimeout(typedTimer);
          typedTimer = window.setTimeout(paintHead, TYPED_MS);
        },
        save: () => void saveFile(),
        open: (target) => followLink(path, target),
        editable: () => !locked,
      });
      const finder = createFindBar(doc.findTarget(() => shell.focus()), () => doc.element.parentElement);
      const watcher = new MutationObserver(() => finder.refresh());
      watcher.observe(doc.element, { childList: true, characterData: true, subtree: true });
      return {
        mode,
        element: doc.element,
        scroller: doc.scroller,
        finder,
        text: () => doc.text(),
        setText(next) {
          const top = doc.scroller.scrollTop;
          doc.setText(next);
          doc.scroller.scrollTop = top;
        },
        line: () => null,
        near: () => 1 + Math.floor((doc.scroller.scrollTop / Math.max(1, doc.scroller.scrollHeight)) * doc.text().split("\n").length),
        focus: (line) => doc.focus(line),
        reveal: (anchor) => doc.reveal({ anchor }),
        caret: () => doc.writing(),
        setCaret: (caret, take) => "from" in caret && doc.write(caret, take),
        undo: () => doc.undo(),
        setUndo: (kept) => doc.setUndo(kept),
        spot: () => doc.spot(),
        stand: (spot) => doc.stand(spot),
        close: () => {
          watcher.disconnect();
          finder.dispose();
          doc.close();
        },
      };
    }
    const editor = createFileEditor(path, text.replaceAll("\r\n", "\n"), { changed: () => paintHead(), save: () => void saveFile(), leave: backToList, findable: true }, locked);
    return {
      mode,
      element: editor.element,
      scroller: editor.element,
      finder: editor.finder,
      text: () => (crlf ? editor.text().replaceAll("\n", "\r\n") : editor.text()),
      setText: (next) => editor.setText(next.replaceAll("\r\n", "\n")),
      line: () => editor.line(),
      near: () => null,
      focus: (line) => editor.focus(line),
      reveal: () => undefined,
      caret: () => editor.caret(),
      setCaret: (caret) => "from" in caret || editor.setCaret(caret),
      undo: () => editor.undo(),
      setUndo: (kept) => editor.setUndo(kept),
      spot: () => null,
      stand: () => undefined,
      close: () => editor.close(),
    };
  }

  const isEdited = (at: Opened) => at.locked === null && at.surface.text() !== at.base;

  function markDrafts(): void {
    const next = draftedFiles(root);
    if (next.size === drafted.size && [...next].every((path) => drafted.has(path))) return;
    drafted = next;
    renderHeader();
    renderTree();
  }

  function keepDraft(at: Opened): boolean {
    const edited = isEdited(at);
    const draft = edited ? { base: at.base, text: at.surface.text() } : null;
    const next = draft ? JSON.stringify(draft) : "";
    if (next !== at.draft) {
      writeFileDraft(at.file, draft);
      const turned = !next !== !at.draft;
      at.draft = next;
      if (turned) markDrafts();
    }
    return edited;
  }

  function dropFile(): void {
    if (!opened) return;
    if (opened.surface.element.contains(document.activeElement)) shell.focus();
    opened.surface.close();
    opened = null;
    seenTop = 0;
    seenSpot = null;
    untouched = false;
    editNotice.hidden = true;
  }

  function leaveFile(): void {
    if (opened) keepDraft(opened);
    dropFile();
  }

  function paintHead(): void {
    if (disposed || !openPath || !viewMode) return;
    const path = openPath;
    const at = opened;
    const letter = statusOf(path);
    const edited = at !== null && keepDraft(at);
    if (at && !edited) at.conflict = null;
    const note = letter === "D" ? tr("side.deleted_file") : (at?.locked ?? (isMarkdownPath(path) || viewMode === "diff" ? labelOf(viewMode, path) : null));
    const difference = letter && letter !== "D" ? headButton("diff", tr("side.diff"), viewMode === "diff" ? tr("side.back_to_the_file_v") : tr("side.show_changes_v"), () => {
      focus = "content";
      void openAt(path, { mode: viewMode === "diff" ? (opened?.surface.mode ?? modesFor(path)[0]!) : "diff", focus: true });
    }) : null;
    difference?.setAttribute("aria-pressed", String(viewMode === "diff"));
    const save = edited ? headButton("save", tr("side.save"), tr("side.save_s"), () => void saveFile(), true) : null;
    if (save) save.disabled = at!.saving;
    patch(contentHead, [treeHidden ? headButton("list", tr("side.list"), tr("side.show_the_file_list_z"), unfoldList) : null, pathLabel(path, absolute(path)), el("span", "hx-path-mode", [letter, note].filter(Boolean).join("  ·  ")), difference, edited ? headButton("revert", tr("side.revert"), tr("side.discard_your_edits"), () => void revertFile(true)) : null, save]);
    const conflict = at?.conflict ?? null;
    editNotice.hidden = !conflict;
    if (!at || !conflict) return;
    patch(editNotice, [
      el("span", "hx-main", tr("side.this_file_wasnt_saved_because_something")),
      conflict.merged === null
        ? null
        : headButton("merge", tr("side.merge_both"), tr("side.shows_the_merged_text_you_save"), () => void mergeFile(at), true),
      headButton("mine", tr("side.overwrite_with_mine"), tr("side.replaces_the_text_on_disk_with"), () => {
        at.base = conflict.disk;
        at.conflict = null;
        void saveFile();
      }),
      headButton("theirs", tr("side.discard_mine"), tr("side.opens_the_text_on_disk_again"), () => void revertFile(false)),
    ]);
  }

  function showText(at: Opened, mode: TextMode): void {
    if (at.surface.mode !== mode) {
      const old = at.surface;
      const from = old.element.isConnected ? ratioOf(old.scroller) : at.ratio;
      const text = at.locked === null ? old.text() : at.base;
      old.close();
      at.surface = createSurface(at.path, mode, text, at.crlf, at.locked !== null);
      attach(at);
      at.surface.scroller.scrollTop = from * (at.surface.scroller.scrollHeight - at.surface.scroller.clientHeight);
    } else if (at.surface.element.parentNode !== content) {
      attach(at);
      at.surface.scroller.scrollTop = at.top;
    }
  }

  function attach(at: Opened): void {
    shownFind?.dispose();
    shownFind = null;
    if (shownDiff !== null) at.diffTop = content.scrollTop;
    shownDiff = null;
    if (content.contains(document.activeElement)) shell.focus();
    content.className = "hx-code-view hx-editing";
    content.replaceChildren(at.surface.element);
  }

  async function showDiff(path: string, seq: number): Promise<void> {
    const diff = await readDiff(path);
    if (seq !== loadSeq || disposed || diff === shownDiff) return;
    if (opened?.surface.element.parentNode === content) {
      opened.top = opened.surface.scroller.scrollTop;
      opened.ratio = ratioOf(opened.surface.scroller);
    }
    if (content.contains(document.activeElement)) shell.focus();
    const top = shownDiff === null ? (opened?.diffTop ?? 0) : content.scrollTop;
    shownDiff = diff;
    shownFind?.dispose();
    shownFind = null;
    opened?.surface.finder.dispose();
    paintDiff(content, diff);
    content.scrollTop = top;
  }

  async function readInto(path: string, mode: TextMode, seq: number): Promise<void> {
    const file = absolute(path);
    const read = await readFile(file);
    if (seq !== loadSeq || disposed) return;
    if (read.binary) {
      shownDiff = null;
      sayInstead(content, tr("side.this_isnt_a_text_file_bytes", { size: read.size }));
      return;
    }
    const { crlf, locked } = textKind(read);
    const draft = locked === null ? readFileDraft(file) : null;
    const surface = createSurface(path, mode, draft?.text ?? read.text, crlf, locked !== null);
    opened = { path, file, base: draft && draft.text !== read.text ? draft.base : read.text, crlf, locked, surface, top: 0, ratio: 0, diffTop: 0, conflict: null, saving: false, draft: draft ? JSON.stringify(draft) : "" };
    if (owedUndo?.path === path) surface.setUndo(owedUndo.undo);
    owedUndo = null;
    attach(opened);
  }

  async function openAt(path: string, { line = null, anchor = null, mode = null, focus: take = false }: OpenOptions = {}): Promise<void> {
    const modes = modesFor(path);
    const first = openPath === null;
    if (openPath !== path) {
      leaveFile();
      viewMode = null;
      shownDiff = null;
    }
    openPath = path;
    viewMode = mode && modes.includes(mode) ? mode : viewMode && modes.includes(viewMode) ? viewMode : modes[0]!;
    if (viewMode === "diff" && (line !== null || anchor)) viewMode = modes[0]!;
    if (first) render();
    else paintHead();
    const seq = ++loadSeq;
    loading = true;
    try {
      if (viewMode === "diff") await showDiff(path, seq);
      else if (opened) showText(opened, viewMode);
      else await readInto(path, viewMode, seq);
    } catch (error) {
      if (seq !== loadSeq || disposed) return;
      shownDiff = null;
      sayInstead(content, errorText(error));
    }
    if (seq !== loadSeq || disposed) return;
    loading = false;
    paintHead();
    if (take && focus === "content") focusContent(line);
    if (anchor && viewMode !== "diff") opened?.surface.reveal(anchor);
  }

  async function preview(): Promise<void> {
    const node = rows[cursor];
    if (node && !node.dir) await openAt(node.path);
  }

  function focusContent(line: number | null = null): void {
    focus = "content";
    if (opened && viewMode !== "diff") opened.surface.focus(line);
    else shell.focus();
  }

  function unfoldList(): void {
    if (treeHidden && ctx.paneId) void host.bridge.request("pane.zoom", { pane_id: ctx.paneId, mode: "off" }).catch(() => undefined);
    treeHidden = false;
    render();
  }

  function backToList(): void {
    unfoldList();
    focus = "tree";
    shell.focus();
    render();
  }

  function followLink(from: string, target: string): void {
    const hash = target.indexOf("#");
    const anchor = hash < 0 ? null : target.slice(hash);
    const [, name = "", at] = /^(.*?)(?::(\d+))?$/.exec(hash < 0 ? target : target.slice(0, hash))!;
    if (!name) return;
    const file = joinPath(folderOf(absolute(from)), name.replace(/^~(?=[\\/])/, host.bridge.home));
    const path = insideRoot(file);
    if (unread.has(path) || files.some((other) => other.startsWith(`${path}/`))) {
      for (const dir of [...parentDirs(path), path]) expanded.add(dir);
      changedOnly = false;
      buildRows();
      cursor = Math.max(0, rows.findIndex((row) => row.path === path));
      backToList();
      return;
    }
    const line = Number(at ?? /^#L(\d+)/.exec(anchor ?? "")?.[1] ?? 0) || null;
    void revealFile(path, { line, anchor: line === null ? anchor : null });
  }

  const insideRoot = (path: string) => {
    const rest = withinFolder(joinPath("", path), joinPath("", root));
    return rest ?? path;
  };

  async function saveFile(): Promise<void> {
    const at = opened;
    if (!at || at.saving || !isEdited(at)) return;
    const text = at.surface.text();
    at.saving = true;
    paintHead();
    try {
      const result = await ext<Saved>(host, "ext.fs.write", { path: at.file, base: at.base, text });
      if (!result.saved) {
        at.conflict = { ...result, sent: text };
        return;
      }
      at.base = text;
      at.conflict = null;
      if (opened !== at) {
        const draft = readFileDraft(at.file);
        writeFileDraft(at.file, draft && draft.text !== text ? { base: text, text: draft.text } : null);
        if (opened?.file === at.file) opened.base = text;
      }
      flash(tr("side.saved"));
      await loadGit();
      buildRows();
      if (openPath === at.path && viewMode === "diff") await openAt(at.path);
    } catch (error) {
      host.notify(tr("side.couldnt_save"), errorText(error));
    } finally {
      at.saving = false;
      render();
    }
  }

  async function mergeFile(at: Opened): Promise<void> {
    if (at.conflict && at.conflict.sent !== at.surface.text()) await saveFile();
    const { conflict } = at;
    if (opened !== at || conflict?.merged == null || conflict.sent !== at.surface.text()) return;
    at.base = conflict.disk;
    at.conflict = null;
    at.surface.setText(conflict.merged);
    paintHead();
  }

  async function adopt(at: Opened, read: FileText): Promise<void> {
    const { crlf, locked } = textKind(read);
    if (read.binary || crlf !== at.crlf || locked !== at.locked) {
      if (at.draft) writeFileDraft(at.file, null);
      dropFile();
      await openAt(at.path);
      return;
    }
    at.base = read.text;
    at.conflict = null;
    at.surface.setText(read.text);
    paintHead();
  }

  async function revertFile(ask: boolean): Promise<void> {
    const at = opened;
    if (!at || (ask && !(await host.bridge.confirm(tr("side.discard_your_edits_2"), at.path, tr("side.discard"))))) return;
    try {
      const read = await readFile(at.file);
      if (opened === at) await adopt(at, read);
    } catch (error) {
      flash(errorText(error));
    }
  }

  async function refreshFile(): Promise<void> {
    if (!openPath || loading || refreshing) return;
    refreshing = true;
    const path = openPath;
    const at = opened;
    try {
      if (viewMode === "diff" || !at) await openAt(path);
      if (!at) return;
      const read = await readFile(at.file);
      if (opened === at && !at.saving && read.text !== at.base && !keepDraft(at)) await adopt(at, read);
    } catch (error) {
      if (at && opened === at && /not found/.test(errorText(error)) && !keepDraft(at)) {
        dropFile();
        await openAt(path);
      }
    } finally {
      refreshing = false;
      paintHead();
    }
  }

  const loadGit = async (): Promise<boolean> => {
    const before = JSON.stringify(git);
    try {
      git = await ext<GitStatus>(host, "ext.git.status", { root, base });
    } catch {
      git = null;
    }
    letters = new Map(git?.files.map((file) => [file.path, file.status]));
    return JSON.stringify(git) !== before;
  };

  const readPart = async (dir: string): Promise<boolean> => {
    const top = root;
    const known = parts.get(dir)?.digest;
    const tree = await ext<TreePart & { same?: boolean }>(host, "ext.fs.tree", { root: dir ? absolute(dir) : root, ignored: showIgnored, ...(dir ? { plain: true } : {}), ...(known ? { known } : {}) });
    if (tree.same || root !== top) return false;
    const inside = (path: string) => (dir ? `${dir}/${path}` : path).replaceAll("\\", "/");
    parts.set(dir, { files: tree.files.map(inside), ignored: tree.ignored.map(inside), unread: (tree.unread ?? []).map(inside), digest: tree.digest ?? null });
    return true;
  };

  const joinParts = () => {
    const used = new Set<string>();
    const dirs = new Set<string>();
    const take = (dir: string) => {
      const part = parts.get(dir);
      if (!part) return;
      used.add(dir);
      for (const each of part.unread) {
        dirs.add(each);
        take(each);
      }
    };
    take("");
    for (const dir of [...parts.keys()]) if (!used.has(dir)) parts.delete(dir);
    files = [...parts.values()].flatMap((part) => part.files);
    ignored = [...parts.values()].flatMap((part) => part.ignored);
    unread = dirs;
  };

  const readOpened = async () => {
    const wanted = [...expanded].filter((dir) => unread.has(dir) && !parts.has(dir) && !reading.has(dir));
    if (wanted.length === 0) return;
    for (const dir of wanted) reading.add(dir);
    await Promise.all(
      wanted.map((dir) =>
        readPart(dir)
          .catch((error: unknown) => {
            parts.set(dir, { files: [], ignored: [], unread: [], digest: null });
            flash(errorText(error));
          })
          .finally(() => reading.delete(dir)),
      ),
    );
    if (disposed) return;
    joinParts();
    buildRows();
    pointAt(owedRow);
    if (reading.size === 0) owedRow = null;
    render();
  };

  const loadTree = async (): Promise<boolean> => {
    try {
      const moved = await Promise.all([readPart(""), ...[...parts.keys()].filter(Boolean).map((dir) => readPart(dir).catch(() => parts.delete(dir)))]);
      if (!moved.includes(true)) return false;
    } catch (error) {
      parts.clear();
      flash(errorText(error));
    }
    joinParts();
    return true;
  };

  const load = async (message?: string) => {
    const moved = await Promise.all([loadTree(), loadGit()]);
    if (disposed) return;
    const first = !listed;
    listed = true;
    drafted = draftedFiles(root);
    if (first || moved.includes(true)) buildRows();
    if (first) pointAt(openPath && openPath !== saved?.path ? openPath : (saved?.cursor ?? openPath));
    render();
    if (message) flash(message);
    await Promise.all([refreshFile(), drawPin()]);
  };

  async function revealFile(path: string, options: OpenOptions = {}): Promise<void> {
    const take = options.focus ?? true;
    if (take) rememberFile(absolute(path));
    for (const dir of parentDirs(path)) expanded.add(dir);
    if (changedOnly && !changedSet().has(path)) changedOnly = false;
    buildRows();
    pointAt(path);
    focus = take ? "content" : "tree";
    render();
    await openAt(path, { ...options, focus: take });
    render();
  }

  const move = (delta: number) => {
    if (rows.length === 0) return;
    cursor = Math.max(0, Math.min(rows.length - 1, cursor + delta));
    render();
    void preview();
  };

  function activate() {
    const node = rows[cursor];
    if (!node) return;
    if (node.dir) {
      if (expanded.has(node.path)) expanded.delete(node.path);
      else expanded.add(node.path);
      buildRows();
      render();
      return;
    }
    treeHidden = true;
    focus = "content";
    rememberFile(absolute(node.path));
    render();
    void openAt(node.path, { mode: openPath === node.path && viewMode === "diff" ? modesFor(node.path)[0]! : null, focus: true });
  }

  const collapse = () => {
    const node = rows[cursor];
    if (!node) return;
    if (node.dir && expanded.has(node.path)) {
      expanded.delete(node.path);
    } else {
      const parent = parentDirs(node.path).pop();
      if (!parent) return;
      expanded.delete(parent);
      buildRows();
      cursor = Math.max(0, rows.findIndex((row) => row.path === parent));
    }
    buildRows();
    render();
    void preview();
  };

  const jumpChanged = (step: number) => {
    if (!git?.repo_root) {
      flash(tr("side.not_a_git_repository"));
      return;
    }
    const marks = changedSet();
    const changed = allFiles()
      .filter((file) => marks.has(file))
      .sort((a, b) => treeOrder(a, b));
    if (changed.length === 0) {
      flash(tr("side.no_changed_files"));
      return;
    }
    const node = rows[cursor];
    const from = (file: string) => (node ? treeOrder(file, node.path, node.dir) : 1);
    let index = step > 0 ? changed.findIndex((file) => from(file) > 0) : changed.findLastIndex((file) => from(file) < 0);
    let wrapped = false;
    if (index < 0) {
      index = step > 0 ? 0 : changed.length - 1;
      wrapped = true;
    }
    const reading = viewMode === "diff";
    void revealFile(changed[index]!, { mode: reading ? "diff" : null, focus: reading && focus === "content" }).then(() => {
      if (wrapped) flash(step > 0 ? tr("side.back_at_the_first_changed_file") : tr("side.back_at_the_last_changed_file"));
    });
  };

  function toggleChanged(): void {
    changedOnly = !changedOnly;
    buildRows();
    render();
  }

  function find(replacing = false): void {
    if (!openPath || loading) return openFinder();
    if (viewMode !== "diff" && opened) return opened.surface.finder.open(replacing && opened.surface.mode !== "doc");
    if (shownDiff !== null) diffFinder().open();
  }

  function diffFinder(): FindBar {
    shownFind?.dispose();
    return (shownFind = createFindBar(findInside(content, content, () => shell.focus()), () => contentWrap));
  }

  const finderNow = (): FindBar | null => (viewMode === "diff" ? shownFind : (opened?.surface.finder ?? null));

  const nodeFolder = (node: Node | undefined) => (!node ? "" : node.dir ? `${node.path}/` : node.path.slice(0, node.path.lastIndexOf("/") + 1));

  function createFile(near: Node | undefined): void {
    promptDialog(tr("side.new_file"), nodeFolder(near), (typed) => {
      const path = typed.trim().replace(/^\/+|\/+$/g, "");
      if (!path) return;
      void ext(host, "ext.fs.create", { root, path })
        .then(async () => {
          if (path.split("/").some((part) => part.startsWith("."))) showHidden = true;
          await load();
          await revealFile(path, { mode: "source" });
        })
        .catch((error: unknown) => host.notify(tr("side.couldnt_create_the_file"), errorText(error)));
    }, { submitLabel: tr("side.create"), placeholder: tr("side.folder_name_missing_folders_are_created") });
  }

  const holdsOpened = (path: string) => openPath !== null && (openPath === path || openPath.startsWith(`${path}/`));

  function closeOpened(): void {
    leaveFile();
    loadSeq += 1;
    loading = false;
    openPath = null;
    shownDiff = null;
    viewMode = null;
    treeHidden = false;
    focus = "tree";
  }

  function renameNode(node: Node): void {
    promptDialog(node.dir ? tr("side.rename_folder") : tr("side.rename"), node.path, (typed) => {
      const path = typed.trim().replace(/^\/+|\/+$/g, "");
      if (!path || path === node.path) return;
      void ext(host, "ext.fs.rename", { root, from: node.path, to: path })
        .then(async () => {
          const reopen = holdsOpened(node.path) ? path + openPath!.slice(node.path.length) : null;
          const line = opened && viewMode !== "diff" ? opened.surface.line() : null;
          if (reopen) closeOpened();
          moveFileDrafts(absolute(node.path), absolute(path));
          moveRecent(absolute(node.path), absolute(path));
          if (expanded.delete(node.path)) expanded.add(path);
          await load(tr("side.renamed_to", { path }));
          if (reopen) await revealFile(reopen, { line });
          else {
            cursor = Math.max(0, rows.findIndex((row) => row.path === path));
            render();
          }
        })
        .catch((error: unknown) => host.notify(tr("side.couldnt_rename"), errorText(error)));
    }, { submitLabel: tr("side.rename_2"), placeholder: node.path });
  }

  async function trashNode(node: Node): Promise<void> {
    if (!(await host.bridge.confirm(tr("side.move_to_the_trash", { value: `「${node.name}」` }), node.path, tr("side.move")))) return;
    try {
      await ext(host, "ext.fs.trash", { root, path: node.path });
      if (holdsOpened(node.path)) closeOpened();
      moveFileDrafts(absolute(node.path), null);
      moveRecent(absolute(node.path), null);
      await load(tr("side.moved_to_the_trash", { name: node.name }));
    } catch (error) {
      host.notify(tr("side.couldnt_move_it_to_the_trash"), errorText(error));
    }
  }

  const copyText = (text: string) => {
    host.bridge.writeClipboard(text);
    flash(tr("side.copied", { text }));
  };

  function menuFor(node: Node): MenuItem[] {
    const gone = node.status === "D" && !node.dir;
    return [
      { label: tr("side.new_file_2"), action: () => createFile(node) },
      { label: tr("side.rename_3"), disabled: gone, action: () => renameNode(node) },
      { label: tr("side.move_to_trash"), disabled: gone, action: () => void trashNode(node) },
      { label: "", separator: true },
      { label: tr("side.copy_path"), action: () => copyText(node.path) },
      { label: tr("side.copy_absolute_path"), action: () => copyText(absolute(node.path)) },
      { label: tr("side.show_in_finder"), disabled: gone, action: () => void host.bridge.openPath(absolute(node.dir ? node.path : nodeFolder(node)), null, null) },
    ];
  }

  function placeTop(top: number): void {
    seenTop = top;
    untouched = true;
    owedTop = shell.offsetParent ? null : top;
    if (owedTop !== null) return;
    (opened && viewMode !== "diff" ? opened.surface.scroller : content).scrollTop = top;
    if (seenSpot && viewMode === "doc") opened?.surface.stand(seenSpot);
  }

  const scroller = () => {
    if (focus === "pin") return pin?.surface?.scroller ?? pinBody;
    return opened && viewMode !== "diff" ? opened.surface.scroller : content;
  };

  let contentSearch: string | null = null;
  const stopContentSearch = () => {
    if (contentSearch) host.bridge.request("ext.fs.search.stop", { root, search_id: contentSearch }).catch(() => undefined);
    contentSearch = null;
  };

  const closeOverlay = () => {
    stopContentSearch();
    overlay?.remove();
    overlay = null;
    shell.focus();
  };
  shell.addEventListener("mousedown", (event) => overlay && !overlay.contains(event.target as Element) && closeOverlay(), true);

  const listOverlay = <T,>(placeholder: string, search: (query: string) => Promise<T[]> | T[], label: (item: T) => [string, string], choose: (item: T) => void, live = true, none = tr("side.no_results"), rest: ((query: string) => Promise<T[]>) | null = null) => {
    closeOverlay();
    const box = el("div", "hx-overlay-box");
    const head = el("div", "hx-header");
    const input = el("input", "hx-input");
    input.placeholder = placeholder;
    head.appendChild(input);
    const list = el("div", "hx-list");
    list.style.maxHeight = "420px";
    box.append(head, list);
    let items: T[] = [];
    let timer = 0;
    let selected = 0;
    let seq = 0;
    let asked: string | null = null;
    let finding = false;
    const draw = () => {
      list.replaceChildren(...(items.length === 0 && input.value.trim() ? [el("div", "hx-empty", finding ? tr("side.searching") : none)] : []));
      items.forEach((item, index) => {
        const [main, meta] = label(item);
        const row = el("div", `hx-row${index === selected ? " hx-selected" : ""}`);
        row.append(el("span", "hx-main", main), el("span", "hx-meta", meta));
        row.addEventListener("mousedown", (event) => {
          event.preventDefault();
          closeOverlay();
          choose(item);
        });
        list.appendChild(row);
      });
      (list.children[selected] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
    };
    const refresh = async () => {
      window.clearTimeout(timer);
      const mine = ++seq;
      const query = input.value;
      let found: T[] = [];
      try {
        found = await search(query);
      } catch (error) {
        flash(errorText(error));
      }
      if (mine !== seq) return;
      asked = query;
      items = found;
      selected = 0;
      finding = rest !== null && query.trim().length >= 2;
      draw();
      if (finding) timer = window.setTimeout(() => void addRest(mine, query), REST_MS);
    };
    const addRest = async (mine: number, query: string) => {
      if (overlay !== box) return;
      const more = await rest!(query).catch((): T[] => []);
      if (mine !== seq) return;
      finding = false;
      items = [...items, ...more];
      selected = Math.max(0, selected);
      draw();
    };
    const pick = () => {
      const item = items[selected];
      if (!item) return;
      closeOverlay();
      choose(item);
    };
    input.addEventListener("keydown", (event) => {
      const name = keyName(event);
      event.stopPropagation();
      if (name === "esc") {
        event.preventDefault();
        closeOverlay();
      } else if (name === "enter") {
        event.preventDefault();
        if (input.value === asked) pick();
        else void refresh().then(() => live && overlay === box && pick());
      } else if (name === "down" || name === "ctrl+n") {
        event.preventDefault();
        selected = Math.min(items.length - 1, selected + 1);
        draw();
      } else if (name === "up" || name === "ctrl+p") {
        event.preventDefault();
        selected = Math.max(0, selected - 1);
        draw();
      }
    });
    input.addEventListener("input", () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void refresh(), live ? 0 : 250);
    });
    overlay = box;
    shell.appendChild(box);
    input.focus();
    void refresh();
  };

  const findRest = async (query: string): Promise<string[]> => {
    const answer = await ext<{ files: string[] }>(host, "ext.fs.find", { root, words: splitQuery(query) });
    const known = new Set(allFiles());
    return answer.files.filter((file) => visible(file) && !known.has(file)).slice(0, FINDER_ROWS);
  };

  const openFinder = () => {
    const prepared = allFiles().map((file) => ({ file, prepared: new Prepared(file) }));
    listOverlay(
      tr("side.find_by_file_name"),
      (query) => {
        if (!query.trim()) {
          const known = new Set(prepared.map((entry) => entry.file));
          const recent = recentFiles().map(insideRoot).filter((file) => known.has(file));
          return [...new Set([...recent, ...prepared.slice(0, FINDER_ROWS).map((entry) => entry.file)])];
        }
        const term = new Term(query.replaceAll(" ", ""));
        return prepared
          .map((entry) => ({ file: entry.file, match: matchPrepared(term, entry.prepared) }))
          .filter((entry) => entry.match)
          .sort((a, b) => b.match!.score - a.match!.score || a.file.length - b.file.length)
          .slice(0, FINDER_ROWS)
          .map((entry) => entry.file);
      },
      (file) => [file, statusOf(file) ?? ""],
      (file) => void revealFile(file),
      true,
      undefined,
      unread.size === 0 ? null : findRest,
    );
  };

  const openSearch = () => {
    listOverlay<{ path: string; line: number; text: string }>(
      tr("side.find_in_contents_2"),
      async (query) => {
        if (query.trim().length < 2) return [];
        stopContentSearch();
        const id = crypto.randomUUID();
        contentSearch = id;
        const result = await ext<{ matches: { path: string; line: number; text: string }[]; truncated?: boolean; stopped?: boolean }>(host, "ext.fs.search", { root, query, ignored: showIgnored, search_id: id });
        if (contentSearch === id) contentSearch = null;
        if (result.stopped) flash(tr("search.stopped_in_a_large_folder"));
        else if (result.truncated) flash(tr("search.only_the_first_places", { count: result.matches.length }));
        return result.matches.map((match) => ({ ...match, path: match.path.replaceAll("\\", "/") }));
      },
      (match) => [`${match.path}:${match.line}  ${match.text.trim()}`, ""],
      (match) => void revealFile(match.path, { line: match.line }),
      false,
      tr("side.no_results_enter_at_least_two"),
    );
  };

  const openWorktrees = async () => {
    try {
      const result = await ext<{ worktrees: { path: string; branch: string | null }[] }>(host, "ext.git.worktrees", { root });
      if (result.worktrees.length === 0) {
        flash(tr("side.not_a_git_repository"));
        return;
      }
      listOverlay(
        tr("side.switch_worktree_2"),
        (query) => result.worktrees.filter((worktree) => `${worktree.path} ${worktree.branch ?? ""}`.toLowerCase().includes(query.toLowerCase())),
        (worktree) => [shortenHome(worktree.path), `${worktree.branch ?? "detached"}${git?.repo_root === worktree.path ? ` · ${tr("side.current")}` : ""}`],
        (worktree) => {
          leaveFile();
          loadSeq += 1;
          loading = false;
          root = worktree.path;
          openPath = null;
          expanded.clear();
          parts.clear();
          cursor = 0;
          void load(tr("side.switched_to", { path: shortenHome(worktree.path) }));
        },
      );
    } catch (error) {
      flash(errorText(error));
    }
  };

  const openHelp = () => {
    closeOverlay();
    const box = el("div", "hx-overlay-box");
    box.appendChild(el("div", "hx-header hx-title", tr("side.keyboard_shortcuts")));
    const list = el("div", "hx-list");
    for (const [key, text] of HELP) {
      const row = el("div", "hx-row");
      const keyCell = el("span", "hx-key", keySigns(key));
      keyCell.style.width = "110px";
      row.append(keyCell, el("span", "hx-main", text));
      list.appendChild(row);
    }
    box.appendChild(list);
    box.tabIndex = 0;
    box.addEventListener("keydown", (event) => {
      event.stopPropagation();
      event.preventDefault();
      if (event.key === "Escape" || event.key === "q" || event.key === "?") closeOverlay();
    });
    overlay = box;
    shell.appendChild(box);
    box.focus();
  };

  function unpin(): void {
    pin?.surface?.close();
    pin = null;
    if (focus === "pin") focus = "tree";
  }

  async function drawPin(): Promise<void> {
    const at = pin;
    if (!at || at.root !== root) return;
    try {
      const read = at.mode === "diff" ? null : await readFile(absolute(at.path));
      const text = read ? read.text : await readDiff(at.path);
      if (pin !== at || disposed || text === at.shown) return;
      at.shown = text;
      if (!read) paintDiff(pinBody, text);
      else if (read.binary) sayInstead(pinBody, tr("side.this_isnt_a_text_file"));
      else if (at.surface) at.surface.setText(text);
      else {
        at.surface = createSurface(at.path, at.mode as TextMode, text, false, true);
        pinBody.className = "hx-code-view hx-editing";
        pinBody.replaceChildren(at.surface.element);
      }
    } catch (error) {
      if (pin === at && at.shown === null) sayInstead(pinBody, errorText(error));
    }
  }

  const pinFile = async (path: string, mode: ViewMode) => {
    pin = { path, root, mode, shown: null, surface: null };
    pinBody.replaceChildren();
    patch(pinHead, [pathLabel(path, absolute(path)), el("span", "hx-path-mode", tr("side.pinned_2", { label: labelOf(mode, path) }))]);
    await drawPin();
  };

  const togglePin = async () => {
    if (!openPath || !viewMode) return;
    const same = pin?.path === openPath;
    unpin();
    if (!same) await pinFile(openPath, viewMode);
    render();
  };

  const copyLine = () => {
    if (!openPath) return;
    const line = opened && viewMode !== "diff" ? opened.surface.line() : null;
    const reference = line === null ? openPath : `${openPath}:${line}`;
    host.bridge.writeClipboard(reference);
    flash(tr("side.copied_2", { reference }));
  };

  const stepFocus = (delta: 1 | -1) => {
    const order: Focus[] = ["tree", ...(openPath ? (["content"] as const) : []), ...(pin ? (["pin"] as const) : [])];
    focus = order[(order.indexOf(focus) + delta + order.length) % order.length]!;
    if (focus === "tree") treeHidden = false;
    if (focus === "content") focusContent();
    else shell.focus();
    render();
  };

  const zoomPane = async () => {
    treeHidden = !treeHidden;
    if (ctx.paneId) {
      try {
        await host.bridge.request("pane.zoom", { pane_id: ctx.paneId, mode: treeHidden ? "on" : "off" });
      } catch (error) {
        flash(errorText(error));
      }
    }
    render();
  };

  const handleKey = (event: KeyboardEvent): boolean => {
    if (overlay) return false;
    if (event.metaKey && !event.shiftKey && !event.altKey && !event.ctrlKey && event.code === "KeyS") {
      void saveFile();
      return true;
    }
    const node = rows[cursor];
    if (event.metaKey && !event.ctrlKey && !event.shiftKey && event.code === "KeyF") {
      find(event.altKey);
      return true;
    }
    if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key === "Backspace" && focus === "tree") {
      if (node && !(node.status === "D" && !node.dir)) void trashNode(node);
      return true;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return false;
    const key = event.key;
    const inContent = focus !== "tree";
    const target = scroller();
    switch (key) {
      case "q":
      case "Escape":
        if (treeHidden || inContent) backToList();
        else if (key === "q" || ctx.placement !== "split") ctx.close();
        return true;
      case "j":
      case "ArrowDown":
        if (inContent) target.scrollTop += SCROLL_PX;
        else move(1);
        return true;
      case "k":
      case "ArrowUp":
        if (inContent) target.scrollTop -= SCROLL_PX;
        else move(-1);
        return true;
      case " ":
      case "PageDown":
        if (inContent) target.scrollTop += target.clientHeight - 20;
        else move(Math.max(1, Math.floor(treePane.clientHeight / 24) - 1));
        return true;
      case "PageUp":
        if (inContent) target.scrollTop -= target.clientHeight - 20;
        else move(-Math.max(1, Math.floor(treePane.clientHeight / 24) - 1));
        return true;
      case "l":
      case "ArrowRight":
        if (inContent) target.scrollLeft += 40;
        else if (rows[cursor]?.dir) {
          expanded.add(rows[cursor]!.path);
          buildRows();
          render();
        }
        return true;
      case "h":
      case "ArrowLeft":
        if (inContent) target.scrollLeft -= 40;
        else collapse();
        return true;
      case "Enter":
        if (focus === "content") focusContent(opened?.surface.near());
        else activate();
        return true;
      case "Tab":
        stepFocus(event.shiftKey ? -1 : 1);
        return true;
      case "v": {
        if (!openPath || !viewMode) return true;
        const modes = modesFor(openPath);
        const next = modes[(modes.indexOf(viewMode) + 1) % modes.length]!;
        void openAt(openPath, { mode: next, focus: inContent });
        if (modes.length > 1) flash(tr("side.view", { label: labelOf(next, openPath) }));
        return true;
      }
      case "c":
        toggleChanged();
        return true;
      case "n":
        createFile(node);
        return true;
      case "R":
        if (node && !(node.status === "D" && !node.dir)) renameNode(node);
        return true;
      case "]":
        jumpChanged(1);
        return true;
      case "[":
        jumpChanged(-1);
        return true;
      case "b":
        base = base === "merge-base" ? "head" : "merge-base";
        void loadGit().then(() => {
          buildRows();
          render();
          if (openPath) void openAt(openPath);
          flash(git?.base === "merge-base" ? tr("side.comparing_with_the_point_where_this", { base: git.base_label }) : tr("side.comparing_with_head"));
        });
        return true;
      case "f":
        openFinder();
        return true;
      case "s":
        openSearch();
        return true;
      case "p":
        void togglePin();
        return true;
      case "W":
        void openWorktrees();
        return true;
      case "L":
        copyLine();
        return true;
      case "y":
      case "Y": {
        const path = focus === "content" ? openPath : rows[cursor]?.path;
        if (!path) return true;
        const value = key === "y" ? path : absolute(path);
        host.bridge.writeClipboard(value);
        flash(tr("side.copied_3", { value }));
        return true;
      }
      case "z":
        treeHidden = !treeHidden;
        if (treeHidden && openPath) focusContent();
        else {
          focus = "tree";
          shell.focus();
        }
        render();
        return true;
      case "Z":
        void zoomPane();
        return true;
      case "i":
        showIgnored = !showIgnored;
        void load(showIgnored ? tr("side.ignored_files_are_shown") : tr("side.ignored_files_are_hidden"));
        return true;
      case ".":
        showHidden = !showHidden;
        buildRows();
        render();
        return true;
      case "x":
        if (focus !== "tree" || changedOnly) return true;
        expanded.clear();
        buildRows();
        render();
        return true;
      case "r":
        void load(tr("side.refreshed"));
        return true;
      case "<":
        treeWidth = Math.max(140, treePane.offsetWidth - 30);
        treeSized = true;
        render();
        return true;
      case ">":
        treeWidth = Math.min(800, treePane.offsetWidth + 30);
        treeSized = true;
        render();
        return true;
      case "?":
        openHelp();
        return true;
    }
    return false;
  };

  shell.addEventListener("keydown", (event) => {
    if (event.target instanceof HTMLInputElement) return;
    const typing = (event.target instanceof HTMLTextAreaElement && !event.target.readOnly) || (event.target as HTMLElement).isContentEditable;
    if (typing && !(event.metaKey && event.code === "KeyF")) return;
    if (handleKey(event)) {
      event.preventDefault();
      event.stopPropagation();
    }
  });
  treePane.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    event.stopPropagation();
    contextMenu(event.clientX, event.clientY, [{ label: tr("side.new_file_2"), action: () => createFile(undefined) }]);
  });
  content.addEventListener(
    "scroll",
    (event) => {
      const element = event.target as Element;
      if (untouched || !shell.offsetParent || element !== (opened && viewMode !== "diff" ? opened.surface.scroller : content)) return;
      seenTop = element.scrollTop;
      window.clearTimeout(spotTimer);
      spotTimer = window.setTimeout(() => {
        if (shell.offsetParent && viewMode !== "diff") seenSpot = opened?.surface.spot() ?? null;
      }, SPOT_MS);
    },
    true,
  );
  for (const type of ["wheel", "mousedown", "keydown"]) shell.addEventListener(type, () => (untouched = false), { capture: true, passive: true });
  content.addEventListener("mousedown", () => {
    focus = "content";
    render();
  });
  pinBody.addEventListener("mousedown", () => {
    focus = "pin";
    render();
  });

  shell.addEventListener(
    "focus",
    (event) => {
      if (!shell.contains(event.relatedTarget as Element | null)) void load();
    },
    true,
  );

  let shownOnce = false;

  const pointAt = (path: string | null) => {
    const at = path === null ? -1 : rows.findIndex((row) => row.path === path);
    if (at >= 0) cursor = at;
    owedRow = at < 0 ? path : null;
  };

  async function goBack(from: SavedViewer): Promise<void> {
    if (from.pin) await pinFile(from.pin.path, from.pin.mode);
    if (openPath) return;
    if (from.path) await openAt(from.path, { mode: from.mode });
    if (disposed || openPath !== from.path || !returning) return;
    focus = from.focus;
    if (from.caret && opened) opened.surface.setCaret(from.caret, shell.contains(document.activeElement));
    if (focus === "content" && shell.contains(document.activeElement)) focusContent();
    render();
    seenSpot = from.spot ?? null;
    placeTop(from.top);
    if (from.find) (viewMode === "diff" && shownDiff !== null ? diffFinder() : finderNow())?.restore(from.find);
  }

  const saved = ctx.saved as SavedViewer | null;
  if (saved) {
    if (saved.undo) owedUndo = { path: saved.path!, undo: saved.undo };
    ({ changedOnly, showIgnored, showHidden, treeHidden, treeWidth, treeSized, base } = saved);
    for (const path of saved.expanded) expanded.add(path);
  }
  let returning = saved;
  const needsGit = saved?.mode === "diff" || saved?.pin?.mode === "diff";
  const early = saved && !needsGit ? goBack(saved) : null;
  void load().then(async () => {
    await (early ?? (saved && goBack(saved)));
    returning = null;
  });
  if (initial.file && !saved?.path) void revealFile(initial.file, { line: initial.line ?? null });

  return {
    element: shell,
    openFile(path, line) {
      returning = null;
      untouched = false;
      void revealFile(insideRoot(path), { line });
    },
    focus() {
      if (focus === "content") focusContent();
      else shell.focus();
    },
    shown(visible) {
      if (visible && shownOnce) void load();
      shownOnce = true;
    },
    handleKey(event) {
      untouched = false;
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || (event.target as HTMLElement).isContentEditable) return false;
      return handleKey(event);
    },
    find: () => find(),
    copySelection() {
      const active = document.activeElement;
      if (shell.contains(active) && focusedEditor()) return focusedEditor()!.selected() || null;
      if (active instanceof HTMLTextAreaElement && shell.contains(active)) return active.value.slice(active.selectionStart, active.selectionEnd) || null;
      const selection = getSelection();
      return selection && shell.contains(selection.anchorNode) ? selection.toString() || null : null;
    },
    layout() {
      if (isTight() !== tight) render();
      if (owedTop !== null) placeTop(owedTop);
      finderNow()?.settle();
    },
    save(): SavedViewer | null {
      if (returning) return returning;
      if (opened) keepDraft(opened);
      if (!openPath && !pin && expanded.size === 0 && !changedOnly && !showIgnored && !showHidden) return null;
      return {
        path: openPath,
        mode: viewMode,
        top: seenTop,
        spot: seenSpot,
        find: finderNow()?.save() ?? null,
        caret: opened?.surface.caret() ?? null,
        undo: opened ? opened.surface.undo() : owedUndo?.path === openPath ? owedUndo.undo : null,
        draft: opened?.draft ?? "",
        focus,
        cursor: rows[cursor]?.path ?? null,
        expanded: [...expanded],
        changedOnly,
        showIgnored,
        showHidden,
        treeHidden,
        treeWidth,
        treeSized,
        base,
        pin: pin && pin.root === root ? { path: pin.path, mode: pin.mode } : null,
      };
    },
    dispose() {
      shownFind?.dispose();
      leaveFile();
      unpin();
      window.clearTimeout(typedTimer);
      window.clearTimeout(spotTimer);
      disposed = true;
      shell.remove();
    },
  };
}
