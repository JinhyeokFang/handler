import assert from "node:assert/strict";
import { test } from "node:test";
import { webAddress } from "./file-links.js";

test("text in backticks that is one address gives the address to link", () => {
  for (const text of ["http://web.shop.localhost/web", "https://example.com/a?b=1#c", "http://localhost:3000", "http://web.한글-폴더.localhost/web"]) assert.equal(webAddress(text), text);
});

test("text that isn't an address, or is mixed with other text, isn't linked", () => {
  for (const text of ["curl http://web.shop.localhost", "http://a.localhost http://b.localhost", "web.shop.localhost", "file:///etc/hosts", "javascript:alert(1)", "http://", "src/index.ts:10"]) assert.equal(webAddress(text), null);
});
