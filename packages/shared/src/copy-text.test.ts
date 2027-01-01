import assert from "node:assert/strict";
import { test } from "node:test";
import { cellsOf, findAll, moveWord, paragraphRow, selectionText, type TextScreen, type WordMotion } from "./copy-text.js";

function screen(rows: string[], cols = 20, wrapped: number[] = []): TextScreen {
  const lines = rows.map((text, index) => {
    const cells: { chars: string; width: number }[] = [];
    for (const chars of text) {
      const width = /[가-힣]|\p{Extended_Pictographic}/u.test(chars) ? 2 : 1;
      cells.push({ chars, width });
      if (width === 2) cells.push({ chars: "", width: 0 });
    }
    while (cells.length < cols) cells.push({ chars: "", width: 1 });
    return { length: cells.length, isWrapped: wrapped.includes(index), getCell: (col: number) => cells[col] && { getChars: () => cells[col]!.chars, getWidth: () => cells[col]!.width } };
  });
  return { cols, buffer: { length: lines.length, getLine: (row) => lines[row] } };
}

test("Hangul takes two cells", () => {
  assert.deepEqual(cellsOf(screen(["a한 글"], 6), 0), [
    { text: "a", col: 0, end: 0 },
    { text: "한", col: 1, end: 2 },
    { text: " ", col: 3, end: 3 },
    { text: "글", col: 4, end: 5 },
  ]);
  assert.equal(cellsOf(screen([]), 0), null);
});

test("word moves answer with cell numbers and follow wrapped lines", () => {
  const at = screen(["한글 낱말 a.b", "", "abcde", "fg h"], 14, [3]);
  const go = (row: number, col: number, motion: WordMotion) => {
    const got = moveWord(at, { row, col }, motion);
    return got && [got.row, got.col];
  };
  assert.deepEqual(go(0, 1, "next_word_start"), [0, 5]);
  assert.deepEqual(go(0, 0, "next_word_end"), [0, 2]);
  assert.deepEqual(go(0, 10, "next_word_start"), [0, 11]);
  assert.deepEqual(go(0, 10, "next_big_word_start"), [2, 0]);
  assert.deepEqual(go(2, 0, "previous_word_start"), [0, 12]);
  assert.deepEqual(go(2, 0, "previous_big_word_start"), [0, 10]);
  assert.equal(go(0, 0, "previous_word_start"), null);
  const folded = screen(["abcde", "fg h"], 5, [1]);
  assert.deepEqual(moveWord(folded, { row: 0, col: 0 }, "next_word_start"), { row: 1, col: 3 });
  assert.deepEqual(moveWord(folded, { row: 0, col: 0 }, "next_word_end"), { row: 1, col: 1 });
});

test("paragraph moves go to the next empty line", () => {
  const at = screen(["a", "", "", "b", " ", "c"]);
  assert.equal(paragraphRow(at, 0, 1), 1);
  assert.equal(paragraphRow(at, 1, 1), 2);
  assert.equal(paragraphRow(at, 5, -1), 4);
  assert.equal(paragraphRow(at, 0, -1), null);
  assert.equal(paragraphRow(at, 5, 1), null);
});

test("search follows wrapped lines, and a capital letter makes it case-sensitive", () => {
  const at = screen(["abcde", "fgh", "✅🚀한글"], 10, []);
  assert.deepEqual(findAll(at, "한글"), [{ start: { row: 2, col: 4 }, end: { row: 2, col: 7 } }]);
  assert.deepEqual(findAll(at, "ABC"), []);
  assert.deepEqual(findAll(screen(["Abcde", "fgh"], 5, [1]), "ef"), [{ start: { row: 0, col: 4 }, end: { row: 1, col: 0 } }]);
  assert.equal(findAll(at, "a.c").length, 0);
  assert.equal(findAll(at, "").length, 0);
});

test("selected text is cut by cells without spaces at line ends", () => {
  assert.equal(selectionText(screen(["한글 낱말 섞기", "둘째"]), { row: 0, col: 0 }, { row: 0, col: 8 }), "한글 낱말");
  assert.equal(selectionText(screen(["한글 낱말 섞기", "둘째"]), { row: 1, col: 1 }, { row: 0, col: 10 }), "섞기\n둘");
  assert.equal(selectionText(screen(["abcde", "fg"], 5, [1]), { row: 0, col: 3 }, { row: 1, col: 1 }), "defg");
  assert.equal(selectionText(screen(["a"]), { row: 0, col: 0 }, { row: 4, col: 0 }), null);
});
