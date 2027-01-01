import assert from "node:assert/strict";
import { test } from "node:test";
import { cellColors, paletteColor } from "./terminal-colors.js";

const theme = { foreground: "#eeeeee", background: "#111111", red: "#aa0000", brightRed: "#ff0000" };
const cell = (fg: number | null, bg: number | null, { rgb = false, inverse = 0, bold = 0 } = {}) => ({ isFgDefault: () => fg === null, isFgRGB: () => rgb, getFgColor: () => fg ?? -1, isBgDefault: () => bg === null, isBgRGB: () => rgb, getBgColor: () => bg ?? -1, isInverse: () => inverse, isBold: () => bold });

test("palette numbers, direct colors, and inverse cells become css colors", () => {
  assert.equal(paletteColor(1, theme), "#aa0000");
  assert.equal(paletteColor(16, theme), "#000000");
  assert.equal(paletteColor(231, theme), "#ffffff");
  assert.equal(paletteColor(196, theme), "#ff0000");
  assert.equal(paletteColor(232, theme), "#080808");
  assert.deepEqual(cellColors(cell(null, null), theme), { fg: "#eeeeee", bg: null });
  assert.deepEqual(cellColors(cell(1, null, { bold: 1 }), theme), { fg: "#ff0000", bg: null });
  assert.deepEqual(cellColors(cell(null, null, { inverse: 1 }), theme), { fg: "#111111", bg: "#eeeeee" });
  assert.deepEqual(cellColors(cell(0x123456, 0xabcdef, { rgb: true }), theme), { fg: "#123456", bg: "#abcdef" });
});
