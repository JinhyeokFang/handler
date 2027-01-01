import type { Terminal } from "@xterm/xterm";
import { continued, GraphicsBoard, GraphicsReader, IMAGE_MAX_BYTES, imageBytes, numberOf, placedCells, placeholderCell, pngSize, Refused, type GraphicsCommand, type GraphicsImage, type GraphicsPlacement, type PlaceholderCell } from "@handler/shared/kitty";
import { AFTER_IMAGE, moveAfterImage, Playback } from "@handler/shared/kitty-animation";

const RETIRE_MS = 120;
const LEAST_BEAT_MS = 16;
const UNSEEN_BEAT_MS = 500;
const CANVAS_MAX_BYTES = 256 * 1024 * 1024;

interface Animation {
  play: Playback;
  frames: OffscreenCanvas[];
}

interface DrawnImage extends GraphicsImage {
  bitmap: ImageBitmap | OffscreenCanvas | null;
  animation?: Animation;
}

type Placement = GraphicsPlacement<DrawnImage>;

interface RenderedCell {
  _core: { _renderService?: { dimensions: { css: { cell: { width: number; height: number } } } } };
}

interface ColoredCell {
  getChars(): string;
  getFgColor(): number;
  extended?: { underlineColor: number };
}

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let at = 0; at < text.length; at += 1) bytes[at] = text.charCodeAt(at);
  return bytes;
}

async function inflated(bytes: Uint8Array<ArrayBuffer>, most: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  const pieces: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > most) {
      await reader.cancel();
      throw new Refused("EINVAL: invalid data");
    }
    pieces.push(value);
  }
  const out = new Uint8Array(length);
  let at = 0;
  for (const piece of pieces) {
    out.set(piece, at);
    at += piece.length;
  }
  return out;
}

function withAlpha(bytes: Uint8Array, pixels: number): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(pixels * 4);
  for (let at = 0; at < pixels; at += 1) {
    out[at * 4] = bytes[at * 3]!;
    out[at * 4 + 1] = bytes[at * 3 + 1]!;
    out[at * 4 + 2] = bytes[at * 3 + 2]!;
    out[at * 4 + 3] = 255;
  }
  return out;
}

async function decode({ control, payload }: GraphicsCommand): Promise<ImageBitmap> {
  const format = numberOf(control, "f", 32);
  const width = numberOf(control, "s");
  const height = numberOf(control, "v");
  if (format === 100) {
    const size = pngSize(payload);
    if (!size) throw new Refused("EINVAL: invalid data");
    imageBytes(size.width, size.height, format);
    return createImageBitmap(new Blob([bytesOf(payload)], { type: "image/png" }));
  }
  const needed = imageBytes(width, height, format);
  const raw = bytesOf(payload);
  const bytes = control.o === "z" ? await inflated(raw, control.a === "f" ? IMAGE_MAX_BYTES : needed) : raw;
  if (bytes.length < needed) throw new Refused("ENODATA: insufficient data");
  const pixels = format === 24 ? withAlpha(bytes, width * height) : new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, needed);
  return createImageBitmap(new ImageData(pixels, width, height));
}

export class TerminalImages {
  private readonly reader = new GraphicsReader();
  private readonly layer = document.createElement("div");
  private readonly canvases = new Map<Placement, HTMLCanvasElement>();
  private readonly retired = new Set<HTMLCanvasElement>();
  private cells: HTMLCanvasElement | null = null;
  private readonly board: GraphicsBoard<DrawnImage>;
  private decoding = 0;
  private work = Promise.resolve();
  private frame = 0;
  private beat: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly term: Terminal) {
    this.layer.className = "terminal-images";
    this.board = new GraphicsBoard<DrawnImage>(
      {
        mark: () => term.registerMarker(0),
        column: () => term.buffer.active.cursorX,
        top: () => term.buffer.active.baseY,
        rows: () => term.rows,
        alternate: () => term.buffer.active.type === "alternate",
        cell: () => {
          const { width, height } = this.cell();
          return { width: width * devicePixelRatio, height: height * devicePixelRatio };
        },
      },
      () => this.schedule(),
    );
    term.parser.registerCsiHandler(AFTER_IMAGE, (params) => moveAfterImage(term, params));
    term.parser.registerCsiHandler({ final: "J" }, (params) => {
      if (params[0] === 2) this.board.eraseScreen();
      if (params[0] === 3) this.board.erasePast();
      return false;
    });
    term.buffer.onBufferChange(() => this.board.leaveAlternate());
    term.onRender(() => this.arrange());
    term.onScroll(() => this.schedule());
    term.onResize(() => this.schedule());
  }

  measured(): { width: number; height: number } | null {
    const cell = (this.term as unknown as RenderedCell)._core._renderService?.dimensions.css.cell;
    return cell && cell.width > 0 ? cell : null;
  }

  private cell(): { width: number; height: number } {
    return this.measured() ?? { width: 8, height: 16 };
  }

  write(data: string, done: () => void): void {
    const parts = this.reader.read(data);
    if (parts.length === 0) {
      this.term.write("", done);
      return;
    }
    parts.forEach((part, at) => {
      const last = at === parts.length - 1 ? done : undefined;
      if (typeof part === "string") this.term.write(part, last);
      else
        this.term.write("", () => {
          this.run(part);
          last?.();
        });
    });
  }

  clear(): void {
    this.reader.reset();
    this.term.write("", () => this.board.clear());
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    clearTimeout(this.beat);
    this.board.clear();
    this.layer.remove();
  }

  private run(command: GraphicsCommand): void {
    const { control } = command;
    if (control.a === "t") this.store(command);
    else if (control.a === "p") {
      const image = this.board.images.get(numberOf(control, "i"));
      if (image && control.U === "1") this.board.placeVirtual(image, control);
      else if (image) this.board.place(image, control);
      if (image?.animation) this.keepBeat(0);
    } else if (control.a === "f") {
      const image = this.board.images.get(numberOf(control, "i"));
      if (image) this.change(image, () => this.patch(image, command));
    } else if (control.a === "a" || control.a === "c") {
      const image = this.board.images.get(numberOf(control, "i"));
      if (image) this.change(image, async () => (control.a === "a" ? this.steer(image, control) : this.compose(image, control)));
    } else if (control.a === "d") this.board.remove(control);
  }

  private store(command: GraphicsCommand): void {
    const { control } = command;
    const image: DrawnImage = { id: numberOf(control, "i"), number: 0, width: numberOf(control, "s"), height: numberOf(control, "v"), bitmap: this.board.images.get(numberOf(control, "i"))?.bitmap ?? null };
    this.board.store(image);
    this.change(image, async () => {
      image.bitmap = await decode(command);
    });
  }

  private async patch(image: DrawnImage, command: GraphicsCommand): Promise<void> {
    const { control } = command;
    const part = await decode(command);
    if (!image.bitmap) return;
    const frame = numberOf(control, "r", 1);
    if (frame > 1 || numberOf(control, "z")) this.animate(image);
    const { animation } = image;
    if (animation && frame > animation.frames.length) animation.frames.push(this.blankFrame(image, animation, control));
    else animation?.play.setGap(frame, numberOf(control, "z"));
    animation?.play.edited(frame);
    const surface = animation ? animation.frames[frame - 1]! : this.surfaceOf(image);
    const context = surface.getContext("2d")!;
    const [x, y] = [numberOf(control, "x"), numberOf(control, "y")];
    if (control.X === "1") context.clearRect(x, y, part.width, part.height);
    context.drawImage(part, x, y);
    this.show(image);
  }

  private surfaceOf(image: DrawnImage): OffscreenCanvas {
    if (image.bitmap instanceof OffscreenCanvas) return image.bitmap;
    const surface = new OffscreenCanvas(image.width, image.height);
    surface.getContext("2d")!.drawImage(image.bitmap!, 0, 0);
    image.bitmap = surface;
    return surface;
  }

  private animate(image: DrawnImage): Animation {
    return (image.animation ??= { play: new Playback(), frames: [this.surfaceOf(image)] });
  }

  private blankFrame(image: DrawnImage, { play, frames }: Animation, control: Record<string, string>): OffscreenCanvas {
    play.add(numberOf(control, "z"));
    const surface = new OffscreenCanvas(image.width, image.height);
    const context = surface.getContext("2d")!;
    const base = frames[numberOf(control, "c") - 1];
    const color = numberOf(control, "Y") >>> 0;
    if (base) context.drawImage(base, 0, 0);
    else if (color) {
      context.fillStyle = `rgb(${color >>> 24} ${(color >>> 16) & 255} ${(color >>> 8) & 255} / ${(color & 255) / 255})`;
      context.fillRect(0, 0, image.width, image.height);
    }
    return surface;
  }

  private steer(image: DrawnImage, control: Record<string, string>): void {
    if (!image.bitmap) return;
    this.animate(image).play.control(control);
    this.show(image);
  }

  private compose(image: DrawnImage, control: Record<string, string>): void {
    if (!image.bitmap) return;
    const { frames } = this.animate(image);
    const [from, to] = [frames[numberOf(control, "r") - 1], frames[numberOf(control, "c") - 1]];
    if (!from || !to) return;
    const [width, height] = [numberOf(control, "w") || image.width, numberOf(control, "h") || image.height];
    const [x, y] = [numberOf(control, "x"), numberOf(control, "y")];
    const context = to.getContext("2d")!;
    if (numberOf(control, "C")) context.clearRect(x, y, width, height);
    context.drawImage(from, numberOf(control, "X"), numberOf(control, "Y"), width, height, x, y, width, height);
    this.show(image);
  }

  private show(image: DrawnImage): void {
    const { animation } = image;
    if (animation) image.bitmap = animation.frames[animation.play.current]!;
    for (const [placement, canvas] of this.canvases) if (placement.image === image) this.paint(placement, canvas);
    if (animation) this.keepBeat(0);
  }

  private keepBeat(wait: number): void {
    clearTimeout(this.beat);
    this.beat = setTimeout(() => this.play(), wait);
  }

  private play(): void {
    const moving = new Set([...this.board.placements, ...this.board.virtual].map(({ image }) => image).filter(({ animation }) => animation));
    if (moving.size === 0) return;
    if (document.hidden || !this.term.element?.offsetParent) return this.keepBeat(UNSEEN_BEAT_MS);
    const now = performance.now();
    let soonest = Infinity;
    for (const image of moving) {
      const { play, frames } = image.animation!;
      const { moved, wait } = play.tick(now);
      if (wait !== null) soonest = Math.min(soonest, wait);
      if (!moved) continue;
      image.bitmap = frames[play.current]!;
      for (const [placement, canvas] of this.canvases) if (placement.image === image) this.paint(placement, canvas);
      if (this.board.virtual.some((placement) => placement.image === image)) this.schedule();
    }
    if (soonest < Infinity) this.keepBeat(Math.max(LEAST_BEAT_MS, soonest));
  }

  private change(image: DrawnImage, work: () => Promise<void>): void {
    this.decoding += 1;
    this.work = this.work
      .then(() => (this.board.images.get(image.id) === image ? work() : undefined))
      .catch((error: unknown) => console.warn("terminal image", error))
      .finally(() => {
        this.decoding -= 1;
        this.schedule();
      });
  }

  private schedule(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.arrange();
    });
  }

  private arrange(): void {
    const shown = this.board.shown();
    if (shown.length === 0 && this.canvases.size === 0 && this.board.virtual.length === 0 && !this.cells) return;
    const screen = this.term.element?.querySelector(".xterm-screen");
    if (!screen) return;
    if (this.layer.parentElement !== screen) screen.append(this.layer);
    const cell = this.cell();
    const top = this.term.buffer.active.viewportY;
    const current = new Set(shown);
    for (const [placement, canvas] of this.canvases) if (!current.has(placement)) this.retire(placement, canvas);
    let left = CANVAS_MAX_BYTES;
    for (const [below, placement] of [...shown.sort((a, b) => a.z - b.z).entries()].reverse()) {
      const row = placement.mark.line - top;
      const canvas = this.canvases.get(placement);
      const visible = row < this.term.rows && row + placement.rows > 0 && placement.source.width > 0 && placement.source.height > 0;
      if (!placement.image.bitmap) continue;
      const { width, height } = this.sizeOf(placement, cell);
      const pixels = this.pixelsOf(placement, { width, height });
      if (visible) left -= pixels.width * pixels.height * 4;
      if (!visible || left < 0) {
        canvas?.remove();
        this.canvases.delete(placement);
        continue;
      }
      const drawn = canvas ?? this.draw(placement, pixels);
      if (drawn.width !== pixels.width || drawn.height !== pixels.height) this.paint(placement, drawn, pixels);
      drawn.style.width = `${width}px`;
      drawn.style.height = `${height}px`;
      drawn.style.zIndex = String(below);
      drawn.style.transform = `translate(${placement.column * cell.width + placement.offset.x / devicePixelRatio}px, ${row * cell.height + placement.offset.y / devicePixelRatio}px)`;
      if (placement.z < 0) this.cutText(placement, drawn, cell);
    }
    this.arrangeCells(cell, top);
    if (this.decoding === 0) this.dropRetired();
  }

  private arrangeCells(cell: { width: number; height: number }, top: number): void {
    if (this.board.virtual.length === 0) {
      this.cells?.remove();
      this.cells = null;
      return;
    }
    if (!this.cells) {
      this.cells = document.createElement("canvas");
      this.layer.prepend(this.cells);
    }
    const { cols, rows } = this.term;
    const canvas = this.cells;
    canvas.width = Math.round(cols * cell.width * devicePixelRatio);
    canvas.height = Math.round(rows * cell.height * devicePixelRatio);
    canvas.style.width = `${cols * cell.width}px`;
    canvas.style.height = `${rows * cell.height}px`;
    const context = canvas.getContext("2d")!;
    context.scale(devicePixelRatio, devicePixelRatio);
    context.fillStyle = this.term.options.theme?.background ?? "#000";
    for (let row = 0; row < rows; row += 1) {
      const line = this.term.buffer.active.getLine(top + row);
      let before: PlaceholderCell | null = null;
      for (let column = 0; line && column < cols; column += 1) {
        const found = line.getCell(column) as unknown as ColoredCell | undefined;
        const read = found ? placeholderCell(found.getChars(), found.getFgColor(), Math.max(0, found.extended?.underlineColor ?? 0) & 0xffffff) : null;
        before = read && continued(read, before);
        if (before) this.drawCell(context, before, column * cell.width, row * cell.height, cell);
      }
    }
  }

  private drawCell(context: CanvasRenderingContext2D, part: PlaceholderCell, x: number, y: number, cell: { width: number; height: number }): void {
    const placement = this.board.virtualFor(part);
    const bitmap = placement?.image.bitmap;
    context.fillRect(x, y, cell.width, cell.height);
    if (!placement || !bitmap) return;
    const pixels = { width: cell.width * devicePixelRatio, height: cell.height * devicePixelRatio };
    const { columns, rows } = placedCells(placement.image, placement.control, pixels);
    const box = { width: columns * cell.width, height: rows * cell.height };
    const scale = Math.min(box.width / bitmap.width, box.height / bitmap.height);
    const left = x - part.column! * cell.width + (box.width - bitmap.width * scale) / 2;
    const above = y - part.row! * cell.height + (box.height - bitmap.height * scale) / 2;
    context.save();
    context.beginPath();
    context.rect(x, y, cell.width, cell.height);
    context.clip();
    context.drawImage(bitmap, left, above, bitmap.width * scale, bitmap.height * scale);
    context.restore();
  }

  private sizeOf(placement: Placement, cell: { width: number; height: number }): { width: number; height: number } {
    const { asked, source, columns, rows } = placement;
    if (!asked.columns && !asked.rows) return { width: source.width / devicePixelRatio, height: source.height / devicePixelRatio };
    const width = asked.columns ? columns * cell.width : (rows * cell.height * source.width) / source.height;
    const height = asked.rows ? rows * cell.height : (columns * cell.width * source.height) / source.width;
    return { width, height };
  }

  private pixelsOf({ source }: Placement, shown: { width: number; height: number }): { width: number; height: number } {
    return { width: Math.max(1, Math.min(source.width, Math.ceil(shown.width * devicePixelRatio))), height: Math.max(1, Math.min(source.height, Math.ceil(shown.height * devicePixelRatio))) };
  }

  private draw(placement: Placement, pixels: { width: number; height: number }): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    this.canvases.set(placement, canvas);
    this.paint(placement, canvas, pixels);
    this.layer.append(canvas);
    return canvas;
  }

  private paint(placement: Placement, canvas: HTMLCanvasElement, pixels: { width: number; height: number } = canvas): void {
    const { x, y, width, height } = placement.source;
    const size = { width: pixels.width, height: pixels.height };
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d")!;
    context.imageSmoothingQuality = "high";
    context.drawImage(placement.image.bitmap!, x, y, width, height, 0, 0, size.width, size.height);
  }

  private cutText(placement: Placement, canvas: HTMLCanvasElement, cell: { width: number; height: number }): void {
    this.paint(placement, canvas);
    const context = canvas.getContext("2d")!;
    const size = this.sizeOf(placement, cell);
    const across = (cell.width * canvas.width) / size.width;
    const down = (cell.height * canvas.height) / size.height;
    const buffer = this.term.buffer.active;
    const above = Math.max(0, buffer.viewportY - placement.mark.line);
    const rows = Math.min(placement.rows, buffer.viewportY + this.term.rows - placement.mark.line);
    const columns = Math.min(placement.columns, this.term.cols - placement.column);
    for (let row = above; row < rows; row += 1) {
      const line = buffer.getLine(placement.mark.line + row);
      for (let column = 0; line && column < columns; column += 1) {
        if (line.getCell(placement.column + column)?.getChars().trim()) context.clearRect(column * across, row * down, across, down);
      }
    }
  }

  private retire(placement: Placement, canvas: HTMLCanvasElement): void {
    this.canvases.delete(placement);
    this.retired.add(canvas);
    setTimeout(() => {
      if (this.decoding === 0) this.dropRetired();
    }, RETIRE_MS);
  }

  private dropRetired(): void {
    for (const canvas of this.retired) canvas.remove();
    this.retired.clear();
  }
}
