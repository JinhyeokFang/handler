import assert from "node:assert/strict";
import { test } from "node:test";
import { GraphicsReader } from "@handler/shared/kitty";
import { Grid, type Rect } from "../grid.js";
import { Canvas, commandPieces, partOf, rectsOf } from "./canvas.js";
import { Picture, type PicturePlace } from "./picture.js";

const CELL = { width: 10, height: 20 };
const ALL: Rect = { x: 0, y: 0, width: 20, height: 10 };
const payload = "A".repeat(9_000);

const picture = (width = 100, height = 80) => new Picture(width, height, { control: { a: "t", f: "100" }, payload });
const placed = (of: Picture, x = 2, y = 1): PicturePlace => ({ picture: of, x, y, columns: of.width / CELL.width, rows: of.height / CELL.height, shown: of, offset: { x: 0, y: 0 }, source: { x: 0, y: 0, width: of.width, height: of.height }, z: 0 });

class Terminal {
  readonly reader = new GraphicsReader();
  readonly images = new Map<string, number>();
  readonly shown = new Map<string, string>();
  private loading: { id: string; size: number } | null = null;
  private at = "";

  read(text: string): void {
    for (const part of this.reader.read(text)) {
      if (typeof part === "string") {
        if (part.includes("\x1b[2J")) this.shown.clear();
        this.at = /\x1b\[(\d+;\d+)H$/.exec(part)?.[1] ?? this.at;
        continue;
      }
      const { control, payload: data } = part;
      if (this.loading) {
        assert.ok(!control.a, "no other command comes before a picture is whole");
        this.loading.size += data.length;
        if (control.m === "0") this.settle();
      } else if (control.a === "t") {
        this.loading = { id: control.i!, size: data.length };
        if (control.m !== "1") this.settle();
      } else if (control.a === "p") {
        assert.ok(this.images.has(control.i!), "a picture is placed only after it came");
        this.shown.set(`${control.i} ${control.p}`, `${this.at} ${control.x ?? 0},${control.y ?? 0} ${control.w}x${control.h}${control.c ? ` in ${control.c}x${control.r}` : ""}`);
      } else if (control.a === "d" && control.d === "i") assert.ok(this.shown.delete(`${control.i} ${control.p}`));
      else if (control.a === "d" && control.d === "I") {
        this.images.delete(control.i!);
        for (const key of this.shown.keys()) if (key.startsWith(`${control.i} `)) this.shown.delete(key);
      }
    }
  }

  private settle(): void {
    this.images.set(this.loading!.id, this.loading!.size);
    this.loading = null;
  }

  get places(): string[] {
    return [...this.shown.values()].sort();
  }
}

function show(canvas: Canvas, terminal: Terminal, draw: (grid: Grid) => void): void {
  const grid = new Grid(ALL.width, ALL.height);
  draw(grid);
  for (let turn = 0; turn < 20; turn += 1) {
    const plan = canvas.plan(grid, CELL);
    terminal.read(plan.before + plan.after);
    if (!canvas.wants) return;
    for (let piece = canvas.piece(); piece; piece = canvas.busy ? canvas.piece() : null) terminal.read(piece);
  }
  assert.fail("a picture never came whole");
}

test("a picture is sent once in pieces and then only moved", () => {
  const [canvas, terminal, one] = [new Canvas(), new Terminal(), picture()];
  show(canvas, terminal, (grid) => grid.picture(placed(one), ALL));
  assert.deepEqual([...terminal.images.values()], [payload.length]);
  assert.deepEqual(terminal.places, ["2;3 0,0 100x80"]);
  const id = [...terminal.images.keys()][0];
  show(canvas, terminal, (grid) => grid.picture(placed(one, 2, 3), ALL));
  assert.deepEqual(terminal.places, ["4;3 0,0 100x80"]);
  assert.deepEqual([...terminal.images.keys()], [id]);
});

test("a picture scrolled past the edge of its pane is cut there, and leaves nothing when it is gone", () => {
  const [canvas, terminal, one] = [new Canvas(), new Terminal(), picture()];
  show(canvas, terminal, (grid) => grid.picture(placed(one, 2, -2), { x: 0, y: 0, width: 8, height: 10 }));
  assert.deepEqual(terminal.places, ["1;3 0,40 60x40"]);
  show(canvas, terminal, () => undefined);
  assert.deepEqual(terminal.places, []);
});

test("what is drawn over a picture cuts it, and the covered part comes back", () => {
  const [canvas, terminal, one] = [new Canvas(), new Terminal(), picture()];
  show(canvas, terminal, (grid) => {
    grid.picture(placed(one), ALL);
    grid.put(4, 2, "menu", 0);
  });
  assert.deepEqual(terminal.places, ["2;3 0,0 100x20", "3;3 0,20 20x20", "3;9 60,20 40x20", "4;3 0,40 100x40"]);
  show(canvas, terminal, (grid) => grid.picture(placed(one), ALL));
  assert.deepEqual(terminal.places, ["2;3 0,0 100x80"]);
});

test("a picture that was replaced is taken out of the terminal", () => {
  const [canvas, terminal, one, two] = [new Canvas(), new Terminal(), picture(), picture(50, 40)];
  show(canvas, terminal, (grid) => grid.picture(placed(one), ALL));
  one.dead = true;
  show(canvas, terminal, (grid) => grid.picture(placed(two), ALL));
  show(canvas, terminal, (grid) => grid.picture(placed(two), ALL));
  assert.equal(terminal.images.size, 1);
  assert.deepEqual(terminal.places, ["2;3 0,0 50x40"]);
});

test("nothing about pictures is said while one that shows is on its way, and it is made up for after", () => {
  const [canvas, one, two] = [new Canvas(), picture(), picture()];
  const grid = new Grid(ALL.width, ALL.height);
  grid.picture(placed(one), ALL);
  canvas.plan(grid, CELL);
  while (canvas.wants) canvas.piece();
  const both = new Grid(ALL.width, ALL.height);
  both.picture(placed(one), ALL);
  assert.ok(canvas.plan(both, CELL).after);
  both.picture(placed(two, 2, 5), ALL);
  canvas.plan(both, CELL);
  canvas.piece();
  assert.equal(canvas.busy, true);
  const second = new Grid(ALL.width, ALL.height);
  second.picture(placed(two, 2, 5), ALL);
  assert.deepEqual(canvas.plan(second, CELL), { before: "", after: "" });
  while (canvas.busy) canvas.piece();
  assert.match(canvas.plan(second, CELL).before, /a=d,d=i/);
});

test("changes of a picture follow it, and a picture whose past is lost asks for it again", () => {
  let asked = 0;
  const moving = new Picture(100, 80, { control: { a: "t", f: "100" }, payload: "AAAA" }, () => (asked += 1));
  const [canvas, terminal] = [new Canvas(), new Terminal()];
  show(canvas, terminal, (grid) => grid.picture(placed(moving), ALL));
  moving.add({ control: { a: "f", r: "1", i: "5" }, payload: "BBBB" });
  const grid = new Grid(ALL.width, ALL.height);
  grid.picture(placed(moving), ALL);
  const [id] = terminal.images.keys();
  assert.ok(canvas.plan(grid, CELL).after.includes(`\x1b_Ga=f,i=${id},r=1,q=2;BBBB`));
  for (let count = 0; count < 500; count += 1) moving.add({ control: { a: "f", r: "1" }, payload: "C" });
  assert.equal(moving.since(1), null);
  assert.equal(moving.since(1), null);
  assert.equal(asked, 1);
});

test("a picture made to fit is cut in the same measure", () => {
  const big = picture(1_000, 800);
  const place = { ...placed(big, 0, 0), columns: 10, rows: 4, shown: { width: 100, height: 80 } };
  assert.deepEqual(partOf(place, { x: 0, y: 0, width: 10, height: 4 }, CELL)?.control, { x: undefined, y: undefined, w: 1_000, h: 800, X: undefined, Y: undefined, z: undefined, c: 10, r: 4 });
  assert.deepEqual(partOf(place, { x: 5, y: 2, width: 5, height: 2 }, CELL)?.control, { x: 500, y: 400, w: 500, h: 400, X: undefined, Y: undefined, z: undefined, c: 5, r: 2 });
  assert.equal(partOf({ ...place, shown: { width: 42, height: 80 } }, { x: 5, y: 0, width: 5, height: 4 }, CELL), null);
});

test("long data is cut into pieces a terminal takes, and frames say so in each", () => {
  const pieces = commandPieces({ a: "f", i: 7 }, payload);
  assert.equal(pieces.length, 3);
  assert.match(pieces[0]!, /^\x1b_Ga=f,i=7,m=1,q=2;/);
  assert.match(pieces[1]!, /^\x1b_Ga=f,m=1,q=2;/);
  assert.match(pieces[2]!, /^\x1b_Ga=f,m=0,q=2;/);
});

test("the rectangles of a picture cover exactly its cells", () => {
  const grid = new Grid(6, 3);
  grid.picture({ ...placed(picture()), x: 0, y: 0, columns: 6, rows: 3 }, { x: 0, y: 0, width: 6, height: 3 });
  grid.put(0, 1, "xx", 0);
  assert.deepEqual(rectsOf(grid).get(1), [{ x: 0, y: 0, width: 6, height: 1 }, { x: 2, y: 1, width: 4, height: 1 }, { x: 0, y: 2, width: 6, height: 1 }]);
});

test("a command never makes the terminal open a file of this computer", () => {
  const sly = new Picture(100, 80, { control: { a: "t", f: "32", t: "f", S: "10", O: "5", s: "100", v: "80" }, payload: "L2V0Yy9ob3N0cw==" });
  sly.add({ control: { a: "f", t: "t", r: "1" }, payload: "AAAA" });
  const canvas = new Canvas();
  const grid = new Grid(ALL.width, ALL.height);
  grid.picture(placed(sly), ALL);
  canvas.plan(grid, CELL);
  let said = "";
  for (let piece = canvas.piece(); piece; piece = canvas.busy ? canvas.piece() : null) said += piece;
  assert.match(said, /a=t,i=\d+,f=32,s=100,v=80,q=2;/);
  assert.doesNotMatch(said, /[,G][tSO]=/);
});

test("a picture that leaves the screen while it is on its way is given up at once, with what waited for it", () => {
  const [canvas, terminal, one, two] = [new Canvas(), new Terminal(), picture(), picture()];
  show(canvas, terminal, (grid) => grid.picture(placed(one), ALL));
  const both = new Grid(ALL.width, ALL.height);
  both.picture(placed(one), ALL);
  both.picture(placed(two, 2, 5), ALL);
  canvas.plan(both, CELL);
  terminal.read(canvas.piece()!);
  assert.equal(canvas.busy, true);
  const { before, after } = canvas.plan(new Grid(ALL.width, ALL.height), CELL);
  terminal.read(before + after);
  assert.deepEqual([canvas.busy, canvas.wants, terminal.places, terminal.images.size], [false, false, [], 1]);
  show(canvas, terminal, (grid) => grid.picture(placed(two), ALL));
  assert.deepEqual(terminal.places, ["2;3 0,0 100x80"]);
  assert.equal([...terminal.images.values()].at(-1), payload.length);
});
