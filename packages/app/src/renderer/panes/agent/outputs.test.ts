import assert from "node:assert/strict";
import { test } from "node:test";
import { collectOutputs, MentionReader, mentionsIn } from "./outputs.js";

const wanted = (path: string) => /\.(md|xlsx|html)$/.test(path);
const links = { ticket_pattern: "[A-Z][A-Z0-9]*-\\d+", ticket_url: "https://tracker.example/team/issue/{id}", pull_url: "" };
const labels = (text: string) => mentionsIn(text, wanted, links).map((options) => options[0]!.label);

test("pull requests and addresses in an answer are read in order", () => {
  const text = "PR 은 https://github.com/example/todo-api/pull/12/files 이고 화면은 `http://localhost:3000/list?tab=1`에서 봅니다. [도시 시트](https://docs.google.com/spreadsheets/d/abc/edit) 도 열어 두었습니다.";
  assert.deepEqual(labels(text), ["todo-api PR #12", "localhost:3000/list", "도시 시트"]);
  assert.equal(mentionsIn(text, wanted, links)[0]![0]!.target, "https://github.com/example/todo-api/pull/12");
});

test("a particle right after an address isn't part of it", () => {
  assert.deepEqual(mentionsIn("http://localhost:3000/health를 부릅니다", wanted, links).map(([first]) => first!.target), ["http://localhost:3000/health"]);
});

test("addresses inside code blocks are left out", () => {
  assert.deepEqual(labels("```sh\ncurl https://example.com/a\n```\nhttps://example.com/b"), ["example.com/b"]);
});

test("only files that exist are added, newest first and once each", async () => {
  const disk = new Set(["/r/a.md", "/r/표 하나.xlsx"]);
  const found = await collectOutputs(
    new MentionReader(wanted).newest(["`/r/a.md` 와 /r/gone.md 를 썼습니다", "https://github.com/o/r/pull/1", "`/r/표 하나.xlsx` 를 만들었습니다. 근거는 /r/a.md 와 /r/code.ts 입니다"], links),
    async (paths) => paths.map((path) => (disk.has(path) ? { path, folder: false } : null)),
    "/r",
  );
  assert.deepEqual(found.map(({ target }) => target), ["/r/a.md", "/r/표 하나.xlsx", "https://github.com/o/r/pull/1"]);
});

test("a ticket address from the settings is shown as the ticket number", () => {
  assert.deepEqual(labels("https://tracker.example/team/issue/AB-12/some-title 과 https://tracker.example/other/AB-12"), ["AB-12", "tracker.example/other/AB-12"]);
});

test("an answer that was read isn't read again", () => {
  let asked = 0;
  const reader = new MentionReader(() => (asked += 1) > 0);
  const first = reader.newest(["`/r/a.md`"], links);
  const once = asked;
  assert.deepEqual(reader.newest(["`/r/a.md`", "https://example.com/b"], links).slice(1), first);
  assert.equal(asked, once);
  reader.newest(["`/r/a.md`"], { ...links });
  assert.equal(asked, once * 2);
});
