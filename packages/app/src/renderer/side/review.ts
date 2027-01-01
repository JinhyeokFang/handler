import { formatTime, tr } from "@handler/shared/i18n";
import type { HostApi, InvocationContext, PluginView, PluginViewContext } from "../plugin-host.js";
import { basename, el, errorText, ext, freshCwd, keyName } from "../kit/call.js";
import { shareWriting } from "../kit/kept.js";
import { escapeHtml, isMarkdownPath, renderMarkdown } from "../kit/render.js";
import { sidePaneOf, workFolder, workPane } from "./follow.js";
import type { ChangesParams } from "./changes.js";
import { deliverToAgent } from "./deliver.js";

export type ReviewParams =
  | { mode: "folder"; root: string; target_pane: string | null; gate?: boolean; file?: string | null }
  | { mode: "reply"; target_pane: string | null; newest: boolean }
  | { mode: "terminal"; target_pane: string | null }
  | ChangesParams;

interface KeptComment extends ReviewComment {
  id: string;
}

interface ReviewComment {
  source: string;
  location: string | null;
  selection: string;
  comment: string;
}

interface SavedReview {
  at: string | null;
  text: string | null;
  top: number;
  showNotes: boolean;
  search: { query: string; hit: number | null } | null;
  composing: { selection: string; location: string | null; text: string; caret: [from: number, to: number] } | null;
}

interface Reply {
  index: number;
  timestamp: string | null;
  prompt: string;
  text: string;
}

function fenceFor(text: string): string {
  const runs = text.match(/`+/g) ?? [];
  return "`".repeat(Math.max(3, Math.max(0, ...runs.map((run) => run.length)) + 1));
}

export function formatReview(title: string, comments: ReviewComment[]): string {
  const sections = comments.map((item, index) => {
    const where = [item.source, item.location].filter(Boolean).join(" ");
    const heading = `## Annotation ${index + 1}${where ? ` (${where})` : ""}`;
    const selection = item.selection.replace(/^[\r\n]+|[\r\n]+$/g, "");
    const fence = fenceFor(selection);
    const quoted = !selection ? "" : selection.includes("\n") ? `Comment on:\n${fence}\n${selection}\n${fence}\n` : `Comment on: "${selection.trim()}"\n`;
    return `${heading}\n${quoted}> ${item.comment.trim().replaceAll("\r\n", "\n").replaceAll("\n", "\n> ")}`;
  });
  return `# Annotations on ${title}\n\n${sections.join("\n\n")}\n`;
}

function lineOf(source: string, selection: string): number | null {
  const firstLine = selection.split("\n").find((line) => line.trim())?.trim();
  if (!firstLine) return null;
  const lines = source.split("\n");
  for (let index = 0; index < lines.length; index += 1) if (lines[index]!.includes(firstLine)) return index + 1;
  const loose = firstLine.slice(0, 24);
  for (let index = 0; index < lines.length; index += 1) if (lines[index]!.includes(loose)) return index + 1;
  return null;
}

export function createReview(ctx: PluginViewContext): PluginView {
  const host = ctx.host;
  const params = ctx.params as ReviewParams;
  const root = el("div", "hx-root");
  root.tabIndex = 0;
  const header = el("div", "hx-header");
  const title = el("span", "hx-title");
  const subtitle = el("span", "hx-muted");
  const grow = el("span");
  grow.style.flex = "1";
  const commentButton = el("button", "hx-button", tr("review.comment_c"));
  const sendButton = el("button", "hx-button hx-primary", tr("review.send_e"));
  const approveButton = el("button", "hx-button hx-primary", tr("review.approve_a"));
  const closeButton = el("button", "hx-button", tr("review.close_q"));
  header.append(title, subtitle, grow, commentButton);
  if (params.mode === "folder" && params.gate) header.appendChild(approveButton);
  header.append(sendButton, closeButton);
  const body = el("div", "hx-body hx-annotate");
  const nav = el("div", "hx-list hx-annotate-nav");
  const content = el("div", "hx-markdown");
  const notes = el("div", "hx-side");
  body.append(nav, content, notes);
  const footer = el("div", "hx-footer");
  const hint = el("span");
  const status = el("span", "hx-status");
  footer.append(hint, el("span", "hx-grow"), status);
  root.append(header, body, footer);

  const comments: KeptComment[] = [];
  let documentTitle = "";
  let currentSource = "";
  let currentText = "";
  let currentPath: string | null = null;
  let files: string[] = [];
  let fileIndex = 0;
  let replies: Reply[] = [];
  let replyIndex = 0;
  let showNotes = true;
  let search: { input: HTMLInputElement; hits: HTMLElement[]; index: number } | null = null;
  let composing: { selection: string; location: string | null; textarea: HTMLTextAreaElement } | null = null;

  let unfinished = "";
  let loaded = false;
  let returning = ctx.saved as SavedReview | null;
  let seenTop = 0;
  let owedTop: number | null = null;

  const setStatus = (text: string) => {
    status.textContent = text;
  };

  const written = () => (composing ? composing.textarea.value : unfinished);
  const kept = shareWriting<KeptComment, string>(`review ${params.mode} ${params.mode === "folder" ? params.root : ""} ${params.target_pane ?? ""}`, {
    rows: () => comments,
    draft: () => (written().trim() ? written() : null),
    adopt(rows) {
      comments.splice(0, comments.length, ...rows);
      if (loaded && !composing) renderNotes();
    },
    older(value) {
      const { comments: rows = [], unfinished: text } = value as { comments?: ReviewComment[]; unfinished?: string };
      return { rows: rows.map((row) => ({ ...row, id: JSON.stringify(row) })), open: (text ? { older: text } : {}) as Record<string, string> };
    },
  });
  unfinished = kept.takeDraft(returning?.composing?.text) ?? "";

  const close = () => {
    if (comments.length > 0) host.notify(tr("review.your_unsent_comments_were_kept"), tr("review.comment_is_still_here_when_you", { count: comments.length }));
    ctx.close();
  };

  const renderNotes = () => {
    notes.replaceChildren();
    notes.classList.toggle("hx-side-empty", comments.length === 0 && !composing);
    const head = el("div", "hx-header hx-muted", tr("review.comment", { count: comments.length }));
    notes.appendChild(head);
    const scroll = el("div", "hx-list");
    if (composing) {
      const section = el("div", "hx-section");
      if (composing.selection) section.appendChild(el("pre", "hx-quote", composing.selection));
      section.append(composing.textarea, el("div", "hx-dim", tr("review.s_to_save_esc_to_cancel")));
      scroll.appendChild(section);
    }
    comments.forEach((item, index) => {
      const section = el("div", "hx-section");
      section.appendChild(el("div", "hx-muted", `${index + 1}. ${[item.source, item.location].filter(Boolean).join(" ")}`));
      if (item.selection) section.appendChild(el("pre", "hx-quote", item.selection));
      const text = el("div", undefined, item.comment);
      text.style.whiteSpace = "pre-wrap";
      const remove = el("button", "hx-button", tr("review.delete"));
      remove.addEventListener("click", () => {
        comments.splice(comments.indexOf(item), 1);
        renderNotes();
      });
      section.append(text, remove);
      scroll.appendChild(section);
    });
    notes.appendChild(scroll);
    kept.hold();
  };

  const showMarkdown = (text: string) => {
    currentSource = text;
    content.className = "hx-markdown";
    content.innerHTML = renderMarkdown(text);
    if (search) runSearch(search.input.value);
  };

  const showPlain = (text: string) => {
    currentSource = text;
    content.className = "hx-markdown";
    content.innerHTML = `<pre class="hx-code"><code>${escapeHtml(text)}</code></pre>`;
  };

  const renderNav = () => {
    nav.replaceChildren();
    if (params.mode === "folder") {
      files.forEach((file, index) => {
        const row = el("div", `hx-row${index === fileIndex ? " hx-selected" : ""}`, file);
        row.title = file;
        row.addEventListener("mousedown", () => void openFile(index));
        nav.appendChild(row);
      });
      if (files.length === 0) nav.appendChild(el("div", "hx-empty", tr("review.no_markdown_files")));
    } else if (params.mode === "reply") {
      replies.forEach((reply, index) => {
        const row = el("div", `hx-row${index === replyIndex ? " hx-selected" : ""}`);
        row.append(el("span", "hx-main", reply.text.split("\n").find((line) => line.trim()) ?? ""), el("span", "hx-meta", reply.timestamp ? formatTime(new Date(reply.timestamp)) : ""));
        row.title = reply.prompt;
        row.addEventListener("mousedown", () => openReply(index));
        nav.appendChild(row);
      });
    } else nav.style.display = "none";
    (nav.children[params.mode === "folder" ? fileIndex : replyIndex] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
  };

  const openFile = async (index: number) => {
    fileIndex = index;
    const relative = files[index];
    if (!relative || params.mode !== "folder") return;
    currentPath = relative;
    renderNav();
    try {
      const file = await ext<{ text: string; binary: boolean }>(host, "ext.fs.read", { path: `${params.root}/${relative}` });
      showMarkdown(file.text);
      subtitle.textContent = relative;
    } catch (error) {
      content.textContent = errorText(error);
    }
  };

  const openReply = (index: number) => {
    replyIndex = index;
    const reply = replies[index];
    renderNav();
    if (!reply) return;
    currentPath = `reply ${replies.length - index}`;
    subtitle.textContent = reply.prompt.slice(0, 120);
    showMarkdown(reply.text);
  };

  const selectionText = (): string => window.getSelection()?.toString() ?? "";

  const startComment = () => {
    if (composing) return;
    unfinished ||= kept.takeDraft() ?? "";
    const selection = selectionText();
    const line = selection ? lineOf(currentSource, selection) : null;
    compose(selection, line !== null ? `line ${line}` : null, unfinished).focus();
  };

  const compose = (selection: string, location: string | null, text: string): HTMLTextAreaElement => {
    const textarea = el("textarea", "hx-textarea");
    textarea.dataset.carried = "";
    textarea.value = text;
    textarea.addEventListener("input", kept.hold);
    textarea.addEventListener("keydown", (event) => {
      const name = keyName(event);
      if (name === "ctrl+s" || name === "cmd+s" || name === "cmd+enter") {
        event.preventDefault();
        event.stopPropagation();
        saveComment();
      } else if (name === "esc") {
        event.preventDefault();
        event.stopPropagation();
        unfinished = textarea.value.trim() ? textarea.value : "";
        composing = null;
        renderNotes();
        root.focus();
        if (unfinished) setStatus(tr("review.your_draft_was_kept_c_to"));
      }
    });
    composing = { selection, location, textarea };
    renderNotes();
    return textarea;
  };

  function saveComment() {
    if (!composing) return;
    const comment = composing.textarea.value.trim();
    if (!comment) {
      setStatus(tr("review.enter_some_text_then_save"));
      return;
    }
    const source = params.mode === "folder" ? (currentPath ?? "") : "";
    comments.push({ id: crypto.randomUUID(), source, location: composing.location, selection: composing.selection, comment });
    composing = null;
    unfinished = "";
    renderNotes();
    root.focus();
  }

  const reviewTitle = () => (params.mode === "folder" ? (currentPath ?? documentTitle) : documentTitle);

  const send = async (approve: boolean, closeAfter: boolean) => {
    const sent = [...comments];
    let text: string;
    if (approve) text = comments.length > 0 ? `The user approved.\n\nNon-blocking notes:\n\n${formatReview(reviewTitle(), comments)}` : "The user approved.";
    else {
      if (comments.length === 0) {
        setStatus(tr("review.add_at_least_one_comment_then"));
        return;
      }
      text = formatReview(reviewTitle(), comments);
    }
    const failed = await deliverToAgent(host, params.target_pane, text, "send");
    if (failed) {
      setStatus(failed);
      return;
    }
    for (const item of sent) if (comments.includes(item)) comments.splice(comments.indexOf(item), 1);
    renderNotes();
    kept.flush();
    setStatus(approve ? tr("review.approval_sent") : tr("review.comments_sent"));
    if (closeAfter) ctx.close();
  };

  const load = async () => {
    try {
      if (params.mode === "folder") {
        documentTitle = basename(params.root);
        title.textContent = documentTitle;
        const tree = await ext<{ files: string[] }>(host, "ext.fs.tree", { root: params.root });
        files = tree.files.filter(isMarkdownPath).sort((a, b) => a.localeCompare(b));
        if (params.file && !files.includes(params.file)) files.unshift(params.file);
        const wanted = returning?.at && files.includes(returning.at) ? returning.at : params.file;
        renderNav();
        if (files.length > 0) await openFile(Math.max(0, wanted ? files.indexOf(wanted) : 0));
        else content.replaceChildren(el("div", "hx-empty", tr("review.this_folder_has_no_markdown_files")));
      } else if (params.mode === "reply") {
        documentTitle = "agent reply";
        title.textContent = tr("review.claudes_answers");
        const result = await ext<{ replies: Reply[] }>(host, "ext.agent.replies", { pane_id: params.target_pane, limit: 30 });
        replies = result.replies;
        if (replies.length === 0) content.replaceChildren(el("div", "hx-empty", tr("review.claude_hasnt_answered_yet")));
        else {
          if (params.newest) nav.style.display = "none";
          openReply(Math.max(0, returning?.at ? replies.findIndex((reply) => reply.timestamp === returning!.at) : 0));
        }
      } else if (params.mode === "terminal") {
        documentTitle = "terminal output";
        title.textContent = tr("review.terminal_output");
        const result = returning ? null : await host.bridge.request("pane.read", { pane_id: params.target_pane, source: "recent", lines: 200, format: "text" });
        currentText = returning?.text ?? (result as { read?: { text?: string } } | null)?.read?.text ?? "";
        renderNav();
        showPlain(currentText);
      }
    } catch (error) {
      content.replaceChildren(el("div", "hx-empty", errorText(error)));
    }
    hint.textContent =
      params.mode === "reply" ? tr("review.c_to_comment_s_to_send") : params.mode === "folder" && params.gate ? tr("review.c_to_comment_a_to_approve") : tr("review.c_to_comment_e_to_send");
    loaded = true;
    renderNotes();
    if (returning) goBack(returning);
    returning = null;
  };

  const here = () => (params.mode === "folder" ? currentPath : params.mode === "reply" ? (replies[replyIndex]?.timestamp ?? null) : null);

  const placeTop = (top: number) => {
    seenTop = top;
    owedTop = content.offsetParent ? null : top;
    if (owedTop === null) content.scrollTop = top;
  };
  content.addEventListener("scroll", () => {
    if (content.offsetParent) seenTop = content.scrollTop;
  });

  const drawNotes = () => {
    notes.style.display = showNotes ? "" : "none";
  };

  const goBack = (from: SavedReview) => {
    ({ showNotes } = from);
    drawNotes();
    if (from.search) {
      addSearch(from.search.query);
      if (from.search.hit !== null) {
        runSearch(from.search.query);
        showHit(from.search.hit);
      }
    }
    if (from.composing) {
      const textarea = compose(from.composing.selection, from.composing.location, unfinished || from.composing.text);
      textarea.setSelectionRange(...from.composing.caret);
      if (root.contains(document.activeElement)) textarea.focus();
    }
    if (from.at === here()) placeTop(from.top);
  };

  const clearSearch = () => {
    for (const mark of content.querySelectorAll("mark.hx-hit")) mark.replaceWith(document.createTextNode(mark.textContent ?? ""));
    content.normalize();
  };

  const runSearch = (query: string) => {
    clearSearch();
    if (!search) return;
    search.hits = [];
    search.index = 0;
    if (!query) return;
    const needle = query.toLowerCase();
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    for (const node of nodes) {
      const text = node.data;
      const lower = text.toLowerCase();
      let at = lower.indexOf(needle);
      if (at < 0) continue;
      const parts = document.createDocumentFragment();
      let last = 0;
      while (at >= 0) {
        parts.append(text.slice(last, at));
        const mark = document.createElement("mark");
        mark.className = "hx-hit";
        mark.textContent = text.slice(at, at + needle.length);
        parts.append(mark);
        search.hits.push(mark);
        last = at + needle.length;
        at = lower.indexOf(needle, last);
      }
      parts.append(text.slice(last));
      node.replaceWith(parts);
    }
    showHit(0);
  };

  const showHit = (index: number) => {
    if (!search || search.hits.length === 0) {
      setStatus(search?.input.value ? tr("review.no_results") : "");
      return;
    }
    search.index = (index + search.hits.length) % search.hits.length;
    search.hits.forEach((hit, position) => hit.classList.toggle("hx-hit-current", position === search!.index));
    search.hits[search.index]!.scrollIntoView({ block: "center" });
    setStatus(`${search.index + 1}/${search.hits.length}`);
  };

  const addSearch = (query: string): HTMLInputElement => {
    const input = el("input", "hx-input hx-search-box");
    input.dataset.carried = "";
    input.value = query;
    input.placeholder = tr("review.find");
    input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter") {
        runSearch(input.value);
        root.focus();
      } else if (event.key === "Escape") {
        input.remove();
        clearSearch();
        search = null;
        setStatus("");
        root.focus();
      }
    });
    search?.input.remove();
    search = { input, hits: [], index: 0 };
    footer.insertBefore(input, status);
    return input;
  };

  const handleKey = (event: KeyboardEvent): boolean => {
    if (composing) return false;
    switch (event.key) {
      case "q":
      case "Escape":
        if (event.key === "Escape" && search) {
          search.input.remove();
          clearSearch();
          search = null;
          setStatus("");
          return true;
        }
        close();
        return true;
      case "/":
        addSearch("").focus();
        return true;
      case "n":
      case "N":
        if (!search || search.hits.length === 0) return false;
        showHit(search.index + (event.key === "n" ? 1 : -1));
        return true;
      case "z":
        showNotes = !showNotes;
        drawNotes();
        return true;
      case "c":
        startComment();
        return true;
      case "E":
        void send(false, false);
        return true;
      case "S":
        if (params.mode === "reply") void send(false, true);
        return params.mode === "reply";
      case "A":
        if (params.mode === "folder" && params.gate) void send(true, true);
        return params.mode === "folder" && params.gate === true;
      case "j":
      case "ArrowDown":
        if (params.mode === "folder" && fileIndex + 1 < files.length) void openFile(fileIndex + 1);
        else if (params.mode === "reply" && replyIndex + 1 < replies.length) openReply(replyIndex + 1);
        else return false;
        return true;
      case "k":
      case "ArrowUp":
        if (params.mode === "folder" && fileIndex > 0) void openFile(fileIndex - 1);
        else if (params.mode === "reply" && replyIndex > 0) openReply(replyIndex - 1);
        else return false;
        return true;
    }
    return false;
  };

  root.addEventListener("keydown", (event) => {
    if (handleKey(event)) {
      event.preventDefault();
      event.stopPropagation();
    }
  });
  commentButton.addEventListener("mousedown", (event) => {
    event.preventDefault();
    startComment();
  });
  sendButton.addEventListener("click", () => void send(false, params.mode === "reply"));
  approveButton.addEventListener("click", () => void send(true, true));
  closeButton.addEventListener("click", close);
  void load();

  return {
    element: root,
    focus() {
      if (composing) composing.textarea.focus();
      else root.focus();
    },
    handleKey(event) {
      if (event.target instanceof HTMLTextAreaElement) return false;
      return handleKey(event);
    },
    layout() {
      if (owedTop !== null) placeTop(owedTop);
    },
    save(): SavedReview | null {
      if (returning) return returning;
      kept.flush();
      if (!loaded) return null;
      return {
        at: here(),
        text: params.mode === "terminal" ? currentText : null,
        top: seenTop,
        showNotes,
        search: search && { query: search.input.value, hit: search.hits.length > 0 ? search.index : null },
        composing: composing && { selection: composing.selection, location: composing.location, text: composing.textarea.value, caret: [composing.textarea.selectionStart, composing.textarea.selectionEnd] },
      };
    },
    dispose() {
      kept.dispose();
      root.remove();
    },
  };
}

export async function openReview(context: InvocationContext, host: HostApi, params: ReviewParams): Promise<void> {
  const snapshot = host.snapshot();
  const side = sidePaneOf(snapshot, context.tab_id);
  const target = side && params.target_pane === side.pane_id ? (workPane(snapshot, context.tab_id)?.pane_id ?? null) : params.target_pane;
  await host.bridge.request("side.open", { ...(context.tab_id ? { tab_id: context.tab_id } : {}), view: "review", review: { ...params, target_pane: target }, focus: true });
}

export async function folderOf(context: InvocationContext, host: HostApi): Promise<string> {
  const snapshot = host.snapshot();
  const side = sidePaneOf(snapshot, context.tab_id);
  if (side && side.pane_id === context.focused_pane_id) return snapshot?.tabs.find((tab) => tab.tab_id === context.tab_id)?.side?.folder ?? workFolder(snapshot, context.tab_id) ?? "/";
  return (await freshCwd(host, context)) ?? "/";
}
