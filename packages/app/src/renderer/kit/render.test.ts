import assert from "node:assert/strict";
import { test } from "node:test";
import { renderMarkdown } from "./render.js";

const inline = (text: string) => renderMarkdown(text).trim().replace(/^<p>|<\/p>$/g, "");

test("bold text that ends in a bracket or quote stays bold when a particle follows", () => {
  assert.equal(inline("**지역(+시간)**을 표시"), "<strong>지역(+시간)</strong>을 표시");
  assert.equal(inline("이것은**「인용」**입니다"), "이것은<strong>「인용」</strong>입니다");
  assert.equal(inline("**`a**b` 값.**은"), "<strong><code>a**b</code> 값.</strong>은");
});

test("asterisks that don't mark bold text stay as they are", () => {
  assert.equal(inline("2 ** 3 ** 4"), "2 ** 3 ** 4");
  assert.equal(inline("`**a**`을"), "<code>**a**</code>을");
  assert.equal(inline("\\*\\*a\\*\\*"), "**a**");
  assert.equal(inline("***둘 다***"), "<em><strong>둘 다</strong></em>");
  assert.equal(inline("**가 *나* 다**"), "<strong>가 <em>나</em> 다</strong>");
});
