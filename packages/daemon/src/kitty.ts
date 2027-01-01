import { closeSync, constants, existsSync, fstatSync, openSync, readSync, realpathSync, unlinkSync } from "node:fs";
import { sep } from "node:path";
import { tmpdir } from "node:os";
import { deflateSync, inflateSync } from "node:zlib";
import { afterImageText, FrameLog, FRAMES_MAX_CHARS } from "@handler/shared/kitty-animation";
import { readSharedMemory } from "./shared-memory.js";
import { commandText, GraphicsBoard, GraphicsReader, IMAGE_MAX_BYTES, imageBytes, numberOf, placedCells, pngSize, Refused, type GraphicsCommand, type GraphicsImage, type GraphicsScreen } from "@handler/shared/kitty";

const FIRST_OWN_ID = 0x80000000;
const IMAGE_LEAST_BYTES = 1024;
const CHUNKS_MAX_CHARS = Math.ceil(IMAGE_MAX_BYTES / 3) * 4;
const TEMP_MARK = "tty-graphics-protocol";
const PNG = 100;
const KEPT_PATCHES = 400;
const PATCHES_MAX_CHARS = IMAGE_MAX_BYTES / 4;
const FLATTEN_AFTER = 64;
const PLACEMENT_KEYS = ["p", "x", "y", "w", "h", "X", "Y", "c", "r", "z", "U"];

export interface CellPixels {
  width: number;
  height: number;
}

export interface GraphicsStep {
  text: string;
  drawn?: () => void;
}

interface StoredImage extends GraphicsImage {
  format: number;
  compressed: boolean;
  payload: string;
  patches: Patch[];
  frames?: FrameLog;
}

interface Patch extends Pixels {
  x: number;
  y: number;
  replace: boolean;
}

type Pixels = Pick<StoredImage, "width" | "height" | "format" | "compressed" | "payload">;

function readMedium(control: Record<string, string>, payload: string, whole: number): Buffer {
  const path = Buffer.from(payload, "base64").toString("utf8");
  if (control.t === "s") {
    const data = readSharedMemory(path, numberOf(control, "O"), numberOf(control, "S") || whole, IMAGE_MAX_BYTES);
    if (!data) throw new Refused("EINVAL: invalid data");
    return data;
  }
  let file: number;
  try {
    file = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    throw new Refused("EINVAL: invalid data");
  }
  try {
    const stat = fstatSync(file);
    if (!stat.isFile()) throw new Refused("EINVAL: invalid data");
    const offset = numberOf(control, "O");
    const size = Math.min(numberOf(control, "S") || stat.size - offset, stat.size - offset);
    if (size <= 0 || size > IMAGE_MAX_BYTES) throw new Refused("EINVAL: invalid data");
    const data = Buffer.alloc(size);
    readSync(file, data, 0, size, offset);
    return data;
  } finally {
    closeSync(file);
    if (control.t === "t") removeTemporary(path);
  }
}

function removeTemporary(path: string): void {
  try {
    const real = realpathSync(path);
    if (real.includes(TEMP_MARK) && [tmpdir(), "/tmp", "/var/tmp"].some((folder) => existsSync(folder) && real.startsWith(realpathSync(folder) + sep))) unlinkSync(real);
  } catch {
    return;
  }
}

function rawPixels({ payload, compressed }: Pixels): Buffer {
  const bytes = Buffer.from(payload, "base64");
  return compressed ? inflateSync(bytes) : bytes;
}

function patchChars(image: StoredImage): number {
  return image.patches.reduce((sum, patch) => sum + patch.payload.length, 0);
}

function flatten(image: StoredImage): void {
  if (image.format === PNG || image.patches.some((patch) => patch.format === PNG)) {
    image.patches = image.patches.slice(-KEPT_PATCHES);
    while (patchChars(image) > PATCHES_MAX_CHARS) image.patches.splice(0, Math.ceil(image.patches.length / 2));
    return;
  }
  const step = image.format / 8;
  const base = rawPixels(image);
  const covering = image.patches.findLastIndex((patch) => (patch.replace || patch.format === 24) && patch.width === image.width && patch.height === image.height);
  for (const patch of image.patches.slice(Math.max(0, covering))) {
    const pixels = rawPixels(patch);
    const own = patch.format / 8;
    const copied = own === step && (patch.replace || own === 3);
    for (let row = 0; row < Math.min(patch.height, image.height - patch.y); row += 1) {
      if (copied) {
        const from = row * patch.width * own;
        pixels.copy(base, ((patch.y + row) * image.width + patch.x) * step, from, from + Math.min(patch.width, image.width - patch.x) * own);
        continue;
      }
      for (let column = 0; column < Math.min(patch.width, image.width - patch.x); column += 1) {
        const from = (row * patch.width + column) * own;
        const to = ((patch.y + row) * image.width + patch.x + column) * step;
        const alpha = own === 4 ? pixels[from + 3]! : 255;
        const share = patch.replace ? 1 : alpha / 255;
        for (let channel = 0; channel < 3; channel += 1) base[to + channel] = Math.round(pixels[from + channel]! * share + base[to + channel]! * (1 - share));
        if (step === 4) base[to + 3] = patch.replace ? alpha : Math.round(alpha + base[to + 3]! * (1 - share));
      }
    }
  }
  image.payload = deflateSync(base, { level: 1 }).toString("base64");
  image.compressed = true;
  image.patches = [];
}

function unpacked(bytes: Buffer, most: number): Buffer {
  try {
    return inflateSync(bytes, { maxOutputLength: most });
  } catch (err) {
    throw new Refused((err as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE" ? "EINVAL: invalid data" : "EINVAL: decompression failed");
  }
}

function weight({ width, height, format }: Pixels): number {
  return Math.max(IMAGE_LEAST_BYTES, imageBytes(width, height, format));
}

function decoded(control: Record<string, string>, payload: string, sharedMemory: boolean, frame = false): Pixels {
  const format = numberOf(control, "f", 32);
  if (![24, 32, PNG].includes(format)) throw new Refused("EINVAL: unsupported format");
  if (!["d", "f", "t", ...(sharedMemory ? ["s"] : [])].includes(control.t ?? "d")) throw new Refused("EINVAL: unsupported medium");
  const compressed = control.o === "z";
  const whole = format === PNG || compressed ? 0 : imageBytes(numberOf(control, "s"), numberOf(control, "v"), format);
  const file = (control.t ?? "d") === "d" ? null : readMedium(control, payload, whole);
  if (format === PNG) {
    const data = compressed ? unpacked(file ?? Buffer.from(payload, "base64"), IMAGE_MAX_BYTES).toString("base64") : (file?.toString("base64") ?? payload);
    const size = pngSize(data);
    if (!size) throw new Refused("EINVAL: invalid data");
    imageBytes(size.width, size.height, format);
    return { ...size, format, compressed: false, payload: data };
  }
  const width = numberOf(control, "s");
  const height = numberOf(control, "v");
  const needed = imageBytes(width, height, format);
  const bytes = compressed ? unpacked(file ?? Buffer.from(payload, "base64"), frame ? IMAGE_MAX_BYTES : needed) : file;
  const length = bytes ? bytes.length : Math.floor((payload.replace(/=+$/, "").length * 3) / 4);
  if (frame && length < needed) throw new Refused("ENODATA: insufficient data");
  if (!frame && length !== needed) throw new Refused("EINVAL: invalid data");
  if (!file) return { width, height, format, compressed, payload };
  return { width, height, format, compressed: true, payload: (compressed ? file : deflateSync(file, { level: 1 })).toString("base64") };
}

export class TerminalGraphics {
  private readonly reader = new GraphicsReader();
  readonly board: GraphicsBoard<StoredImage>;
  private readonly known = new Map<number, StoredImage>();
  private pending: GraphicsCommand | null = null;
  private chunks: string[] = [];
  private held = 0;
  private stored = 0;
  private patched = 0;
  private nextId = FIRST_OWN_ID;

  constructor(
    private readonly screen: GraphicsScreen,
    private readonly cell: () => CellPixels,
    private readonly reply: (text: string) => void,
    private readonly sharedMemory = false,
  ) {
    this.board = new GraphicsBoard(screen);
  }

  read(data: string): GraphicsStep[] {
    const steps: GraphicsStep[] = [];
    for (const part of this.reader.read(data)) {
      if (typeof part === "string") steps.push({ text: part });
      else steps.push(...this.handle(part));
    }
    return steps;
  }

  restore(cursor: { row: number; column: number }, top: number, rows: number): string {
    const shown = this.board.shown().filter(({ mark }) => mark.line >= top && mark.line < top + rows);
    if (this.board.images.size === 0) return "";
    const images = [...this.board.images.values()].map((image) => this.transmit(image) + image.patches.map((patch) => this.patchText(image, patch)).join("") + (image.frames?.restore() ?? "")).join("");
    const placements = shown.map((placement) => `\x1b[${placement.mark.line - top + 1};${placement.column + 1}H${this.put(placement.image, placement.control)}`).join("");
    const virtual = this.board.virtual.map((placement) => this.put(placement.image, placement.control)).join("");
    return `${images}${virtual}${placements}${placements ? `\x1b[${cursor.row + 1};${cursor.column + 1}H` : ""}`;
  }

  private handle(command: GraphicsCommand): GraphicsStep[] {
    const whole = this.gather(command);
    if (!whole) return [];
    const { control } = whole;
    try {
      const steps = this.run(whole);
      if (control.a !== "d" && control.a !== "a") this.answer(control, "OK");
      return steps;
    } catch (err) {
      if (!(err instanceof Refused)) console.error(`terminal image: ${(err as Error).message}`);
      this.answer(control, err instanceof Refused ? err.message : "EINVAL: invalid data");
      return [];
    }
  }

  private gather(command: GraphicsCommand): GraphicsCommand | null {
    if (command.cut) {
      this.forgetChunks();
      return null;
    }
    const more = command.control.m === "1";
    if (this.pending) {
      this.chunks.push(command.payload);
      this.held += command.payload.length;
      if (this.held > CHUNKS_MAX_CHARS) {
        this.answer(this.pending.control, "EINVAL: invalid data");
        this.forgetChunks();
        return null;
      }
      if (more) return null;
      const whole = { control: { ...this.pending.control, ...(command.control.q ? { q: command.control.q } : {}) }, payload: this.chunks.join("") };
      this.forgetChunks();
      return whole;
    }
    if (!more) return command;
    this.pending = command;
    this.chunks = [command.payload];
    this.held = command.payload.length;
    return null;
  }

  private forgetChunks(): void {
    this.pending = null;
    this.chunks = [];
  }

  private answer(control: Record<string, string>, message: string): void {
    const quiet = numberOf(control, "q");
    if (quiet === 2 || (quiet === 1 && message === "OK")) return;
    const names = ["i", "I", "p", ...(control.a === "f" ? ["r"] : [])].filter((key) => /^[0-9]{1,10}$/.test(control[key] ?? "")).map((key) => `${key}=${control[key]}`);
    if (!names.some((name) => name.startsWith("i=") || name.startsWith("I="))) return;
    this.reply(`\x1b_G${names.join(",")};${message}\x1b\\`);
  }

  private run({ control, payload }: GraphicsCommand): GraphicsStep[] {
    const action = control.a ?? "t";
    if (control.i && control.I) throw new Refused("EINVAL: image ID and number are mutually exclusive");
    if (action === "q") {
      decoded(control, payload, this.sharedMemory);
      return [];
    }
    if (action === "t" || action === "T") return this.receive(control, payload, action === "T");
    if (action === "p") {
      const image = this.find(control);
      if (!image) throw new Refused("ENOENT: image not found");
      control.i = String(image.id);
      return this.placed(image, control);
    }
    if (action === "f") return [this.drawFrame(control, payload)];
    if (action === "a" || action === "c") {
      const image = this.find(control);
      if (!image) throw new Refused("ENOENT: image not found");
      control.i = String(image.id);
      return [{ text: action === "a" ? this.framesOf(image).control(control) : this.framesOf(image).compose(control) }];
    }
    if (action === "d") return [this.removed(control)];
    throw new Refused("EINVAL: unsupported action");
  }

  private receive(control: Record<string, string>, payload: string, show: boolean): GraphicsStep[] {
    const id = numberOf(control, "i") || this.nextId++;
    const image: StoredImage = { id, number: numberOf(control, "I"), ...decoded(control, payload, this.sharedMemory), patches: [] };
    if (control.I) control.i = String(id);
    this.unlist(this.known.get(id));
    this.known.set(id, image);
    this.stored += weight(image);
    const forgotten = this.forget(id);
    const stored: GraphicsStep = {
      text: this.transmit(image) + forgotten.map((old) => commandText({ a: "d", d: "I", i: old, q: 2 })).join(""),
      drawn: () => {
        this.board.store(image);
        for (const old of forgotten) this.board.remove({ d: "I", i: String(old) });
      },
    };
    return show ? [stored, ...this.placed(image, control)] : [stored];
  }

  private placed(image: StoredImage, control: Record<string, string>): GraphicsStep[] {
    if (control.U === "1") return [{ text: this.put(image, control), drawn: () => this.board.placeVirtual(image, control) }];
    const { columns, rows } = placedCells(image, control, this.cell());
    const put: GraphicsStep = { text: this.put(image, control), drawn: () => void this.board.place(image, control) };
    return control.C === "1" ? [put] : [put, { text: afterImageText(columns, rows) }];
  }

  private framesOf(image: StoredImage): FrameLog {
    return (image.frames ??= new FrameLog(image, () => {
      let others = 0;
      for (const each of this.known.values()) if (each !== image) others += each.frames?.chars ?? 0;
      return FRAMES_MAX_CHARS - others;
    }));
  }

  private drawFrame(control: Record<string, string>, payload: string): GraphicsStep {
    const image = this.find(control);
    if (!image) throw new Refused("ENOENT: image not found");
    control.i = String(image.id);
    if (control.r === "1" && !image.frames && !numberOf(control, "z")) return this.patch(image, control, payload);
    const pixels = decoded(control, payload, this.sharedMemory, true);
    const drawn = this.framesOf(image).frame(control, { width: pixels.width, height: pixels.height, opaque: pixels.format === 24 }, (given) =>
      commandText({ a: "f", i: image.id, ...Object.fromEntries(["r", "c", "z", "x", "y", "X", "Y"].filter((key) => given[key] !== undefined).map((key) => [key, given[key]])), s: pixels.width, v: pixels.height, f: pixels.format, o: pixels.compressed ? "z" : undefined, q: 2 }, pixels.payload),
    );
    control.r = String(drawn.frame);
    return { text: drawn.text };
  }

  private patch(image: StoredImage, control: Record<string, string>, payload: string): GraphicsStep {
    const pixels = decoded(control, payload, this.sharedMemory, true);
    const patch: Patch = { ...pixels, x: numberOf(control, "x"), y: numberOf(control, "y"), replace: control.X === "1" };
    if (patch.x < 0 || patch.y < 0 || patch.x + patch.width > image.width || patch.y + patch.height > image.height) throw new Refused("EINVAL: frame dimensions exceed image");
    return {
      text: this.patchText(image, patch),
      drawn: () => {
        if (this.known.get(image.id) !== image) return;
        image.patches.push(patch);
        this.patched += patch.payload.length;
        if (image.patches.length > FLATTEN_AFTER || this.patched > IMAGE_MAX_BYTES) this.settlePatches(image);
      },
    };
  }

  private patchText(image: StoredImage, patch: Patch): string {
    return commandText({ a: "f", i: image.id, r: 1, x: patch.x, y: patch.y, s: patch.width, v: patch.height, f: patch.format, o: patch.compressed ? "z" : undefined, X: patch.replace ? 1 : undefined, q: 2 }, patch.payload);
  }

  private removed(control: Record<string, string>): GraphicsStep {
    const given = { ...control };
    if (given.d === "n" || given.d === "N") {
      const image = this.find(given);
      if (!image) return { text: "" };
      given.i = String(image.id);
      given.d = given.d === "n" ? "i" : "I";
    }
    delete given.I;
    return {
      text: commandText({ ...given, a: "d", q: 2 }),
      drawn: () => {
        for (const image of this.board.remove(given)) if (this.known.get(image.id) === image) this.unlist(image);
      },
    };
  }

  private find(control: Record<string, string>): StoredImage | undefined {
    if (control.i) return this.known.get(numberOf(control, "i"));
    const wanted = numberOf(control, "I");
    let found: StoredImage | undefined;
    if (wanted > 0) for (const image of this.known.values()) if (image.number === wanted) found = image;
    return found;
  }

  private unlist(image: StoredImage | undefined): void {
    if (!image) return;
    this.known.delete(image.id);
    this.stored -= weight(image);
    this.patched -= patchChars(image);
  }

  private settlePatches(latest: StoredImage): void {
    for (const image of this.patched > IMAGE_MAX_BYTES ? this.known.values() : [latest]) {
      if (image.patches.length === 0) continue;
      const before = patchChars(image);
      flatten(image);
      this.patched += patchChars(image) - before;
    }
    for (const image of this.known.values()) {
      if (this.patched <= IMAGE_MAX_BYTES) return;
      if (image === latest) continue;
      this.patched -= patchChars(image);
      image.patches = [];
    }
  }

  private forget(latest: number): number[] {
    if (this.stored <= IMAGE_MAX_BYTES) return [];
    const forgotten: number[] = [];
    const shown = new Set([...this.board.placements, ...this.board.virtual].map(({ image }) => image.id));
    for (const used of [false, true]) {
      for (const [id, image] of this.known) {
        if (this.stored <= IMAGE_MAX_BYTES) return forgotten;
        if (id === latest || shown.has(id) !== used) continue;
        this.unlist(image);
        forgotten.push(id);
      }
    }
    return forgotten;
  }

  private transmit(image: StoredImage): string {
    return commandText({ a: "t", i: image.id, f: image.format, s: image.width, v: image.height, o: image.compressed ? "z" : undefined, q: 2 }, image.payload);
  }

  private put(image: StoredImage, control: Record<string, string>): string {
    return commandText({ a: "p", i: image.id, ...Object.fromEntries(PLACEMENT_KEYS.filter((key) => control[key] !== undefined).map((key) => [key, control[key]])), C: 1, q: 2 });
  }
}
