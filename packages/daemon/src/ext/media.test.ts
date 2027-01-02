import { test } from "node:test";
import assert from "node:assert/strict";
import { ticketNamed } from "@handler/shared";
import { mediaKind } from "./media.js";

test("media kind and ticket come from the name", () => {
  assert.equal(mediaKind("/a/B.PNG"), "image");
  assert.equal(mediaKind("/a/b.mp4"), "video");
  assert.equal(mediaKind("/a/b.md"), null);
  const links = { ticket_pattern: "(?:ABC|X7)-\\d+", ticket_url: "", pull_url: "" };
  const cases: [string, string | null][] = [
    ["screen-ABC-1234-before.png", "ABC-1234"],
    ["abc-1234-v3-장면.png", "ABC-1234"],
    ["X7-56-2.png", "X7-56"],
    ["ABC-1234-2026-12-22.png", "ABC-1234"],
    ["ABC-2026-12-22.png", null],
    ["perm-1200-after.png", null],
    ["x-abc-ab-cde-0000-inb.png", null],
    ["M20-2-b.png", null],
    ["utf-8.png", null],
  ];
  for (const [name, want] of cases) assert.equal(ticketNamed(links, name), want, name);
  assert.equal(ticketNamed(links, null, "a.png", "feature/X7-56"), "X7-56");
  assert.equal(ticketNamed({ ...links, ticket_pattern: "" }, "ABC-1234.png"), null);
});
