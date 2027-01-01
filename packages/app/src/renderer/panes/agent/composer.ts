import { tr } from "@handler/shared/i18n";
import type { AgentUiFile, AgentUiImage, AgentUiQueued } from "@handler/shared";
import { on, patch } from "../../patch.js";
import { icon } from "./icons.js";
import { quoted, splitQuote } from "@handler/shared/quote";
import { ago } from "../../dashboard-model.js";
import { VimController } from "./vim.js";
import { EMOJI, emojiMatches } from "./emoji.js";
import { assemble, isJamo } from "./hangul.js";
import { el, fileIcon, fileName } from "./view.js";

export interface SlashCommandInfo {
  name: string;
  description: string;
  argumentHint: string;
  aliases?: string[];
}

export interface ComposerHost {
  send(text: string, images: AgentUiImage[], priority?: "now" | "force"): void;
  files(query: string): Promise<AgentUiFile[]>;
  commands(): SlashCommandInfo[];
  unqueue(uuid?: string): Promise<{ texts: string[]; images: AgentUiImage[] }>;
  queued(): AgentUiQueued[];
  key(event: KeyboardEvent): boolean;
  busy(): boolean;
  interrupt(): void;
  suggestion(): string | null;
  placeholder(): string;
  sendQueuedNow(): void;
  pathForFile(file: File): string | Promise<string>;
  pickFiles(): Promise<string[]>;
  readImage(path: string): Promise<AgentUiImage | null>;
  takesImages(): boolean;
  refuseImages(): void;
  savePaste(text: string): Promise<string>;
  addTodo(text: string): void;
  snippets(): { name: string; text: string }[];
  refreshSnippets(): void;
  keep(draft: ComposerDraft | null): void;
  typing(value: boolean): void;
}

export interface KeptImage extends AgentUiImage {
  file?: string;
}

interface Attachment extends KeptImage {
  name: string;
  url: string;
}

export interface ComposerDraft {
  text: string;
  start: number;
  end: number;
  attachments: Attachment[];
  files: string[];
  stash: string | null;
  reply?: string | null;
  unsent?: Unsent[];
}

interface Unsent {
  id: string;
  text: string;
  images: KeptImage[];
  lost?: number;
  reason?: string;
}

interface Completion {
  kind: "slash" | "file" | "emoji";
  start: number;
  end: number;
  entries: { label: string; detail: string; insert: string; fill?: boolean }[];
  index: number;
}

const mention = (path: string) => (/\s/.test(path) ? `@"${path}"` : `@${path}`);
const KEEP_AFTER_MS = 400;
const hugePaste = (text: string) => text.length > 50_000;

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

function readImage(file: File): Promise<Attachment | null> {
  if (!IMAGE_TYPES.has(file.type)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result ?? "");
      const comma = url.indexOf(",");
      resolve({ media_type: file.type, data: url.slice(comma + 1), name: file.name || "image", url });
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

function joined(earlier: ComposerDraft, later: ComposerDraft | null): ComposerDraft {
  if (!later) return earlier;
  const before = earlier.text && later.text ? `${earlier.text.replace(/\n$/, "")}\n` : earlier.text;
  const stashes = [earlier.stash, later.stash].filter((text) => text !== null);
  return {
    text: before + later.text,
    start: before.length + later.start,
    end: before.length + later.end,
    attachments: [...earlier.attachments, ...later.attachments],
    files: [...new Set([...earlier.files, ...later.files])],
    stash: stashes.length ? stashes.join("\n") : null,
    reply: later.reply ?? earlier.reply,
    unsent: [...(earlier.unsent ?? []), ...(later.unsent ?? [])],
  };
}

function fuzzyScore(query: string, text: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (t.startsWith(q)) return 100 - t.length / 100;
  const at = t.indexOf(q);
  if (at >= 0) return 50 - at;
  let i = 0;
  for (const ch of t) if (ch === q[i]) i += 1;
  return i === q.length ? 10 : -1;
}

function commandEnter(event: KeyboardEvent): boolean {
  return (event.key === "Enter" || event.code === "Enter" || event.code === "NumpadEnter") && event.metaKey && !event.shiftKey && !event.ctrlKey && !event.altKey;
}

export class Composer {
  readonly element = el("div", "ag-composer");
  readonly textarea = el("textarea", "ag-input");
  readonly queue = el("div", "ag-queue");
  private replyBox = el("div", "ag-reply");
  private reply: string | null = null;
  private attachmentsBox = el("div", "ag-attachments");
  private completionBox = el("div", "ag-completion");
  private modeLabel = el("div", "ag-mode-hint");
  private sendButton = el("button", "ag-send");
  private attachments: Attachment[] = [];
  private files: string[] = [];
  private attachButton = el("button", "ag-attach") as HTMLButtonElement;
  private forceButton = el("button", "ag-force") as HTMLButtonElement;
  private history: string[] = [];
  private historyIndex = -1;
  private historyDraft = "";
  private recalled = "";
  private completion: Completion | null = null;
  private fileTimer = 0;
  private fileQuery = 0;
  private stash: string | null = null;
  private sent: { text: string; draft: ComposerDraft } | null = null;
  private composing = false;
  private typed: { at: number; jamo: string } | null = null;
  private waiting: ComposerDraft | null = null;
  private unsent: Unsent[] = [];
  private queued: AgentUiQueued[] = [];
  private keepTimer = 0;
  private forceTimer = 0;
  private buttonState = "";
  vim: VimController | null = null;

  constructor(private host: ComposerHost) {
    this.textarea.rows = 1;
    this.textarea.spellcheck = false;
    this.textarea.placeholder = host.placeholder();
    const row = el("div", "ag-input-row");
    this.sendButton.type = "button";
    this.sendButton.addEventListener("mousedown", (event) => event.preventDefault());
    this.sendButton.addEventListener("click", () => {
      if (this.showsStop()) this.host.interrupt();
      else this.submit();
    });
    this.attachButton.type = "button";
    this.attachButton.title = tr("chat.attach_a_file");
    this.attachButton.appendChild(icon("clip"));
    this.attachButton.addEventListener("mousedown", (event) => event.preventDefault());
    this.attachButton.addEventListener("click", () => void this.pick());
    this.forceButton.type = "button";
    this.forceButton.title = tr("chat.stop_and_send_now_enter");
    this.forceButton.appendChild(icon("bolt"));
    this.forceButton.addEventListener("mousedown", (event) => event.preventDefault());
    this.forceButton.addEventListener("click", () => this.submit("force"));
    row.append(this.attachButton, this.textarea, this.forceButton, this.sendButton);
    this.refreshButton();
    this.replyBox.hidden = true;
    this.element.append(this.completionBox, this.replyBox, this.attachmentsBox, this.modeLabel, row);
    this.completionBox.hidden = true;
    let width = 0;
    new ResizeObserver(() => {
      if (this.textarea.offsetWidth === width) return;
      width = this.textarea.offsetWidth;
      this.autosize();
    }).observe(this.textarea);
    this.textarea.addEventListener("compositionstart", () => {
      this.composing = true;
    });
    this.textarea.addEventListener("compositionend", () => {
      this.composing = false;
      window.setTimeout(() => {
        if (!this.composing) this.joinWaiting();
        this.onInput();
      }, 0);
    });
    this.textarea.addEventListener("input", (event) => {
      this.host.typing(this.writing());
      if (this.composing || (event as InputEvent).isComposing) {
        this.sendButton.disabled = false;
        this.buttonState = "";
        return;
      }
      this.onInput();
    });
    this.textarea.addEventListener("focus", () => this.endTyped());
    this.textarea.addEventListener("keydown", (event) => this.onKeyDown(event));
    this.textarea.addEventListener("paste", (event) => void this.onPaste(event));
    this.textarea.addEventListener("blur", () => {
      this.composing = false;
      window.setTimeout(() => this.closeCompletion(), 150);
    });
  }

  acceptDrops(area: HTMLElement): void {
    const mark = `application/x-handler-${crypto.randomUUID()}`;
    const own = (event: DragEvent) => !!event.dataTransfer?.types.includes(mark);
    area.addEventListener("dragstart", (event) => event.dataTransfer?.setData(mark, "1"));
    area.addEventListener("dragover", (event) => {
      if (own(event) || !event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      this.element.classList.add("dragging");
    });
    area.addEventListener("dragleave", (event) => {
      if (!area.contains(event.relatedTarget as Node | null)) this.element.classList.remove("dragging");
    });
    area.addEventListener("drop", (event) => {
      if (!own(event)) void this.onDrop(event);
    });
  }

  enableVim(on: boolean): void {
    if (!on) {
      this.vim = null;
      this.element.classList.remove("vim-normal");
      this.onInput();
      return;
    }
    this.vim = new VimController({
      textarea: this.textarea,
      setMode: (mode) => {
        this.element.classList.toggle("vim-normal", mode === "normal");
        this.onInput();
      },
      changed: () => this.onInput(),
      submit: () => this.submit(),
    });
    this.onInput();
  }

  get historyEntries(): string[] {
    return this.history;
  }

  setHistory(texts: string[]): void {
    this.history = texts.filter((t) => t.trim()).slice(-200);
    this.historyIndex = -1;
  }

  setPlaceholder(text: string | null): void {
    const next = text ?? (this.stash !== null ? tr("chat.draft_stashed_s_to_restore") : this.host.placeholder());
    if (this.textarea.placeholder === next) return;
    this.textarea.placeholder = next;
  }

  focusInstead: () => boolean = () => false;

  focus(): void {
    if (this.focusInstead()) return;
    this.textarea.focus();
  }

  get assembling(): boolean {
    return this.typed !== null;
  }

  typeJamo(key: string): boolean {
    if (!isJamo(key)) return false;
    if (!this.typed) {
      const { selectionStart: at, selectionEnd: end } = this.textarea;
      this.textarea.setRangeText("", at, end, "end");
      this.typed = { at, jamo: "" };
      this.element.classList.add("typing");
    }
    this.putTyped(this.typed, this.typed.jamo + key);
    return true;
  }

  press(event: KeyboardEvent): boolean {
    const typed = this.typed;
    if (typed && event.key === "Backspace" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const { length } = assemble(typed.jamo);
      this.putTyped(typed, typed.jamo.slice(0, -1));
      if (assemble(typed.jamo).length < length) this.focus();
      return true;
    }
    this.focus();
    this.onKeyDown(event);
    return event.defaultPrevented;
  }

  private putTyped(typed: { at: number; jamo: string }, jamo: string): void {
    this.textarea.setRangeText(assemble(jamo), typed.at, typed.at + assemble(typed.jamo).length, "end");
    typed.jamo = jamo;
    this.onInput();
  }

  private endTyped(): void {
    this.typed = null;
    this.element.classList.remove("typing");
  }

  setLocked(locked: boolean): void {
    if (this.element.inert !== locked) this.element.inert = locked;
  }

  get value(): string {
    return this.textarea.value;
  }

  writing(): boolean {
    return !!this.value.trim() || this.attachments.length > 0 || this.files.length > 0;
  }

  save(): ComposerDraft | null {
    const now = this.current();
    return this.waiting ? joined(this.waiting, now) : now;
  }

  join(earlier: ComposerDraft): void {
    this.waiting = this.waiting ? joined(earlier, this.waiting) : earlier;
    if (!this.composing) this.joinWaiting();
  }

  private joinWaiting(): void {
    if (this.waiting) this.restore(this.save());
  }

  private current(): ComposerDraft | null {
    const { value, selectionStart, selectionEnd } = this.textarea;
    if (!value && !this.attachments.length && !this.files.length && this.stash === null && this.reply === null && !this.unsent.length) return null;
    return { text: value, start: selectionStart, end: selectionEnd, attachments: this.attachments, files: this.files, stash: this.stash, reply: this.reply, unsent: this.unsent };
  }

  restore(draft: ComposerDraft | null): void {
    this.endTyped();
    this.waiting = null;
    this.attachments = draft?.attachments ?? [];
    this.files = draft?.files ?? [];
    this.stash = draft?.stash ?? null;
    this.unsent = draft?.unsent ?? [];
    this.setReply(draft?.reply ?? null);
    this.renderQueue(this.queued);
    this.textarea.value = draft?.text ?? "";
    this.textarea.setSelectionRange(draft?.start ?? 0, draft?.end ?? 0);
    this.renderAttachments();
    this.setPlaceholder(null);
    this.onInput();
    this.closeCompletion();
  }

  takeBack(text: string): boolean {
    const sent = this.sent;
    if (!sent || sent.text.trim() !== text.trim() || this.textarea.value || this.attachments.length || this.files.length) return false;
    this.sent = null;
    this.restore({ ...sent.draft, stash: this.stash, unsent: this.unsent });
    this.textarea.focus();
    return true;
  }

  keepUnsent(text: string, images: AgentUiImage[], reason: string): void {
    this.unsent.push({ id: crypto.randomUUID(), text, images, reason });
    this.renderQueue(this.queued);
    this.keepSoon();
  }

  private dropUnsent(item: Unsent): void {
    this.unsent = this.unsent.filter((each) => each !== item);
    this.renderQueue(this.queued);
    this.keepSoon();
  }

  reuse(text: string): void {
    const { quote, text: said } = splitQuote(text);
    if (quote && this.reply === null) this.setReply(quote);
    this.setText(said, "append");
    this.textarea.focus();
  }

  replyTo(text: string): void {
    this.setReply(text);
    this.textarea.focus();
  }

  private setReply(text: string | null): void {
    this.reply = text;
    this.replyBox.hidden = text === null;
    this.replyBox.replaceChildren();
    this.keepSoon();
    if (text === null) return;
    const remove = el("button", "ag-attachment-remove", "×");
    remove.type = "button";
    remove.title = tr("chat.cancel_reply");
    remove.addEventListener("mousedown", (event) => event.preventDefault());
    remove.addEventListener("click", () => this.setReply(null));
    this.replyBox.append(icon("reply"), el("div", "ag-reply-text", text.trim()), remove);
  }

  setText(text: string, mode: "replace" | "append" = "replace"): void {
    this.commitComposition();
    this.textarea.value = mode === "append" && this.textarea.value ? `${this.textarea.value}${this.textarea.value.endsWith("\n") ? "" : "\n"}${text}` : text;
    this.textarea.selectionStart = this.textarea.selectionEnd = this.textarea.value.length;
    this.onInput();
  }

  insertText(text: string): void {
    this.commitComposition();
    const start = this.textarea.selectionStart;
    const end = this.textarea.selectionEnd;
    this.textarea.setRangeText(text, start, end, "end");
    this.onInput();
  }

  clear(): void {
    this.endTyped();
    this.textarea.value = "";
    this.attachments = [];
    this.files = [];
    this.setReply(null);
    this.renderAttachments();
    this.onInput();
    window.clearTimeout(this.keepTimer);
    this.host.keep(this.save());
  }

  private keepSoon(): void {
    this.host.typing(this.writing());
    window.clearTimeout(this.keepTimer);
    this.keepTimer = window.setTimeout(() => this.host.keep(this.save()), KEEP_AFTER_MS);
  }

  private takeQueued(uuid?: string): void {
    void this.host.unqueue(uuid).then((taken) => this.takeIn(taken));
  }

  private takeIn({ texts, images }: { texts: string[]; images: AgentUiImage[] }): void {
    if (texts.length) this.setText(texts.join("\n"), "append");
    for (const image of images) this.attachments.push({ ...image, name: "image", url: `data:${image.media_type};base64,${image.data}` });
    if (images.length) this.renderAttachments();
    this.refreshButton();
    this.textarea.focus();
  }

  private dropQueued(uuid: string): void {
    void this.host.unqueue(uuid).then((taken) => {
      if (taken.texts.length > 1) this.takeIn(taken);
    });
  }

  private queueButton(name: string, title: string, run: () => void): HTMLButtonElement {
    const button = el("button", "ag-queued-act");
    button.type = "button";
    button.title = title;
    button.setAttribute("aria-label", title);
    button.append(icon(name));
    on(button, "mousedown", (event) => event.preventDefault());
    on(button, "click", run);
    return button;
  }

  renderQueue(queued: AgentUiQueued[]): void {
    this.queued = queued;
    const rows: HTMLElement[] = [];
    for (const item of this.unsent) {
      const row = el("div", "ag-queued ag-unsent");
      row.dataset.key = item.id;
      const again = el("button", "ag-queued-now", tr("chat.send_again"));
      again.type = "button";
      on(again, "mousedown", (event) => event.preventDefault());
      on(again, "click", () => {
        this.dropUnsent(item);
        this.host.send(item.text, item.images.map(({ media_type, data }) => ({ media_type, data })));
      });
      row.append(icon("warning"), el("span", "ag-unsent-label", tr("chat.not_sent")), el("span", "ag-queued-text", splitQuote(item.text).text || tr("chat.image", { count: item.images.length })), ...(item.reason ? [el("span", "ag-unsent-why", item.reason)] : []), again, this.queueButton("x", tr("chat.delete"), () => this.dropUnsent(item)));
      rows.push(row);
    }
    for (const item of queued) {
      const row = el("div", "ag-queued");
      row.dataset.key = item.uuid;
      const now = el("button", "ag-queued-now") as HTMLButtonElement;
      now.type = "button";
      now.title = tr("chat.stop_and_send_the_waiting_message");
      now.append(icon("bolt"), document.createTextNode(tr("chat.send_now_enter")));
      on(now, "mousedown", (event) => event.preventDefault());
      on(now, "click", () => this.host.sendQueuedNow());
      row.append(icon("clock"), el("span", "ag-queued-text", splitQuote(item.text).text));
      if (item.images) {
        const chip = el("span", "ag-chip");
        chip.append(icon("image"), document.createTextNode(`${item.images}`));
        row.appendChild(chip);
      }
      row.append(now, this.queueButton("pencil", tr("chat.move_to_the_input_box_to"), () => this.takeQueued(item.uuid)), this.queueButton("x", tr("chat.remove_without_sending"), () => this.dropQueued(item.uuid)));
      rows.push(row);
    }
    if (queued.length) rows.push(el("div", "ag-hint", queued.length > 1 ? tr("chat.read_after_the_current_step_to") : tr("chat.read_after_the_current_step_to_2")));
    patch(this.queue, rows);
  }

  private autosize(): void {
    if (this.composing || this.textarea.offsetParent === null) return;
    if (!this.textarea.value) {
      this.textarea.style.height = "";
      return;
    }
    const before = this.textarea.style.height;
    this.textarea.style.height = "auto";
    const next = `${Math.min(this.textarea.scrollHeight, Math.max(80, window.innerHeight * 0.4))}px`;
    this.textarea.style.height = next === before ? before : next;
  }

  private showsStop(): boolean {
    return this.host.busy() && !this.textarea.value.trim() && !this.attachments.length && !this.files.length;
  }

  refreshButton(): void {
    if (this.composing) return;
    const stop = this.showsStop();
    const empty = !this.textarea.value.trim() && !this.attachments.length && !this.files.length;
    const key = `${stop}|${empty}|${this.host.busy()}`;
    if (key === this.buttonState) return;
    this.buttonState = key;
    this.sendButton.replaceChildren(icon(stop ? "stop" : "send"));
    this.sendButton.classList.toggle("stop", stop);
    this.sendButton.disabled = !stop && empty;
    this.sendButton.title = stop ? tr("chat.stop_esc") : this.host.busy() ? tr("chat.send_to_be_read_after_the") : tr("chat.send_enter");
    this.forceButton.hidden = !this.host.busy() || empty;
  }

  private onInput(): void {
    this.keepSoon();
    this.autosize();
    this.refreshButton();
    const bash = this.textarea.value.startsWith("!");
    this.element.classList.toggle("bash-mode", bash);
    const vimLabel = this.vim ? (this.vim.mode === "normal" ? "-- NORMAL --" : "-- INSERT --") : "";
    this.modeLabel.textContent = [bash ? tr("chat.runs_the_bash_command_right_away") : "", vimLabel].filter(Boolean).join("  ");
    this.updateCompletion();
  }

  private updateCompletion(): void {
    const value = this.textarea.value;
    const caret = this.textarea.selectionStart;
    if (value.startsWith("/") && !/\s/.test(value.slice(0, caret))) {
      const query = value.slice(1, caret);
      if (caret === 1) this.host.refreshSnippets();
      const commands = this.host
        .commands()
        .map((c) => ({ c, score: Math.max(fuzzyScore(query, c.name), ...(c.aliases ?? []).map((a) => fuzzyScore(query, a) - 1)) }))
        .filter((x) => x.score >= 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 12)
        .map(({ c }) => ({ label: `/${c.name}${c.argumentHint ? ` ${c.argumentHint}` : ""}`, detail: c.description, insert: `/${c.name} ` }));
      const snippets = this.host
        .snippets()
        .map((snippet) => ({ snippet, score: fuzzyScore(query, snippet.name) }))
        .filter((x) => x.score >= 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 8)
        .map(({ snippet }) => ({ label: `/${snippet.name}`, detail: tr("chat.my_prompt", { text: snippet.text.split("\n")[0]!.slice(0, 60) }), insert: snippet.text, fill: true }));
      const entries = [...commands, ...snippets];
      this.showCompletion({ kind: "slash", start: 0, end: caret, entries, index: 0 });
      return;
    }
    const before = value.slice(0, caret);
    const full = /(^|\s):([a-z0-9_+-]{1,40}):$/.exec(before);
    if (full && EMOJI[full[2]!]) {
      const start = caret - full[2]!.length - 2;
      this.textarea.setRangeText(EMOJI[full[2]!]!, start, caret, "end");
      this.closeCompletion();
      this.autosize();
      return;
    }
    const emoji = /(^|\s):([a-z0-9_+-]{2,40})$/.exec(before);
    if (emoji) {
      const query = emoji[2]!;
      const entries = emojiMatches(query).map((e) => ({ label: `${e.emoji}  :${e.name}:`, detail: "", insert: e.emoji }));
      this.showCompletion({ kind: "emoji", start: caret - query.length - 1, end: caret, entries, index: 0 });
      return;
    }
    const match = /(^|\s)@([^\s@]*)$/.exec(before);
    if (match) {
      const query = match[2] ?? "";
      const start = caret - query.length - 1;
      window.clearTimeout(this.fileTimer);
      const ticket = ++this.fileQuery;
      this.fileTimer = window.setTimeout(async () => {
        const files = await this.host.files(query).catch(() => [] as AgentUiFile[]);
        if (ticket !== this.fileQuery) return;
        const entries = files.slice(0, 15).map((f) => {
          if (f.downloaded_at) return { label: fileName(f.path), detail: tr("chat.downloads", { ago: ago(f.downloaded_at, Date.now()) }), insert: `${mention(f.path)} ` };
          return { label: f.kind === "dir" ? `${f.path}/` : f.path, detail: "", insert: `@${f.path}${f.kind === "dir" ? "/" : " "}` };
        });
        this.showCompletion({ kind: "file", start, end: caret, entries, index: 0 });
      }, 60);
      return;
    }
    this.closeCompletion();
  }

  private showCompletion(completion: Completion): void {
    if (!completion.entries.length) {
      this.closeCompletion();
      return;
    }
    this.completion = completion;
    this.renderCompletion();
  }

  private renderCompletion(): void {
    const completion = this.completion;
    this.completionBox.replaceChildren();
    this.completionBox.hidden = !completion;
    if (!completion) return;
    completion.entries.forEach((entry, index) => {
      const row = el("div", `ag-completion-row${index === completion.index ? " selected" : ""}`);
      row.append(el("span", "ag-completion-label", entry.label), el("span", "ag-completion-detail", entry.detail));
      row.addEventListener("mousedown", (event) => {
        event.preventDefault();
        completion.index = index;
        this.acceptCompletion();
      });
      this.completionBox.appendChild(row);
    });
    this.completionBox.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  }

  closeCompletion(): void {
    if (!this.completion && this.completionBox.hidden) return;
    this.completion = null;
    this.renderCompletion();
  }

  private acceptCompletion(): void {
    const completion = this.completion;
    if (!completion) return;
    const entry = completion.entries[completion.index];
    if (!entry) return;
    this.commitComposition();
    const { value, selectionStart: caret } = this.textarea;
    if (entry.fill) {
      this.closeCompletion();
      this.setText([entry.insert, value.replace(/^\S*\s*/, "")].filter(Boolean).join("\n"));
      this.textarea.focus();
      return;
    }
    const typed = value.slice(completion.end, caret);
    this.textarea.setRangeText(entry.insert, completion.start, /\s/.test(typed) ? completion.end : Math.max(completion.end, caret), "end");
    this.keepSoon();
    this.closeCompletion();
    this.autosize();
    this.textarea.focus();
  }

  private caretOnFirstLine(): boolean {
    return !this.textarea.value.slice(0, this.textarea.selectionStart).includes("\n");
  }

  private caretOnLastLine(): boolean {
    return !this.textarea.value.slice(this.textarea.selectionEnd).includes("\n");
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) {
      if (commandEnter(event) && !event.repeat) this.forceAfterCommit();
      return;
    }
    if (commandEnter(event) && this.completion?.kind !== "slash") {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      this.closeCompletion();
      this.submit("force");
      return;
    }
    const completion = this.completion;
    if (this.vim && !completion && this.vim.handle(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === "Backspace" && this.reply !== null && !this.textarea.value) {
      event.preventDefault();
      this.setReply(null);
      return;
    }
    if (event.key === "Escape" && this.textarea.value === "!") {
      event.preventDefault();
      this.clear();
      return;
    }
    if (!(completion && event.key === "Escape") && this.host.key(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (completion) {
      if (event.key === "ArrowDown" || (event.key.toLowerCase() === "n" && event.ctrlKey)) {
        completion.index = (completion.index + 1) % completion.entries.length;
        this.renderCompletion();
        event.preventDefault();
        return;
      }
      if (event.key === "ArrowUp" || (event.key.toLowerCase() === "p" && event.ctrlKey)) {
        completion.index = (completion.index - 1 + completion.entries.length) % completion.entries.length;
        this.renderCompletion();
        event.preventDefault();
        return;
      }
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && (completion.kind === "file" || completion.kind === "emoji"))) {
        this.acceptCompletion();
        event.preventDefault();
        return;
      }
      if (event.key === "Enter" && !event.shiftKey && completion.kind === "slash" && completion.entries[completion.index]?.fill) {
        this.acceptCompletion();
        event.preventDefault();
        return;
      }
      if (event.key === "Enter" && !event.shiftKey && completion.kind === "slash") {
        const entry = completion.entries[completion.index];
        const name = /^\S*/.exec(this.textarea.value)![0];
        if (entry && name !== entry.insert.trim()) {
          this.textarea.value = entry.insert.trim() + this.textarea.value.slice(name.length);
          this.closeCompletion();
        }
      }
      if (event.key === "Escape") {
        this.closeCompletion();
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
    if (event.key === "Enter" && event.metaKey && event.shiftKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      const text = this.textarea.value.trim();
      if (text) {
        this.host.addTodo(text);
        this.clear();
      }
      return;
    }
    if (commandEnter(event)) {
      event.preventDefault();
      this.submit("force");
      return;
    }
    if (event.key === "Enter" && event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      this.submit("now");
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      if (this.textarea.value.endsWith("\\") && this.textarea.selectionStart === this.textarea.value.length) {
        this.textarea.value = `${this.textarea.value.slice(0, -1)}\n`;
        this.onInput();
        return;
      }
      this.submit();
      return;
    }
    if (event.key.toLowerCase() === "j" && event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      this.insertText("\n");
      return;
    }
    if (event.key.toLowerCase() === "s" && event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      if (this.textarea.value) {
        this.stash = this.textarea.value;
        this.setText("");
        this.setPlaceholder(null);
      } else if (this.stash !== null) {
        this.setText(this.stash);
        this.stash = null;
        this.setPlaceholder(null);
      }
      return;
    }
    if ((event.key === "Tab" || (event.key === "ArrowRight" && this.textarea.selectionStart === this.textarea.value.length)) && !event.shiftKey && !this.textarea.value) {
      const suggestion = this.host.suggestion();
      if (suggestion) {
        event.preventDefault();
        this.setText(suggestion);
        return;
      }
    }
    if (event.key === "Enter" && (event.shiftKey || event.altKey)) {
      event.preventDefault();
      this.insertText("\n");
      return;
    }
    if (event.key === "ArrowUp" && this.caretOnFirstLine() && !event.shiftKey) {
      if (!this.textarea.value && this.host.queued().length) {
        event.preventDefault();
        this.takeQueued();
        return;
      }
      if (this.history.length && (this.historyIndex >= 0 || !this.textarea.value.includes("\n"))) {
        event.preventDefault();
        if (this.historyIndex < 0 || this.textarea.value !== this.recalled) {
          this.historyDraft = this.textarea.value;
          this.historyIndex = this.history.length;
        }
        if (this.historyIndex > 0) this.historyIndex -= 1;
        this.setText(this.history[this.historyIndex] ?? "");
        this.recalled = this.textarea.value;
        this.textarea.selectionStart = this.textarea.selectionEnd = 0;
      }
      return;
    }
    if (event.key === "ArrowDown" && this.caretOnLastLine() && this.historyIndex >= 0 && this.textarea.value === this.recalled && !event.shiftKey) {
      event.preventDefault();
      this.historyIndex += 1;
      if (this.historyIndex >= this.history.length) {
        this.historyIndex = -1;
        this.setText(this.historyDraft);
      } else {
        this.setText(this.history[this.historyIndex] ?? "");
        this.recalled = this.textarea.value;
      }
      return;
    }
    if (event.key.toLowerCase() === "c" && event.ctrlKey && !event.metaKey) {
      if (this.textarea.value || this.attachments.length || this.files.length) {
        event.preventDefault();
        this.clear();
      }
      return;
    }
    if (event.key.toLowerCase() === "u" && event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      const start = this.textarea.value.lastIndexOf("\n", this.textarea.selectionStart - 1) + 1;
      this.textarea.setRangeText("", start, this.textarea.selectionStart, "start");
      this.onInput();
    }
  }

  private forceAfterCommit(): void {
    window.clearTimeout(this.forceTimer);
    this.forceTimer = window.setTimeout(() => this.submit("force"), 60);
  }

  private commitComposition(): void {
    this.endTyped();
    if (!this.composing) return;
    this.textarea.blur();
    this.textarea.focus();
  }

  submit(priority?: "now" | "force"): void {
    window.clearTimeout(this.forceTimer);
    this.commitComposition();
    const raw = this.textarea.value;
    if (!raw.trim() && !this.attachments.length && !this.files.length) {
      if (priority === "force" && this.host.queued().length) this.host.sendQueuedNow();
      return;
    }
    const images = this.attachments.map(({ media_type, data }) => ({ media_type, data }));
    const files = [...this.files];
    const reply = /^[/!]/.test(raw.trim()) ? null : this.reply;
    const draft = { text: raw, start: raw.length, end: raw.length, attachments: this.attachments, files, stash: null, reply };
    if (raw.trim()) this.history.push(raw);
    this.historyIndex = -1;
    this.clear();
    const mentions = files.map(mention).join(" ");
    const text = mentions ? (raw.trim() ? `${raw.replace(/\s+$/, "")}\n\n${mentions}` : mentions) : raw;
    const whole = reply && text.trim() ? quoted(reply, text) : text;
    this.sent = { text: whole, draft };
    this.host.send(whole, images, priority);
  }

  private async addFiles(files: File[]): Promise<boolean> {
    let added = false;
    for (const file of files) {
      const image = await readImage(file);
      if (image && this.host.takesImages()) {
        this.attachments.push(image);
        added = true;
        continue;
      }
      const path = await this.host.pathForFile(file);
      if (path && !this.files.includes(path)) {
        this.files.push(path);
        added = true;
      } else if (image && !path) this.host.refuseImages();
    }
    if (added) this.renderAttachments();
    this.refreshButton();
    return added;
  }

  async pick(): Promise<void> {
    const paths = await this.host.pickFiles();
    for (const path of paths) {
      const image = this.host.takesImages() ? await this.host.readImage(path) : null;
      if (image) {
        this.attachments.push({ ...image, name: fileName(path), url: `data:${image.media_type};base64,${image.data}` });
      } else if (!this.files.includes(path)) {
        this.files.push(path);
      }
    }
    this.renderAttachments();
    this.refreshButton();
    this.textarea.focus();
  }

  private async onPaste(event: ClipboardEvent): Promise<void> {
    const pastedText = event.clipboardData?.getData("text/plain") ?? "";
    const items = [...(event.clipboardData?.items ?? [])];
    const files = items.filter((item) => item.kind === "file").map((item) => item.getAsFile()).filter((f): f is File => !!f);
    if (files.length) {
      event.preventDefault();
      if (await this.addFiles(files)) return;
      if (pastedText) this.insertText(pastedText);
      return;
    }
    if (!hugePaste(pastedText)) return;
    event.preventDefault();
    const path = await this.host.savePaste(pastedText).catch(() => null);
    if (!path) return this.insertText(pastedText);
    this.files.push(path);
    this.renderAttachments();
    this.refreshButton();
  }

  private async onDrop(event: DragEvent): Promise<void> {
    this.element.classList.remove("dragging");
    const files = [...(event.dataTransfer?.files ?? [])];
    if (!files.length) return;
    event.preventDefault();
    await this.addFiles(files);
    this.textarea.focus();
  }

  private renderAttachments(): void {
    this.keepSoon();
    this.attachmentsBox.replaceChildren();
    const removeButton = (remove: () => void) => {
      const button = el("button", "ag-attachment-remove", "×");
      button.title = tr("chat.remove");
      button.addEventListener("click", () => {
        remove();
        this.renderAttachments();
        this.refreshButton();
      });
      return button;
    };
    this.attachments.forEach((attachment, index) => {
      const chip = el("div", "ag-attachment");
      const img = el("img");
      img.src = attachment.url;
      img.alt = attachment.name;
      chip.append(img, el("span", "ag-chip", tr("chat.image_2", { index: index + 1 })), removeButton(() => this.attachments.splice(index, 1)));
      this.attachmentsBox.appendChild(chip);
    });
    this.files.forEach((path, index) => {
      const chip = el("div", "ag-attachment ag-attachment-file");
      chip.title = path;
      chip.append(icon(fileIcon(path)), el("span", "ag-chip", fileName(path)), removeButton(() => this.files.splice(index, 1)));
      this.attachmentsBox.appendChild(chip);
    });
  }
}
