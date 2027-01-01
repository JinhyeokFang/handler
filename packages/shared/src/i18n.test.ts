import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fillMessage, formatDate, formatNumber, language, setCatalog, tr, withParticle } from "./i18n.js";
import { languages, pickLanguage, readCatalog } from "./i18n-files.js";

const speak = (language: string, locale: string, messages: Record<string, string> = {}) => setCatalog({ language, locale, messages });

test("values and braces are filled in", () => {
  assert.equal(fillMessage("{name}: {count}", { name: "a", count: 2 }), "a: 2");
  assert.equal(fillMessage("{{id}} 자리에 {what}", { what: "번호" }), "{id} 자리에 번호");
  assert.equal(fillMessage("{missing}", {}), "{missing}");
  assert.equal(fillMessage("{a}", { a: "{b}", b: "x" }), "{b}");
});

test("the particle fits the final consonant", () => {
  speak("ko", "ko-KR");
  assert.equal(fillMessage("{name:을} 읽지 못했습니다", { name: "config.toml" }), "config.toml을 읽지 못했습니다");
  assert.equal(fillMessage("{name:이}", { name: "파일" }), "파일이");
  assert.equal(fillMessage("{name:으로}", { name: "서울" }), "서울로");
  assert.equal(withParticle("나무", "과"), "나무와");
});

test("each language picks its plural form", () => {
  speak("en", "en-US");
  assert.equal(fillMessage("{count} {count#file|files}", { count: 1 }), "1 file");
  assert.equal(fillMessage("{count:n} {count#file|files}", { count: 1200 }), "1,200 files");
  assert.equal(fillMessage("{count} {count#file|files}", { count: "1,200" }), "1,200 files");
});

test("dates and numbers follow the language", () => {
  const at = new Date(2026, 11, 30, 9, 5);
  speak("ko", "ko-KR");
  assert.equal(formatDate(at, { month: "long", day: "numeric", weekday: "short" }), "12월 30일 (수)");
  speak("en", "en-US");
  assert.equal(formatDate(at, { month: "long", day: "numeric", weekday: "short" }), "Wed, December 30");
  assert.equal(formatNumber(12345), "12,345");
});

test("the language comes from the settings and the macOS language", () => {
  assert.deepEqual(pickLanguage("auto", ["en", "ko"], "ko-KR"), { language: "ko", locale: "ko-KR" });
  assert.deepEqual(pickLanguage("auto", ["en", "ko"], "fr-FR"), { language: "en", locale: "en-US" });
  assert.deepEqual(pickLanguage("auto", ["en", "ko"], "en-GB"), { language: "en", locale: "en-GB" });
  assert.deepEqual(pickLanguage("en", ["en", "ko"], "ko-KR"), { language: "en", locale: "en-US" });
  assert.deepEqual(pickLanguage("auto", ["en", "ko", "pt-BR"], "pt-BR"), { language: "pt-BR", locale: "pt-BR" });
});

test("adding a translation file adds a language to choose", () => {
  const folder = mkdtempSync(join(tmpdir(), "locales-"));
  for (const name of ["ko", "en", "ja"]) writeFileSync(join(folder, `${name}.json`), "{}");
  assert.deepEqual(languages(folder), ["en", "ja", "ko"]);
});

test("a missing text shows its key", () => {
  speak("en", "en-US", { "a.b": "Hi" });
  const say = tr as (key: string) => string;
  assert.equal(say("a.b"), "Hi");
  assert.equal(say("a.c"), "a.c");
  assert.equal(language(), "en");
  assert.equal(readCatalog("ko").language, "ko");
});
