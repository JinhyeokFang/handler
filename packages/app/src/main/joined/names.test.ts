import assert from "node:assert/strict";
import { test } from "node:test";
import { nameAll, nameTop, ownAll, placeName, placesIn } from "./names.js";

const place = { id: "0123abcd", name: "box" };

test("names and paths of another computer are marked and come back unmarked", () => {
  const pane = { pane_id: "w1:p2", workspace_id: "w1", cwd: "/home/me", label: "/not/a/path/key", tab_ids: ["w1:t1"], parent_pane_id: null };
  const named = nameAll(place, pane);
  assert.deepEqual(named, { pane_id: "0123abcd~w1:p2", workspace_id: "0123abcd~w1", cwd: "/box:/home/me", label: "/not/a/path/key", tab_ids: ["0123abcd~w1:t1"], parent_pane_id: null });
  assert.deepEqual(ownAll(place, named), pane);
  assert.deepEqual(ownAll(place, { text: "see /box:/home/me/a.txt", cwd: "/box:" }), { text: "see /home/me/a.txt", cwd: "/" });
});

test("another computer cannot pass a name off as one of this Mac", () => {
  for (const id of ["w1:p1", "ffffffff~w1:p1", "0123abcd~w1:p1", "이름"]) assert.equal(nameAll(place, { pane_id: id }).pane_id, `0123abcd~${id}`);
  assert.equal(nameAll(place, { cwd: "/other:/etc" }).cwd, "/box:/other:/etc");
});

test("a request tells which computers it speaks of, without reading what a person wrote", () => {
  const found = placesIn({ pane_id: "0123abcd~w1:p1", target_pane_id: "w2:p1", cwd: "/box:/a", text: "ffffffff~w1", message: "/other:/b" });
  assert.deepEqual([[...found.ids], [...found.names], found.here], [["0123abcd"], ["box"], true]);
  assert.equal(placesIn({ request_id: "w1", cwd: "/home" }).here, false);
});

test("two computers with one label get different path names", () => {
  assert.equal(placeName("집 서버/a:b"), "집-서버-a-b");
  assert.equal(placeName("box", ["box", "box-2"]), "box-3");
});

test("an event of a conversation gets the name only where it says which pane it is about", () => {
  const messages = [{ content: [{ type: "tool_use", input: { pane_id: "w1:p3", workspace_id: "w1", cwd: "/a" } }] }];
  assert.deepEqual(nameTop(place, { pane_id: "w1:p2", messages, input: { pane_id: "w9:p9" }, cwd: "/a" }), { pane_id: "0123abcd~w1:p2", messages, input: { pane_id: "w9:p9" }, cwd: "/a" });
  assert.deepEqual(nameAll(place, { pane: { pane_id: "w1:p2" }, messages }, false), { pane: { pane_id: "0123abcd~w1:p2" }, messages });
});

test("places named in the environment of a plugin pane are places of that computer", () => {
  const env = { FILE: "/Users/me/a.md", TO: "w1:p2", GATE: "1" };
  assert.deepEqual(nameAll(place, { plugin: { params: { env } } }), { plugin: { params: { env: { FILE: "/box:/Users/me/a.md", TO: "0123abcd~w1:p2", GATE: "1" } } } });
});
