import assert from "node:assert/strict";
import { test } from "node:test";
import { PaneSizes } from "./pane-sizes.js";

test("a terminal seen in two windows gets one size that fits both", () => {
  const log: string[] = [];
  const sizes = new PaneSizes(
    (paneId, { cols, rows }) => log.push(`${paneId}=${cols}x${rows}`),
    (clientId, paneId, size) => log.push(`${clientId}:${paneId}<${size ? `${size.cols}x${size.rows}` : "없음"}`),
  );
  sizes.want("a", "p", { cols: 120, rows: 40 });
  assert.deepEqual(log.splice(0), ["p=120x40"]);
  sizes.want("b", "p", { cols: 80, rows: 50 });
  assert.deepEqual(log.splice(0), ["a:p<80x50", "b:p<120x40", "p=80x40"]);
  sizes.want("b", "p", { cols: 0, rows: 0 });
  assert.deepEqual(log.splice(0), ["a:p<없음", "p=120x40"]);
  sizes.want("b", "p", { cols: 80, rows: 50 });
  log.length = 0;
  sizes.leave("a");
  assert.deepEqual(log.splice(0), ["b:p<없음", "p=80x50"]);
});
