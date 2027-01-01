import assert from "node:assert/strict";
import { test } from "node:test";
import { treeOrder } from "./tree-order.js";

test("files are put in the order the list shows", () => {
  const files = ["README.md", "a.ts", "B.ts", "src/z.ts", "src/app/main.ts", "docs/plugins.md"];
  assert.deepEqual([...files].sort((a, b) => treeOrder(a, b)), ["docs/plugins.md", "src/app/main.ts", "src/z.ts", "a.ts", "B.ts", "README.md"]);
});

test("with the cursor on a folder, the files inside come next", () => {
  assert.ok(treeOrder("src/app/main.ts", "src", true) > 0);
  assert.ok(treeOrder("docs/plugins.md", "src", true) < 0);
  assert.ok(treeOrder("a.ts", "src", true) > 0);
});
