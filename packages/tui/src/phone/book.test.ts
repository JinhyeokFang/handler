import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const folder = mkdtempSync(join(tmpdir(), "book-"));
process.env.HANDLER_CONFIG_DIR = folder;
const { Book } = await import("./book.js");
process.on("exit", () => rmSync(folder, { recursive: true, force: true }));

const none = new Set<string>();

test("an address stays with its terminal through a move, a restart, and another connection", () => {
  const one = new Book();
  one.open([{ pane_id: "w1:p1", terminal_id: "a" }, { pane_id: "w1:p2", terminal_id: "b" }], none, 1);
  const [first, second] = [one.addressOf("w1:p1")!, one.addressOf("w1:p2")!];
  assert.notEqual(first, second);
  one.label(first, { pin: "1" });
  const two = new Book();
  two.open([{ pane_id: "w2:p1", terminal_id: "a" }, { pane_id: "w1:p2", terminal_id: "b" }], none, 2);
  assert.equal(two.addressOf("w2:p1"), first);
  assert.deepEqual(two.labelsOf(first), { pin: "1" });
  two.open([{ pane_id: "w2:p1", terminal_id: "c" }, { pane_id: "w1:p2", terminal_id: "d" }], none, 3);
  assert.equal(two.addressOf("w2:p1"), first);
  assert.equal(two.paneOf(second), "w1:p2");
  two.open([{ pane_id: "w1:p2", terminal_id: "d" }], none, 4);
  two.open([{ pane_id: "w1:p2", terminal_id: "d" }, { pane_id: "w2:p1", terminal_id: "e" }], none, 5);
  assert.notEqual(two.addressOf("w2:p1"), first);
});

test("connections share one version, and an older reading doesn't change it", () => {
  const [one, two] = [new Book(), new Book()];
  one.open([], none, 10);
  const version = one.version({ a: 1 }, 10)!;
  assert.equal(two.version({ a: 1 }, 9), version);
  two.open([], none, 11);
  assert.equal(two.version({ a: 2 }, 11), version + 1);
  assert.equal(one.version({ a: 1 }, 10), null);
});

test("a name given on the phone belongs to one workspace", () => {
  const book = new Book();
  book.name("w3", "sp1");
  assert.equal(book.shownId("w3"), "sp1");
  book.name("w4", "sp1");
  assert.deepEqual([book.shownId("w3"), book.ownId("sp1")], ["w3", "w4"]);
});
