import assert from "node:assert/strict";
import { test } from "node:test";
import { timeMarks } from "./times.js";
import type { Item } from "./transcript.js";

const user = (timestamp: string) => ({ kind: "user", id: timestamp, rev: 0, uuid: timestamp, text: "글", timestamp }) as unknown as Item;
const text = (timestamp: string) => ({ kind: "text", id: timestamp, rev: 0, uuid: timestamp, text: "답", timestamp }) as unknown as Item;
const incoming = () => ({ kind: "incoming", id: "i", rev: 0, uuid: null }) as unknown as Item;

test("when an automatic message is the first after midnight, the date comes before it", () => {
  const first = user("2026-12-24T03:00:00");
  const auto = incoming();
  const answer = text("2026-12-25T03:00:00");
  const marks = timeMarks([first, auto, answer]);
  assert.match(marks.get(first)!.day!, /24일/);
  assert.match(marks.get(auto)!.day!, /25일/);
  assert.equal(marks.get(answer)!.day, null);
});

test("the date isn't added again on the same day", () => {
  const auto = incoming();
  const answer = text("2026-12-24T04:00:00");
  const marks = timeMarks([user("2026-12-24T03:00:00"), auto, answer]);
  assert.equal(marks.get(auto), undefined);
  assert.equal(marks.get(answer)!.day, null);
});
