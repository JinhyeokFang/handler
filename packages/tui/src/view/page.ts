import { nameOf } from "@handler/shared/talk/home";
import { tr } from "@handler/shared/i18n";
import { AGENT_UI_METHODS, type AgentUiWorkResult, type PaneInfo } from "@handler/shared";
import type { Grid, Rect } from "../grid.js";
import type { KeyPress, MousePress } from "../input.js";
import { drawLine, tidy, wrapText, type Line } from "../lines.js";
import type { Theme } from "../theme.js";
import { cut } from "../width.js";

type Ask = (method: string, params: Record<string, unknown>) => Promise<Record<string, any>>;
type Tone = "plain" | "added" | "removed" | "place" | "faint";

interface PageHost {
  ask: Ask;
  worker(tabId: string): PaneInfo | undefined;
  draw(): void;
}

interface SideParams {
  view: string;
  of_tab_id: string;
  folder: string;
  file?: string;
}

interface ShownItem {
  kind: "image" | "doc" | "diff" | "text" | "cmd";
  src: string;
  snap?: string;
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const AGAIN_MS = 5_000;
const GROWS = new Set(["files", "tasks"]);
const MOST_LINES = 5_000;
const MOST_BYTES = 512 * 1024;
const MARKS = { completed: "✓", in_progress: "▸", pending: "○" } as const;

const toneOf = (line: string): Tone => (/^(diff --git|@@|\+\+\+|---)/.test(line) ? "place" : line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : "plain");

export class PageView {
  private rows: { text: string; tone: Tone }[] = [];
  private lines: Line[] = [];
  private laidFor = "";
  private offset = 0;
  private height = 1;
  private readAt = 0;
  private reading = false;
  private drawnAt = 0;
  private version = 0;
  private from = "";

  constructor(
    private pane: PaneInfo,
    private readonly host: PageHost,
  ) {}

  private async read(): Promise<{ text: string; tone: Tone }[]> {
    const params = this.pane.plugin!.params as SideParams;
    const kept = this.pane.plugin!.kept as { folder?: string; state?: { path?: string | null } | null } | undefined;
    const folder = kept?.folder ?? params.folder;
    const { ask } = this.host;
    const plain = (text: string, tone: (line: string) => Tone = () => "plain") => text.split("\n").slice(0, MOST_LINES).map((line) => ({ text: tidy(line.replaceAll("\t", "  ")), tone: tone(line) }));
    if (params.view === "folder") {
      const path = kept?.state?.path ?? params.file;
      if (path) {
        const file = await ask("ext.fs.read", { path, max_bytes: MOST_BYTES });
        if (!file.binary) return plain(String(file.text ?? ""));
      } else {
        const { files } = await ask("ext.fs.tree", { root: folder });
        return plain((files as string[]).join("\n"));
      }
    }
    if (params.view === "document") {
      const file = await ask("ext.fs.read", { path: params.file, max_bytes: MOST_BYTES });
      return file.binary ? [] : plain(String(file.text ?? ""));
    }
    if (params.view === "files") {
      const answer = await ask("plugin.pane.call", { plugin_id: "handler.side", entrypoint: "side", args: ["list", params.of_tab_id], wait: true });
      const { items } = JSON.parse(String(answer.stdout)) as { items: ShownItem[] };
      const item = items[(kept?.state as { index?: number } | null | undefined)?.index ?? items.length - 1] ?? items.at(-1);
      if (!item || (item.kind !== "text" && item.kind !== "diff")) return [];
      const file = await ask("ext.fs.read", { path: item.snap ?? item.src, max_bytes: MOST_BYTES });
      return plain(String(file.text ?? "").replace(ANSI, ""), item.kind === "diff" ? toneOf : undefined);
    }
    if (params.view === "changes") return plain(String((await ask("ext.git.workdiff", { root: folder })).diff), toneOf);
    if (params.view === "tasks") {
      const worker = this.host.worker(params.of_tab_id);
      const { panes } = (await ask(AGENT_UI_METHODS.work, {})) as unknown as AgentUiWorkResult;
      const work = panes.find(({ pane_id }) => pane_id === worker?.pane_id)?.work;
      const rows = [...(work?.plan ?? []).map(({ status, text }) => ({ text: `${MARKS[status]} ${text}`, tone: (status === "completed" ? "faint" : "plain") as Tone })), ...(work?.tasks ?? []).map(({ name, status }) => ({ text: `· ${name} — ${status}`, tone: "plain" as Tone }))];
      return rows.length > 0 ? rows : [{ text: tr("tui.no_tasks"), tone: "faint" }];
    }
    return [];
  }

  private get readable(): boolean {
    const plugin = this.pane.plugin;
    return plugin?.plugin_id === "handler.side" && plugin.entrypoint_id === "view" && ["folder", "changes", "tasks", "files", "document"].includes((plugin.params as SideParams).view);
  }

  private load(): void {
    const from = JSON.stringify([this.pane.plugin?.params, this.pane.plugin?.kept]);
    if (from !== this.from) this.offset = 0;
    else if (Date.now() - this.readAt < AGAIN_MS) return;
    if (this.reading) return;
    this.from = from;
    this.reading = true;
    void this.read()
      .catch((error: Error & { code?: string }) => [{ text: error.code === "no_changes" ? tr("tui.no_changes") : error.message, tone: "faint" as Tone }])
      .then((rows) => {
        this.rows = rows;
        this.version += 1;
        this.reading = false;
        this.readAt = Date.now();
        this.host.draw();
        if (GROWS.has((this.pane.plugin!.params as SideParams).view)) setTimeout(() => Date.now() - this.drawnAt < 2 * AGAIN_MS && this.host.draw(), AGAIN_MS).unref();
      });
  }

  draw(grid: Grid, area: Rect, theme: Theme, pane: PaneInfo): void {
    this.pane = pane;
    this.drawnAt = Date.now();
    const { plugin } = pane;
    const title = [plugin?.title ?? pane.label ?? nameOf(pane.cwd ?? ""), plugin?.badge?.text].filter(Boolean).join(" · ");
    grid.put(area.x + 1, area.y, cut(title, area.width - 2), theme.accent);
    const top = { ...area, y: area.y + 2, height: area.height - 2 };
    if (this.readable) this.load();
    if (top.height < 1) return;
    if (!this.readable || (this.version > 0 && this.rows.length === 0)) {
      wrapText(tr("tui.see_it_in_the_window"), area.width - 2, theme.faint).slice(0, top.height).forEach((line, at) => drawLine(grid, top.x + 1, top.y + at, line, area.width - 2));
      return;
    }
    const laid = `${this.version} ${area.width}`;
    if (laid !== this.laidFor) {
      const styles: Record<Tone, number> = { plain: theme.on("text"), added: theme.on("green"), removed: theme.on("red"), place: theme.accent, faint: theme.faint };
      this.lines = this.rows.flatMap(({ text, tone }) => wrapText(text || " ", area.width - 2, styles[tone]));
      this.laidFor = laid;
    }
    this.height = top.height;
    this.move(0);
    this.lines.slice(this.offset, this.offset + top.height).forEach((line, at) => drawLine(grid, top.x + 1, top.y + at, line, area.width - 2));
  }

  private move(by: number): void {
    this.offset = Math.max(0, Math.min(this.lines.length - this.height, this.offset + by));
  }

  key({ key }: KeyPress): void {
    const page = Math.max(1, this.height - 1);
    const by = ({ up: -1, k: -1, down: 1, j: 1, pageup: -page, b: -page, pagedown: page, " ": page, space: page, home: -Infinity, end: Infinity } as Record<string, number>)[key];
    if (by === undefined) return;
    this.move(by);
    this.host.draw();
  }

  mouse({ direction }: MousePress, lines: number): void {
    this.move(direction === "up" ? -lines : lines);
    this.host.draw();
  }
}
