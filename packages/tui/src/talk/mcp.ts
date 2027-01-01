import { tr } from "@handler/shared/i18n";
import { McpDesk, mcpScope, mcpStatus, mcpToolMarks, type McpServer, type McpTone } from "@handler/shared/mcp";
import { inside, type Grid, type Rect } from "../grid.js";
import type { KeyPress, MousePress } from "../input.js";
import { frame, type Layer } from "../layers.js";
import { wrapText } from "../lines.js";
import type { Theme } from "../theme.js";
import { cut, textWidth } from "../width.js";
import { Editor } from "./editor.js";

export interface McpLayerHooks {
  copy(text: string): void;
  close(): void;
}

interface Entry {
  text: string;
  style: number;
  run?: () => void;
}

const TONE = { good: "green", warn: "yellow", bad: "red", plain: "overlay1" } as const satisfies Record<McpTone, string>;

export class McpLayer implements Layer {
  private name: string | null = null;
  private index = 0;
  private listAt = { index: 0, first: 0 };
  private first = 0;
  private entries: Entry[] = [];
  private room = 1;
  private readonly editor = new Editor();
  private box: Rect = { x: 0, y: 0, width: 0, height: 0 };
  private places: { rect: Rect; run: () => void }[] = [];

  constructor(
    private readonly desk: McpDesk,
    private readonly hooks: McpLayerHooks,
  ) {}

  private get server(): McpServer | undefined {
    return this.name === null ? undefined : this.desk.server(this.name);
  }

  private show(name: string | null): void {
    if (this.name === null) this.listAt = { index: this.index, first: this.first };
    this.name = name;
    ({ index: this.index, first: this.first } = name === null ? this.listAt : { index: 0, first: 0 });
    this.editor.set("");
  }

  private listEntries(theme: Theme, bg: number, width: number): Entry[] {
    const { list, problem, loading } = this.desk;
    const faint = theme.on("overlay1", bg);
    const say = (text: string, style: number): Entry[] => wrapText(text, width, style).map((line) => ({ text: line.map((part) => part.text).join(""), style }));
    if (problem) return say(problem, theme.on("red", bg));
    if (!list) return loading ? say(tr("mcp.loading"), faint) : [];
    if (list.servers.length === 0) return say(tr("mcp.no_servers"), faint);
    return [
      ...list.servers.flatMap((server): Entry[] => {
        const { text, tone } = mcpStatus(server);
        const run = () => this.show(server.name);
        const more = server.status === "connected" ? ` · ${tr("mcp.tool_count", { count: server.tools.length })}` : server.error ? ` · ${server.error}` : "";
        return [
          { text: server.name, style: theme.on("text", bg), run },
          { text: `  ${text}${more}`, style: theme.on(TONE[tone], bg) },
        ];
      }),
      ...list.problems.flatMap((text) => say(text, theme.on("yellow", bg))),
    ];
  }

  private serverEntries(server: McpServer, theme: Theme, bg: number, width: number): Entry[] {
    const { desk } = this;
    const { name, status } = server;
    const { text, tone } = mcpStatus(server);
    const faint = theme.on("overlay1", bg);
    const say = (words: string, style: number): Entry[] => wrapText(words, width, style).map((line) => ({ text: line.map((part) => part.text).join(""), style }));
    const act = (label: string, run: () => void): Entry => ({ text: `› ${label}`, style: theme.on("accent", bg), run });
    const page = desk.pages.get(name);
    const live = server.usable && status !== "disabled";
    return [
      ...say(`${text} · ${mcpScope(server.scope)}`, theme.on(TONE[tone], bg)),
      ...(server.sign_in_error ? say(server.sign_in_error, theme.on("red", bg)) : []),
      ...(server.error ? say(server.error, theme.on("red", bg)) : []),
      ...(server.target ? say(server.target, faint) : []),
      ...(server.path ? say(`${tr("mcp.defined_in")} ${server.path}`, faint) : []),
      ...(page ? [...say(tr("mcp.sign_in_address"), theme.on("text", bg)), ...say(page, theme.on("blue", bg)), act(tr("mcp.copy_address"), () => this.hooks.copy(page))] : []),
      ...(live && server.sign_in && !(server.sign_in === "claudeai" && status === "connected") ? [act(tr(status === "needs-auth" ? "mcp.sign_in" : "mcp.sign_in_again"), () => void desk.signIn(name))] : []),
      ...(live ? [act(tr("mcp.reconnect"), () => void desk.reconnect(name))] : []),
      ...(status === "connected" && server.sign_in ? [act(tr("mcp.sign_out"), () => void desk.signOut(name))] : []),
      ...(live ? [act(tr("mcp.turn_off"), () => void desk.toggle(name, false))] : []),
      ...(status === "disabled" ? [act(tr("mcp.turn_on"), () => void desk.toggle(name, true))] : []),
      ...(status === "connected" ? (server.tools.length === 0 ? say(tr("mcp.no_tools"), faint) : [{ text: tr("mcp.tools"), style: theme.on("text", bg, 1) }, ...server.tools.flatMap((tool) => [...say([tool.name, ...mcpToolMarks(tool)].join(" · "), theme.on("text", bg)), ...say(tool.full_name, faint)])]) : []),
    ];
  }

  draw(grid: Grid, area: Rect, theme: Theme): void {
    const narrow = area.width < 64;
    const width = narrow ? area.width : Math.min(area.width - 4, 90);
    const bg = theme.color("panel_bg");
    const inner = width - 4;
    this.places = [];
    const server = this.server;
    if (this.name !== null && !server) this.show(null);
    if (server?.signing) return this.drawSigning(grid, area, theme, server, width, narrow);
    this.entries = server ? this.serverEntries(server, theme, bg, inner) : this.listEntries(theme, bg, inner);
    const height = Math.min(area.height - (narrow ? 0 : 2), Math.max(6, this.entries.length + 2));
    const box = frame(grid, area, width, narrow ? area.height : height, server ? server.name : tr("mcp.servers"), theme, narrow);
    this.box = box;
    this.room = box.height - 2;
    grid.cursor = null;
    const chosen = this.runnable();
    this.index = Math.max(0, Math.min(chosen.length - 1, this.index));
    const at = chosen[this.index];
    this.first = Math.max(0, Math.min(this.first, this.entries.length - this.room));
    for (let line = 0; line < this.room; line += 1) {
      const entry = this.entries[this.first + line];
      if (!entry) break;
      const y = box.y + 1 + line;
      const look = entry.run && this.first + line === at ? theme.chosen() : entry.style;
      const rect = { x: box.x + 1, y, width: box.width - 2, height: 1 };
      if (entry.run && this.first + line === at) grid.fill(rect, look);
      grid.put(box.x + 2, y, cut(entry.text, inner), look);
      const run = entry.run ?? (server ? undefined : this.entries[this.first + line - 1]?.run);
      if (run) this.places.push({ rect, run });
    }
    if (this.first + this.room < this.entries.length) grid.put(box.x + box.width - 4, box.y + box.height - 1, " ↓ ", theme.on("overlay1", bg));
  }

  private drawSigning(grid: Grid, area: Rect, theme: Theme, server: McpServer, width: number, narrow: boolean): void {
    const bg = theme.color("panel_bg");
    const faint = theme.on("overlay1", bg);
    const inner = width - 4;
    const plain = (text: string, style: number): Entry[] => wrapText(text, inner, style).map((line) => ({ text: line.map((part) => part.text).join(""), style }));
    const signIn = this.desk.signIns.get(server.name);
    const url = signIn?.url ?? null;
    const paste = server.sign_in === "oauth";
    const top = plain(tr(!url ? "mcp.finish_in_browser" : signIn?.opened ? "mcp.browser_opened" : "mcp.sign_in_address"), theme.on("text", bg));
    const address = url ? plain(url, theme.on("blue", bg)) : [];
    const bottom = [...(paste ? plain(tr("mcp.paste_help"), theme.on("text", bg)) : []), ...(paste ? [{ text: "", style: theme.on("text", theme.color("surface0")) }] : []), ...plain(tr("tui.keys_sign_in"), faint)];
    const wanted = top.length + address.length + bottom.length + 2;
    const box = frame(grid, area, width, narrow ? area.height : Math.min(area.height - 2, wanted), server.name, theme, narrow);
    this.box = box;
    this.entries = address;
    this.room = Math.max(1, box.height - 2 - top.length - bottom.length);
    this.first = Math.max(0, Math.min(this.first, address.length - this.room));
    let y = box.y + 1;
    for (const { text, style } of [...top, ...address.slice(this.first, this.first + this.room)]) grid.put(box.x + 2, y++, text, style);
    if (this.first + this.room < address.length) grid.put(box.x + box.width - 4, y - 1, " ↓ ", faint);
    y = box.y + box.height - 1 - bottom.length;
    grid.cursor = null;
    const fieldAt = paste ? bottom.findIndex(({ text }) => text === "") : -1;
    bottom.forEach(({ text, style }, index) => {
      if (index !== fieldAt) return void grid.put(box.x + 2, y + index, text, style);
      grid.fill({ x: box.x + 1, y: y + index, width: box.width - 2, height: 1 }, style);
      const { rows, row, col } = this.editor.rows(inner);
      grid.put(box.x + 2, y + index, this.editor.text ? "•".repeat(textWidth(rows[row]!.text)) : cut(tr("tui.paste_address_enter"), inner), this.editor.text ? style : theme.on("overlay1", theme.color("surface0")));
      grid.cursor = { x: Math.min(box.x + 2 + col, box.x + box.width - 2), y: y + index, shape: 6 };
    });
  }

  private runnable(): number[] {
    return this.entries.flatMap(({ run }, index) => (run ? [index] : []));
  }

  private move(by: number): void {
    const lines = this.runnable();
    const next = this.index + by;
    if (next < 0 || next >= lines.length) {
      this.first += by;
      return;
    }
    this.index = next;
    const at = lines[next]!;
    if (at < this.first) this.first = next === 0 ? 0 : at;
    else if (at + 1 >= this.first + this.room) this.first = at + 2 - this.room;
  }

  private back(): void {
    if (this.name === null) this.hooks.close();
    else this.show(null);
  }

  private send(): void {
    const name = this.name!;
    const { text } = this.editor;
    if (text.trim()) void this.desk.finish(name, text).then((ok) => ok && this.editor.set(""));
  }

  key(press: KeyPress): void {
    const { key, mods } = press;
    const server = this.server;
    if (mods.ctrl && key === "c") return this.hooks.close();
    if (key === "esc") {
      return this.back();
    }
    if (server?.signing) {
      const url = this.desk.signIns.get(server.name)?.url;
      if (mods.ctrl && key === "y") return void (url && this.hooks.copy(url));
      if (mods.ctrl && key === "x") return void this.desk.cancel(server.name);
      if (key === "enter") return this.send();
      if (key === "up" || key === "down") this.first += key === "up" ? -1 : 1;
      else if (key === "pageup" || key === "pagedown") this.first += key === "pageup" ? -this.room : this.room;
      else this.editor.key(press);
      return;
    }
    if (key === "backspace") return this.back();
    if (key === "enter") this.entries[this.runnable()[this.index] ?? -1]?.run?.();
    else if (key === "down" || (mods.ctrl && key === "n") || (key === "tab" && !mods.shift)) this.move(1);
    else if (key === "up" || (mods.ctrl && key === "p") || key === "tab") this.move(-1);
    else if (key === "pageup" || key === "pagedown") this.first += key === "pageup" ? -this.room : this.room;
  }

  paste(text: string): void {
    if (this.server?.signing) this.editor.insert(text.replace(/\s+/g, ""));
  }

  mouse({ action, direction, x, y }: MousePress): void {
    if (action === "wheel") {
      this.first += direction === "up" ? -2 : 2;
      return;
    }
    if (action !== "up") return;
    const hit = this.places.find(({ rect }) => inside(rect, x, y));
    if (hit) hit.run();
    else if (!inside(this.box, x, y) || (y === this.box.y && x >= this.box.x + this.box.width - 6)) this.hooks.close();
  }
}
