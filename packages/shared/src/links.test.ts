import assert from "node:assert/strict";
import { test } from "node:test";
import { pullLink, ticketLink, ticketNamed, ticketsIn } from "./links.js";

const links = { ticket_pattern: "(?:ABC|TODO)-\\d+", ticket_url: "https://example.com/issue/{id}", pull_url: "https://example.com/{repo}/pull/{number}" };
const none = { ticket_pattern: "", ticket_url: "", pull_url: "" };

test("only ticket numbers of the set shape are found in text", () => {
  assert.deepEqual(ticketsIn(links, "ABC-12 와 XYZ-3, TODO-34"), [{ start: 0, id: "ABC-12" }, { start: 16, id: "TODO-34" }]);
  assert.deepEqual(ticketsIn(links, "a/ABC-12.md ABC-12-fix"), []);
  assert.deepEqual(ticketsIn(links, "ABC-12.png 과 abc-12, ABC-12."), [{ start: 21, id: "ABC-12" }]);
  assert.deepEqual(ticketsIn(none, "ABC-12"), []);
});

test("file names match the first ticket number in any case", () => {
  assert.equal(ticketNamed(links, null, "abc-12-login.png", "TODO-1"), "ABC-12");
  assert.equal(ticketNamed(links, "xabc-12.png"), null);
  assert.equal(ticketNamed(none, "ABC-12"), null);
});

test("lowercase counts as a ticket number only at the start of a file name, followed by a word", () => {
  for (const name of ["7-abc-30-1.png", "8-abc-40.png", "abc-40.png", "abc-30-1.png", "abc-05-first.png", "화면 abc-40 크기"]) assert.equal(ticketNamed(links, name), null, name);
  for (const name of ["abc-12", "abc-12-3-filter.png", "abc-12-장면.png", "tool/abc-12-f00d", "abc-12/menu", "fix/abc-12", "revert-abc-12", "sync/next-abc-12", "copy-abc-12-2", "7-ABC-12-1.png"]) assert.equal(ticketNamed(links, name), "ABC-12", name);
});

test("without an address set, no links are made", () => {
  assert.equal(ticketLink(links, "ABC-12"), "https://example.com/issue/ABC-12");
  assert.equal(pullLink(links, "app", 7), "https://example.com/app/pull/7");
  assert.equal(ticketLink(none, "ABC-12"), null);
  assert.equal(pullLink(none, "app", 7), null);
});
