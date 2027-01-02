import { tr } from "@handler/shared/i18n";
import { agentCan } from "@handler/shared/agent-features";
import { agentDisplayName } from "@handler/shared/agent-names";
import type { Drafts } from "../drafts.js";
import { inside, type Grid, type Rect } from "../grid.js";
import type { KeyPress, MousePress } from "../input.js";
import { drawLine, wrapText, type Line } from "../lines.js";
import type { Color } from "../style.js";
import type { Theme } from "../theme.js";
import { urlAround, urlsIn } from "../urls.js";
import { cut, textWidth } from "../width.js";
import type { Frame } from "../pictures/album.js";
import type { PastedImage } from "../clipboard.js";
import { toolDisplayName } from "@handler/shared/talk/names";
import { stillTyping } from "@handler/shared/talk/typing";
import type { Ask } from "./ask.js";
import { Editor } from "./editor.js";
import { itemLines, tinted, toolGist, type Drawn, type ItemView } from "./items.js";
import type { PickRow, SlashCommand, Talk } from "./talk.js";
import type { Item } from "@handler/shared/talk/transcript";

const COMPOSER_ROWS = 6;
const SUGGESTIONS = 6;
const PICTURE_SHARE = 0.6;
const MOST_PICTURE_ROWS = 24;
const SPIN = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
const OTHER_NAMES = new Set(["continue", "quit"]);

function closer(a: string, b: string, query: string): number {
  if (!query) return 0;
  const at = a.indexOf(query);
  return at - b.indexOf(query) || (at === 0 ? a.length - b.length : 0);
}

const OWN_COMMANDS: [string, "tui.command_model" | "tui.command_effort" | "tui.command_plan" | "tui.command_resume" | "tui.command_copy" | "tui.command_usage" | "tui.command_mcp" | "tui.command_exit"][] = [
  ["model", "tui.command_model"],
  ["effort", "tui.command_effort"],
  ["plan", "tui.command_plan"],
  ["resume", "tui.command_resume"],
  ["copy", "tui.command_copy"],
  ["usage", "tui.command_usage"],
  ["mcp", "tui.command_mcp"],
  ["exit", "tui.command_exit"],
];

export interface TalkHooks {
  narrow(): boolean;
  back(): void;
  pick(title: string, rows: PickRow[], current: string | null, choose: (value: string) => void): void;
  mcp(args: string): void;
  copy(text: string): void;
  files(query: string): Promise<string[]>;
  changed(): void;
  whenSeen(run: () => void): void;
  drafts: Drafts;
}

interface Row {
  line: Line;
  bg: Color | null;
  fold: string | null;
  itemId: string | null;
  picture?: { frame: Frame; indent: number; row: number; id: string };
}

export type Attached = Omit<PastedImage, "extension">;

interface Suggestion {
  text: string;
  detail: string;
  apply(): void;
}

function lasting(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

export class TalkView {
  readonly editor = new Editor();
  attached: Attached[] = [];
  private coming: Promise<Attached | string>[] = [];
  private readonly later: string[] = [];
  private sending: Promise<void> | null = null;
  private readonly opened = new Set<string>();
  private readonly cache = new Map<string, { key: string; drawn: Drawn }>();
  private anchor: { id: string; line: number } | null = null;
  private pickId: string | null = null;
  private historyAt: number | null = null;
  private kept = "";
  private suggestions: Suggestion[] = [];
  private suggested = 0;
  private quietFor: string | null = null;
  private fileQuery: string | null = null;
  private fileNames: string[] = [];
  private height = 1;
  private width = 1;
  private looked = "";
  private placed: { rect: Rect; run(): void }[] = [];
  private foldRows = new Map<number, string>();
  private area: Rect = { x: 0, y: 0, width: 0, height: 0 };
  private askArea: Rect | null = null;
  private view: ItemView | null = null;
  private drafted = false;
  private typing = false;
  private keptAs: { key: string | null; text: string } = { key: null, text: "" };
  private typedAt = 0;
  private readonly seenAt = new WeakMap<Ask, number>();

  constructor(
    readonly talk: Talk,
    private readonly hooks: TalkHooks,
  ) {}

  get spinning(): boolean {
    return this.talk.busy || !this.talk.loaded || this.talk.state?.status === "starting";
  }

  get talkArea(): Rect {
    return { ...this.area, height: this.height };
  }

  private drawnOf(item: Item, view: ItemView): Drawn {
    const running = (item.kind === "tool" && !item.result && !item.denied) || (item.kind === "thinking" && item.streaming) || (item.kind === "shell" && !item.done);
    const key = running ? "" : `${item.rev}|${view.width}|${this.opened.has(item.id)}|${this.looked}`;
    const known = this.cache.get(item.id);
    if (key && known?.key === key) return known.drawn;
    const drawn = itemLines(item, view);
    if (key) this.cache.set(item.id, { key, drawn });
    return drawn;
  }

  private rowsOf(items: Item[], index: number, view: ItemView): Row[] {
    const item = items[index]!;
    const { lines, folds, bg, pictures = [] } = this.drawnOf(item, view);
    if (lines.length === 0) return [];
    const close = (each: Item | undefined) => each?.kind === "tool" || each?.kind === "thinking" || each?.kind === "incoming" || each?.kind === "image";
    const gap = index > 0 && !(close(item) && close(items[index - 1]));
    const rows: Row[] = lines.map((line, at) => ({ line, bg, fold: folds.get(at) ?? null, itemId: item.id }));
    pictures.forEach(({ line, indent, frame }, index) => {
      for (let row = 0; row < frame.rows; row += 1) rows[line + row]!.picture = { frame, indent, row, id: `${item.id} ${index}` };
    });
    return gap ? [{ line: [], bg: null, fold: null, itemId: item.id }, ...rows] : rows;
  }

  private window(height: number, view: ItemView): Row[] {
    const { items } = this.talk;
    const rows: Row[] = [];
    const from = this.anchor ? items.findIndex(({ id }) => id === this.anchor!.id) : items.length - 1;
    if (this.anchor && from < 0) this.anchor = null;
    const start = from < 0 ? items.length - 1 : from;
    for (let index = start; index >= 0 && rows.length < height; index -= 1) {
      let part = this.rowsOf(items, index, view);
      if (this.anchor && index === start) part = part.slice(0, Math.min(part.length, this.anchor.line + 1));
      rows.unshift(...part);
    }
    if (rows.length >= height) return rows.slice(rows.length - height);
    if (this.anchor) {
      const all: Row[] = [];
      for (let index = 0; index < items.length && all.length < height; index += 1) all.push(...this.rowsOf(items, index, view));
      const last = all[Math.min(height, all.length) - 1];
      if (all.length <= height && start === items.length - 1) this.anchor = null;
      else if (last?.itemId) this.anchor = { id: last.itemId, line: all.slice(0, Math.min(height, all.length)).filter(({ itemId }) => itemId === last.itemId).length - 1 };
      return all.slice(0, height);
    }
    return rows;
  }

  scroll(lines: number): void {
    const { view } = this;
    const { items } = this.talk;
    if (!view || items.length === 0) return;
    let index = this.anchor ? items.findIndex(({ id }) => id === this.anchor!.id) : items.length - 1;
    if (index < 0) index = items.length - 1;
    let line = this.anchor ? this.anchor.line : this.rowsOf(items, index, view).length - 1;
    line -= lines;
    while (line < 0 && index > 0) {
      index -= 1;
      line += this.rowsOf(items, index, view).length;
    }
    for (let rows = this.rowsOf(items, index, view).length; line >= rows; rows = this.rowsOf(items, index, view).length) {
      if (index >= items.length - 1) {
        this.anchor = null;
        return;
      }
      line -= rows;
      index += 1;
    }
    const last = index === items.length - 1 && line >= this.rowsOf(items, index, view).length - 1;
    this.anchor = last ? null : { id: items[index]!.id, line: Math.max(0, line) };
    if (lines > 0 && index < 12) this.talk.readUp();
  }

  toEnd(): void {
    this.anchor = null;
  }

  private statusLine(width: number, theme: Theme): { line: Line; hits: { from: number; to: number; run(): void }[] } {
    const { talk } = this;
    const parts: { text: string; style: number; run?(): void }[] = [];
    if (talk.modeText()) parts.push({ text: talk.modeText(), style: theme.on(talk.mode === (talk.state?.plan_mode ?? "plan") ? "teal" : talk.mode === "bypassPermissions" ? "red" : "accent"), run: () => this.pickMode() });
    if (talk.model) parts.push({ text: talk.model, style: theme.soft, run: () => this.pickModel() });
    const left = talk.contextLeft;
    if (left !== null) parts.push({ text: tr("chat.left", { left }), style: left <= 20 ? theme.on("red") : theme.faint, run: () => this.showUsage() });
    const usage = talk.usageParts().join(" ");
    if (usage) parts.push({ text: usage, style: theme.faint, run: () => this.showUsage() });
    const line: Line = [];
    const hits: { from: number; to: number; run(): void }[] = [];
    let at = 0;
    for (const { text, style, run } of parts) {
      const size = textWidth(text);
      if (at + size + (at > 0 ? 3 : 0) > width) break;
      if (at > 0) line.push({ text: " · ", style: theme.dim });
      at += at > 0 ? 3 : 0;
      line.push({ text, style });
      if (run) hits.push({ from: at, to: at + size, run });
      at += size;
    }
    return { line, hits };
  }

  private activity(width: number, theme: Theme, spin: string): Line[] {
    const { talk } = this;
    const { transcript } = talk;
    if (transcript.notice && transcript.notice.until > Date.now()) return wrapText(transcript.notice.text, width, theme.on(transcript.notice.level === "error" ? "red" : transcript.notice.level === "warning" ? "yellow" : "teal"));
    if (talk.toast && talk.toast.until > Date.now()) return wrapText(talk.toast.text, width, theme.on("teal"));
    const said = talk.statusText();
    if (said) return wrapText(said, width, theme.on("yellow"));
    if (!talk.loaded) return [[{ text: `${spin} ${tr("window.loading_the_conversation")}`, style: theme.faint }]];
    if (!talk.busy || talk.ask) return [];
    const started = transcript.totals.turnStartedAt;
    const tool = transcript.runningTool();
    const head = `${spin} ${tool ? `${toolDisplayName(tool.name)} ${toolGist(tool.name, tool.input, talk.cwd)}` : tr("tui.working")}`;
    const tail = `${started ? ` ${lasting(Date.now() - started)}` : ""} · Esc`;
    return [[{ text: cut(head, width - textWidth(tail)), style: theme.on("yellow") }, { text: tail, style: theme.faint }]];
  }

  draw(grid: Grid, area: Rect, theme: Theme, focused: boolean): void {
    const { talk, editor } = this;
    this.keepDraft();
    this.area = area;
    this.placed = [];
    this.foldRows.clear();
    this.width = area.width;
    const pad = area.width >= 60 ? 1 : 0;
    const inner = area.width - pad * 2;
    const spin = SPIN[Math.floor(Date.now() / 120) % SPIN.length]!;
    const activity = this.activity(inner, theme, spin);
    const bottom = area.y + area.height;
    let y: number;
    if (talk.ask) {
      const height = talk.ask.height(area.width, theme, Math.max(6, Math.floor(area.height * (area.height < 30 ? 0.85 : 0.65))));
      this.askArea = { x: area.x, y: bottom - height, width: area.width, height };
      talk.ask.draw(grid, this.askArea, theme, focused);
      const { ask } = talk;
      if (!this.seenAt.has(ask)) {
        this.hooks.whenSeen(() => {
          if (!this.seenAt.has(ask)) this.seenAt.set(ask, Date.now());
        });
      }
      y = this.askArea.y;
    } else {
      this.askArea = null;
      const { rows, row, col } = editor.rows(inner - 2);
      const shown = Math.min(rows.length, Math.max(1, Math.min(COMPOSER_ROWS, Math.floor(area.height / 3))));
      const top = Math.max(0, Math.min(rows.length - shown, row - shown + 1));
      const status = this.statusLine(inner, theme);
      drawLine(grid, area.x + pad, bottom - 1, status.line, inner);
      for (const { from, to, run } of status.hits) this.placed.push({ rect: { x: area.x + pad + from, y: bottom - 1, width: to - from, height: 1 }, run });
      y = bottom - 1 - shown;
      grid.fill({ x: area.x, y, width: area.width, height: shown }, theme.on("text", theme.color("surface0")));
      const look = theme.on("text", theme.color("surface0"));
      if (!editor.text) grid.put(area.x + pad + 2, y, cut(talk.transcript.suggestion ?? tr("window.tell_agent_what_to_do", { agent: talk.agentName }), inner - 2), theme.on("overlay1", theme.color("surface0")));
      grid.put(area.x + pad, y, "›", theme.on(focused ? "accent" : "overlay1", theme.color("surface0")));
      rows.slice(top, top + shown).forEach((each, at) => grid.put(area.x + pad + 2, y + at, each.text, look));
      if (focused && this.pickId === null) grid.cursor = { x: Math.min(area.x + area.width - 1, area.x + pad + 2 + col), y: y + row - top, shape: 6 };
      this.placed.push({ rect: { x: area.x, y, width: area.width, height: shown }, run: () => (this.pickId = null) });
      if (this.attached.length > 0) {
        y -= 1;
        let at = area.x + pad;
        let left = 0;
        this.attached.forEach((image, index) => {
          const text = `▣ ${tr("chat.image_2", { index: index + 1 })} ✕`;
          const wide = textWidth(text);
          const rest = this.attached.length - index;
          const room = area.x + area.width - at;
          if (left > 0 || wide + (rest > 1 ? 5 : 0) > room) {
            left ||= rest;
            return;
          }
          grid.put(at, y, text, theme.on("teal"));
          this.placed.push({ rect: { x: at, y, width: wide, height: 1 }, run: () => (this.attached = this.attached.filter((each) => each !== image)) });
          at += wide + 2;
        });
        if (left > 0) grid.put(at, y, `+${left}`, theme.on("teal"));
      }
      for (const queued of [...(talk.state?.queued ?? []), ...this.later.map((text) => ({ text }))].slice(-3).reverse()) {
        y -= 1;
        grid.put(area.x + pad, y, cut(`⏳ ${queued.text.replace(/\s+/g, " ")}`, inner), theme.faint);
      }
      this.suggest();
      if (this.suggestions.length > 0) {
        const count = Math.min(this.suggestions.length, SUGGESTIONS, Math.max(1, y - area.y - 2));
        const first = Math.max(0, Math.min(this.suggestions.length - count, this.suggested - count + 1));
        y -= count;
        this.suggestions.slice(first, first + count).forEach((each, at) => {
          const chosen = first + at === this.suggested;
          const bg = chosen ? theme.chosen() : theme.on("subtext0", theme.color("panel_bg"));
          grid.fill({ x: area.x, y: y + at, width: area.width, height: 1 }, bg);
          const end = grid.put(area.x + pad, y + at, each.text, bg, inner);
          if (end < area.x + inner - 4) grid.put(end + 2, y + at, cut(each.detail, area.x + inner - end - 2), chosen ? bg : theme.on("overlay1", theme.color("panel_bg")));
          this.placed.push({ rect: { x: area.x, y: y + at, width: area.width, height: 1 }, run: () => each.apply() });
        });
      }
    }
    const told = activity.slice(0, Math.max(1, y - area.y - 1));
    if (told.length > 0) {
      y -= told.length;
      told.forEach((line, at) => drawLine(grid, area.x + pad, y + at, line, inner));
      if (talk.state?.status === "exited" && !talk.ask) this.placed.push({ rect: { x: area.x, y, width: area.width, height: told.length }, run: () => talk.reopen() });
    }
    this.height = Math.max(0, y - area.y);
    const most = Math.max(3, Math.min(MOST_PICTURE_ROWS, Math.floor(this.height * PICTURE_SHARE)));
    this.looked = talk.album.on ? `${talk.album.stamp} ${most}` : "";
    this.view = {
      width: inner,
      cwd: talk.cwd,
      theme,
      open: (id) => this.opened.has(id),
      asked: (id) => talk.requests.some((request) => request.tool_use_id === id),
      shellRuns: (command) => !!talk.state?.background.some(({ kind, name }) => kind === "shell" && name === command),
      spin,
      beside: (tool) => talk.transcript.shownBeside(tool),
      frame: (url, indent) => talk.album.frame(url, { columns: Math.max(1, inner - indent), rows: most }),
    };
    const rows = this.window(this.height, this.view);
    const clip = { x: area.x + pad, y: area.y, width: inner, height: this.height };
    const framed = new Map<string, { picture: NonNullable<Row["picture"]>; y: number }>();
    rows.forEach(({ line, bg, fold, itemId, picture }, at) => {
      const row = area.y + at;
      if (picture && !framed.has(picture.id)) framed.set(picture.id, { picture, y: row - picture.row });
      if (bg !== null) grid.fill({ x: area.x, y: row, width: area.width, height: 1 }, theme.on("text", bg));
      drawLine(grid, area.x + pad, row, tinted(line, bg), inner);
      if (fold) this.foldRows.set(row, fold);
      if (fold && fold === this.pickId && itemId === fold) {
        grid.restyle({ x: area.x, y: row, width: area.width, height: 1 }, () => theme.chosen());
        if (focused) grid.cursor = { x: area.x, y: row, shape: 2 };
      }
    });
    for (const { picture, y: top } of framed.values()) {
      const place = talk.album.place(picture.frame, clip.x + picture.indent, top);
      if (place) grid.picture(place, clip);
    }
    if (rows.length === 0 && talk.loaded && this.height > 1) grid.put(area.x + pad, area.y, cut(`${talk.agentName} · ${talk.cwd ?? ""}`, inner), theme.faint);
    if (this.anchor && this.height > 2) {
      const text = ` ↓ ${tr("tui.to_end")} `;
      const x = area.x + area.width - textWidth(text);
      grid.put(x, area.y + this.height - 1, text, theme.filled);
      this.placed.push({ rect: { x, y: area.y + this.height - 1, width: textWidth(text), height: 1 }, run: () => this.toEnd() });
    }
  }

  private keepDraft(): void {
    const { talk, editor, hooks } = this;
    if (!talk.loaded) return;
    const key = talk.state?.session_id ?? talk.paneId;
    if (!this.drafted) {
      this.drafted = true;
      if (!editor.text) editor.set(hooks.drafts.get(key) ?? talk.openingDraft ?? "");
    } else if (this.keptAs.key && this.keptAs.key !== key) hooks.drafts.set(this.keptAs.key, "");
    if (this.keptAs.key === key && this.keptAs.text === editor.text) return;
    if (this.keptAs.key !== null || editor.text) hooks.drafts.set(key, editor.text);
    this.keptAs = { key, text: editor.text };
  }

  private handles(name: string): boolean {
    const { state, commands } = this.talk;
    if (this.talk.can("settings")) return true;
    if (name === "resume" || name === "continue") return this.talk.can("sessions");
    if (name === "plan") return this.talk.can("plan");
    if (name === "mcp") return this.talk.can("mcp");
    if (name === "model") return !!state?.model;
    if (name === "effort") return !!state?.efforts?.length;
    return ["copy", "exit", "quit", ...(this.talk.can("limits") ? ["usage"] : [])].includes(name) && !commands.some((command) => command.name === name);
  }

  private known(): SlashCommand[] {
    const own = OWN_COMMANDS.filter(([name]) => this.handles(name)).map(([name, key]) => ({ name, description: tr(key), argumentHint: "" }));
    const names = new Set(own.map(({ name }) => name));
    return [...own, ...this.talk.commands.filter(({ name }) => !names.has(name))];
  }

  private suggest(): void {
    const { text, at } = this.editor;
    if (this.quietFor !== null && this.quietFor === text) {
      this.suggestions = [];
      return;
    }
    this.quietFor = null;
    const command = /^\/(\S*)$/.exec(text)?.[1];
    const mention = /(?:^|\s)@(\S*)$/.exec(text.slice(0, at))?.[1];
    const before = this.suggestions[this.suggested]?.text;
    if (command !== undefined) {
      const query = command.toLowerCase();
      this.suggestions = this.known()
        .filter(({ name }) => name.toLowerCase().includes(query))
        .sort((a, b) => closer(a.name.toLowerCase(), b.name.toLowerCase(), query))
        .slice(0, 50)
        .map(({ name, description }) => ({ text: `/${name}`, detail: description.replace(/\s+/g, " "), apply: () => this.editor.set(`/${name} `) }));
    } else if (mention !== undefined) {
      if (this.fileQuery !== mention) {
        this.fileQuery = mention;
        void this.hooks.files(mention).then((names) => {
          if (this.fileQuery !== mention) return;
          this.fileNames = names;
          this.hooks.changed();
        });
      }
      this.suggestions = this.fileNames.map((name) => ({
        text: name,
        detail: "",
        apply: () => {
          const start = at - mention.length;
          const given = `${/\s/.test(name) ? `"${name}"` : name} `;
          this.editor.set(text.slice(0, start) + given + text.slice(at), start + given.length);
        },
      }));
    } else {
      this.suggestions = [];
      this.fileQuery = null;
      this.fileNames = [];
    }
    if (this.suggestions[this.suggested]?.text !== before) this.suggested = 0;
  }

  private pickMode(): void {
    this.hooks.pick(tr("chat.run_mode"), this.talk.modeRows(), this.talk.mode, (mode) => this.talk.setMode(mode));
  }

  private pickModel(): void {
    const { talk } = this;
    const efforts = talk.effortRows();
    this.hooks.pick(tr("chat.select_a_model"), [...talk.modelRows(), ...(efforts.length > 0 ? [{ label: tr("tui.command_effort"), detail: talk.state?.effort ?? "", value: "\0effort" }] : [])], talk.state?.model ?? null, (model) => (model === "\0effort" ? this.pickEffort() : talk.setModel(model)));
  }

  private pickEffort(): void {
    this.hooks.pick(tr("chat.select_effort"), this.talk.effortRows(), this.talk.state?.effort ?? null, (effort) => this.talk.setEffort(effort));
  }

  private showUsage(): void {
    void this.talk.loadLimits().then(() => this.hooks.pick(tr("tui.command_usage"), this.talk.usageRows(), null, () => undefined));
  }

  private own(text: string): boolean {
    const [, name = "", rest = ""] = /^\/(\S+)\s*([\s\S]*)$/.exec(text) ?? [];
    const { talk } = this;
    if (!name || !this.handles(name)) return false;
    switch (name) {
      case "model":
        if (rest) talk.setModel(rest);
        else this.pickModel();
        return true;
      case "effort":
        if (rest) talk.setEffort(rest);
        else this.pickEffort();
        return true;
      case "plan":
        talk.setMode(talk.state?.plan_mode ?? "plan");
        if (rest) talk.send(rest);
        return true;
      case "resume":
      case "continue":
        void talk.sessions().then(
          (rows) => {
            const direct = rest.trim() ? rows.find(({ value }) => value.startsWith(rest.trim())) : null;
            if (direct) return talk.resume(direct.value);
            this.hooks.pick(tr("chat.continue_a_past_conversation"), rows, talk.state?.session_id ?? null, (id) => talk.resume(id));
          },
          (error: Error) => talk.tell(error.message),
        );
        return true;
      case "copy": {
        const answer = talk.transcript.answers().at(-1);
        if (answer) this.hooks.copy(answer);
        return true;
      }
      case "usage":
        this.showUsage();
        return true;
      case "mcp":
        this.hooks.mcp(rest);
        return true;
      case "exit":
      case "quit":
        talk.close();
        return true;
    }
    return false;
  }

  submit(now = false): void {
    const text = this.editor.text.trim();
    const { attached: images, coming } = this;
    const nothing = !text && images.length === 0 && coming.length === 0;
    if (this.talk.state?.status === "exited" && nothing) return this.talk.reopen();
    if (nothing) return;
    this.editor.set("");
    this.historyAt = null;
    this.toEnd();
    const waits = this.sending !== null && /^\/plan\s+\S/.test(text);
    if (images.length === 0 && coming.length === 0 && !waits && this.own(text)) return;
    this.attached = [];
    this.coming = [];
    if (coming.length === 0 && !this.sending) return this.send(text, now, images);
    this.later.push(text);
    const turn = (this.sending ?? Promise.resolve()).then(async () => {
      const got = await Promise.all(coming);
      this.later.shift();
      if (this.sending === turn) this.sending = null;
      this.send([text, ...got.filter((each) => typeof each === "string" && each)].filter(Boolean).join(" "), now, [...images, ...got.filter((each) => typeof each !== "string")]);
      this.hooks.changed();
    });
    this.sending = turn;
  }

  private send(text: string, now: boolean, images: Attached[]): void {
    if (!text && images.length === 0) return;
    this.talk.send(text, now, (back) => {
      this.editor.set([back, this.editor.text].filter(Boolean).join("\n"));
      this.attached = [...images, ...this.attached];
    }, images);
  }

  private foldable(): string[] {
    const { view } = this;
    if (!view) return [];
    return this.talk.transcript.items.flatMap((item) => [...this.drawnOf(item, view).folds.values()]);
  }

  private revealPick(): void {
    for (let tries = 0; tries < 400 && this.pickId !== null; tries += 1) {
      const rows = this.window(this.height, this.view!);
      if (rows.some(({ fold }) => fold === this.pickId)) return;
      const { items } = this.talk;
      const at = items.findIndex(({ id }) => id === this.pickId);
      const first = items.findIndex(({ id }) => id === rows[0]?.itemId);
      const before = JSON.stringify(this.anchor);
      this.scroll(at <= first ? 3 : -3);
      if (JSON.stringify(this.anchor) === before) return;
    }
  }

  browse(): void {
    const visible = [...this.foldRows.entries()].sort(([a], [b]) => b - a);
    this.pickId = this.pickId === null ? (visible[0]?.[1] ?? this.foldable().at(-1) ?? null) : null;
  }

  private toggle(id: string): void {
    if (!this.opened.delete(id)) this.opened.add(id);
  }

  private browseKey({ key, text }: KeyPress): void {
    const ids = this.foldable();
    const at = ids.indexOf(this.pickId!);
    if (key === "up" || text === "k") this.pickId = ids[Math.max(0, at - 1)] ?? null;
    else if (key === "down" || text === "j") {
      if (at >= ids.length - 1) this.pickId = null;
      else this.pickId = ids[at + 1]!;
    } else if (key === "enter" || text === " ") this.toggle(this.pickId!);
    else if (key === "pageup" || key === "pagedown") this.scroll(key === "pageup" ? this.height - 1 : 1 - this.height);
    else this.pickId = null;
    this.revealPick();
  }

  private recall(delta: -1 | 1): void {
    const { history } = this.talk;
    if (this.historyAt === null) {
      if (delta === 1) return;
      this.kept = this.editor.text;
    }
    const next = (this.historyAt ?? history.length) + delta;
    if (next < 0) return;
    this.historyAt = next >= history.length ? null : next;
    this.editor.set(this.historyAt === null ? this.kept : history[this.historyAt]!);
  }

  draft(text: string, append: boolean): void {
    const { editor } = this;
    editor.set(append && editor.text ? `${editor.text}${editor.text.endsWith("\n") ? "" : "\n"}${text}` : text);
    this.drafted = true;
    this.tellTyping();
  }

  private tellTyping(typing = !!this.editor.text.trim()): void {
    if (typing === this.typing) return;
    this.typing = typing;
    void this.talk.call("agent.ui.typing", { typing }).catch(() => undefined);
  }

  leave(): void {
    this.keepDraft();
    this.tellTyping(false);
  }

  forget(): void {
    this.cache.clear();
  }

  linkAt(grid: Grid, x: number, y: number): string | null {
    const row = y * grid.cols;
    let text = "";
    let at = -1;
    for (let col = this.area.x; col < this.area.x + this.area.width; col += 1) {
      if (col === x) at = grid.text[row + col] === "" ? text.length - 1 : text.length;
      text += grid.text[row + col]!;
    }
    const direct = urlAround(text, at);
    const piece = /[^\s()]*$/.exec(text.slice(0, at))![0] + /^[^\s()]*/.exec(text.slice(at))![0];
    const { items } = this.talk;
    const known = items.flatMap((item) => (item.kind === "text" || item.kind === "user" ? urlsIn(item.text).map(({ url }) => url) : []));
    const longer = piece.length >= 4 ? known.findLast((url) => url.includes(direct ?? piece) && url.length > (direct ?? "").length) : undefined;
    return longer && (!direct || text.trimEnd().endsWith(direct)) ? longer : direct;
  }

  private early(): boolean {
    const { ask } = this.talk;
    if (!ask) return false;
    const early = stillTyping(this.typedAt, this.seenAt.get(ask) ?? null);
    if (early) this.typedAt = Date.now();
    return early;
  }

  key(press: KeyPress): void {
    if (press.key !== "pageup" && press.key !== "pagedown" && this.early()) return;
    this.press(press);
    this.tellTyping();
  }

  private press(press: KeyPress): void {
    const { talk, editor, hooks } = this;
    if (!talk.ask) this.typedAt = Date.now();
    const { key, mods, text } = press;
    if (key === "pageup" || key === "pagedown") {
      if (talk.ask && !mods.shift) talk.ask.key(press);
      else this.scroll(key === "pageup" ? Math.max(1, this.height - 2) : -Math.max(1, this.height - 2));
      return;
    }
    if (talk.ask) {
      if (key === "backspace" && !talk.ask.isTyping && hooks.narrow()) return hooks.back();
      return talk.ask.key(press);
    }
    if (mods.ctrl && key === "o") return this.browse();
    if (this.pickId !== null) return this.browseKey(press);
    if (this.suggestions.length > 0) {
      const count = this.suggestions.length;
      if (key === "up" || key === "down") {
        this.suggested = (this.suggested + (key === "up" ? count - 1 : 1)) % count;
        return;
      }
      if (key === "esc") {
        this.quietFor = editor.text;
        return;
      }
      if ((key === "tab" && !mods.shift) || (key === "enter" && !mods.shift && !mods.alt)) {
        const chosen = this.suggestions[this.suggested]!;
        const command = editor.text.startsWith("/");
        const whole = key === "enter" && command && OTHER_NAMES.has(editor.text.slice(1)) && this.handles(editor.text.slice(1));
        if (!whole) chosen.apply();
        this.suggested = 0;
        if (key === "enter" && command) this.submit();
        return;
      }
    }
    if (key === "enter") {
      if (mods.shift || mods.alt) return editor.insert("\n");
      if (editor.text[editor.at - 1] === "\\") {
        editor.key({ ...press, key: "backspace", mods: { ...mods }, text: "" });
        return editor.insert("\n");
      }
      return this.submit(mods.ctrl || mods.cmd);
    }
    if (mods.ctrl && key === "j") return editor.insert("\n");
    if (key === "tab") {
      if (mods.shift) return talk.cycleMode();
      if (!editor.text && talk.transcript.suggestion) editor.set(talk.transcript.suggestion);
      return;
    }
    if (mods.alt && key === "p") return this.pickModel();
    if (key === "esc") {
      if (talk.busy) {
        const back = talk.interrupt();
        if (back && !editor.text) editor.set(back);
      } else if (editor.text) editor.set("");
      else if (hooks.narrow()) hooks.back();
      return;
    }
    if (mods.ctrl && key === "c") {
      if (editor.text) editor.set("");
      else if (talk.busy) talk.interrupt();
      return;
    }
    if (key === "up" || key === "down") {
      if (editor.moveRow(Math.max(2, this.width - 4), key === "up" ? -1 : 1)) return;
      if (key === "up" && !editor.text && (talk.state?.queued.length ?? 0) > 0) {
        void talk.unqueue().then((back) => {
          editor.set([back.text, editor.text].filter(Boolean).join("\n"));
          this.attached = [...back.images, ...this.attached];
          hooks.changed();
        });
        return;
      }
      return this.recall(key === "up" ? -1 : 1);
    }
    if (key === "backspace" && !editor.text && this.attached.length > 0) return void this.attached.pop();
    if (key === "backspace" && !editor.text && hooks.narrow()) return hooks.back();
    if (text || key.length > 1 || mods.ctrl || mods.alt) editor.key(press);
  }

  private takesImages(): boolean {
    const { state } = this.talk;
    return !state || state.status === "starting" || state.status === "exited" || agentCan(state, "images");
  }

  attach({ media_type, data }: Attached): void {
    if (!this.takesImages()) return this.talk.tell(tr("agent.no_images", { agent: agentDisplayName(this.talk.state?.agent) }));
    this.attached = [...this.attached, { media_type, data }];
  }

  attachWhen(reading: Promise<Attached | null>, otherwise = ""): void {
    const coming: Promise<Attached | string> = reading.then((image) => (image && (this.takesImages() || !otherwise) ? { media_type: image.media_type, data: image.data } : otherwise), () => otherwise);
    this.coming = [...this.coming, coming];
    void coming.then((got) => {
      if (!this.coming.includes(coming)) return;
      this.coming = this.coming.filter((each) => each !== coming);
      if (typeof got !== "string") this.attach(got);
      else if (got) this.paste(got);
      this.hooks.changed();
    });
  }

  paste(text: string): void {
    if (this.early()) return;
    if (this.talk.ask) this.talk.ask.paste(text);
    else this.editor.insert(text);
    this.tellTyping();
  }

  mouse({ action, direction, x, y }: MousePress, lines: number): boolean {
    if (action === "wheel") {
      const by = direction === "up" ? lines : -lines;
      if (this.askArea && inside(this.askArea, x, y)) this.talk.ask?.scrollBody(-by);
      else this.scroll(by);
      return true;
    }
    if (action !== "up") return false;
    if (this.askArea && this.early()) return true;
    if (this.askArea && inside(this.askArea, x, y)) return this.talk.ask?.click(x, y) ?? false;
    const hit = this.placed.findLast(({ rect }) => inside(rect, x, y));
    if (hit) {
      hit.run();
      return true;
    }
    const fold = this.foldRows.get(y);
    if (fold && inside(this.talkArea, x, y)) this.toggle(fold);
    return !!fold;
  }
}
