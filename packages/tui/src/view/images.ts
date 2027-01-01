import type { IBufferCell, IMarker, Terminal as HeadlessTerminal } from "@xterm/headless";
import { continued, GraphicsBoard, GraphicsReader, numberOf, placedCells, placeholderCell, type GraphicsCommand, type GraphicsImage, type PlaceholderCell } from "@handler/shared/kitty";
import type { Grid, Rect } from "../grid.js";
import { Picture, type PicturePlace, type Size } from "../pictures/picture.js";

interface PaneImage extends GraphicsImage {
  picture: Picture;
}

interface ColoredCell {
  getChars(): string;
  getFgColor(): number;
  extended?: { underlineColor: number };
}

export interface Drawing {
  draws(): boolean;
  cell(): Size;
}

export class PaneImages {
  private readonly reader = new GraphicsReader();
  private readonly board: GraphicsBoard<PaneImage>;

  constructor(
    private readonly term: HeadlessTerminal,
    private readonly drawing: Drawing,
    private readonly again: () => void,
  ) {
    this.board = new GraphicsBoard<PaneImage>({
      mark: () => term.registerMarker(0) as IMarker,
      column: () => term.buffer.active.cursorX,
      top: () => term.buffer.active.baseY,
      rows: () => term.rows,
      alternate: () => term.buffer.active.type === "alternate",
      cell: () => drawing.cell(),
    });
    term.parser.registerCsiHandler({ final: "J" }, (params) => {
      if (params[0] === 2) this.board.eraseScreen();
      if (params[0] === 3) this.board.erasePast();
      return false;
    });
    term.buffer.onBufferChange(() => this.board.leaveAlternate());
  }

  write(data: string, done: () => void): void {
    const parts = this.reader.read(data);
    if (parts.length === 0) return this.term.write("", done);
    parts.forEach((part, at) => {
      const last = at === parts.length - 1 ? done : undefined;
      if (typeof part === "string") this.term.write(part, last);
      else
        this.term.write("", () => {
          if (this.drawing.draws()) this.run(part);
          last?.();
        });
    });
  }

  forgetRest(): void {
    this.reader.reset();
  }

  clear(): void {
    for (const { picture } of this.board.images.values()) picture.dead = true;
    this.board.clear();
  }

  private run(command: GraphicsCommand): void {
    const { control } = command;
    const id = numberOf(control, "i");
    const image = this.board.images.get(id);
    if (control.a === "t") {
      if (image) image.picture.dead = true;
      const [width, height] = [numberOf(control, "s"), numberOf(control, "v")];
      if (width > 0 && height > 0) this.board.store({ id, number: 0, width, height, picture: new Picture(width, height, command, this.again) });
    } else if (control.a === "d") for (const gone of this.board.remove(control)) gone.picture.dead = true;
    else if (!image) return;
    else if (control.a === "p" && control.U === "1") this.board.placeVirtual(image, control);
    else if (control.a === "p") this.board.place(image, control);
    else if (control.a === "f" || control.a === "a" || control.a === "c") image.picture.add(command);
  }

  draw(grid: Grid, area: Rect, top: number, left: number): void {
    const cell = this.drawing.cell();
    for (const placement of this.board.shown().sort((a, b) => a.z - b.z)) {
      const { image, asked, source, offset, columns, rows, mark, column, z } = placement;
      if (source.width <= 0 || source.height <= 0) continue;
      const shown = {
        width: asked.columns ? columns * cell.width : asked.rows ? (rows * cell.height * source.width) / source.height : source.width,
        height: asked.rows ? rows * cell.height : asked.columns ? (columns * cell.width * source.height) / source.width : source.height,
      };
      grid.picture({ picture: image.picture, x: area.x + column - left, y: area.y + mark.line - top, columns, rows, shown, offset, source, z }, area);
    }
    if (this.board.virtual.length > 0) this.drawCells(grid, area, top, left, cell);
  }

  private drawCells(grid: Grid, area: Rect, top: number, left: number, cell: Size): void {
    const places = new Map<string, PicturePlace>();
    const marked = new Map<PicturePlace, [number, number][]>();
    for (let y = 0; y < area.height; y += 1) {
      const line = this.term.buffer.active.getLine(top + y);
      let before: PlaceholderCell | null = null;
      for (let x = 0; line && x < area.width; x += 1) {
        const found = line.getCell(left + x) as unknown as (IBufferCell & ColoredCell) | undefined;
        const read = found ? placeholderCell(found.getChars(), found.getFgColor(), Math.max(0, found.extended?.underlineColor ?? 0) & 0xffffff) : null;
        before = read && continued(read, before);
        const placement = before && this.board.virtualFor(before);
        if (!before || !placement) continue;
        const { image, control, id } = placement;
        const at = { x: area.x + x - before.column!, y: area.y + y - before.row! };
        const key = `${image.id} ${id} ${at.x} ${at.y}`;
        let place = places.get(key);
        if (!place) {
          const { columns, rows } = placedCells(image, control, cell);
          const scale = Math.min((columns * cell.width) / image.width, (rows * cell.height) / image.height);
          const size = { columns: Math.max(1, Math.round((image.width * scale) / cell.width)), rows: Math.max(1, Math.round((image.height * scale) / cell.height)) };
          const offset = { x: Math.floor((columns - size.columns) / 2) * cell.width, y: Math.floor((rows - size.rows) / 2) * cell.height };
          place = { picture: image.picture, ...at, columns, rows, shown: { width: size.columns * cell.width, height: size.rows * cell.height }, offset, source: { x: 0, y: 0, width: image.width, height: image.height }, z: 0 };
          places.set(key, place);
          marked.set(place, []);
        }
        if (before.column! < place.columns && before.row! < place.rows) marked.get(place)!.push([area.x + x, area.y + y]);
      }
    }
    for (const [place, cells] of marked) for (const [x, y] of cells) grid.mark(place, x, y);
  }
}
