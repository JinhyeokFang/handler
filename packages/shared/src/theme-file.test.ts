import assert from "node:assert/strict";
import { test } from "node:test";
import { tr } from "./i18n.js";
import { isNight, isSoundValue, lookOf, mergeLooks, parseTheme, themesFor } from "./theme-file.js";

const urlOf = (file: string) => `theme://${file}`;
const read = (text: string, files: string[] = ["a.png", "b.png", "s.wav", "f.woff"]) => parseTheme(text, urlOf, (file) => files.includes(file));

test("a theme with one color is a whole theme", () => {
  const { look, problems, name } = read('name = "Night"\n[colors]\naccent = "#ff8800"\n');
  assert.equal(name, "Night");
  assert.deepEqual(look.colors, { accent: "#ff8800" });
  assert.deepEqual(problems, []);
});

test("a wrong name says its line and the nearest name", () => {
  const { look, problems } = read('[colors]\nbackground = "#000"\nacent = "#fff"\n[parts.buton]\nfill = "#111"\n');
  assert.deepEqual(look.colors, { background: "#000" });
  assert.deepEqual(problems, [
    { line: 3, text: `colors.acent: ${tr("themes.problem_near", { name: "accent" })}` },
    { line: 4, text: `parts.buton: ${tr("themes.problem_near", { name: "button" })}` },
  ]);
});

test("a broken file keeps its line", () => {
  const { problems } = read('[colors]\naccent = "#fff\n');
  assert.equal(problems[0]?.line, 2);
});

test("files stay inside the folder and must exist", () => {
  const { look, problems } = read('[sounds]\nsend = "../x.wav"\ndone = "s.wav"\nrequest = "gone.wav"\n');
  assert.deepEqual(look.sounds, { done: "theme://s.wav" });
  assert.equal(problems.length, 2);
});

test("a font file can't take a name the system uses", () => {
  const { look, problems } = read('[fonts]\nfiles = [{ family = "ui-monospace", file = "f.woff" }, { family = "Monospace", file = "f.woff" }, { family = "Dots", file = "f.woff" }]\n');
  assert.deepEqual(look.fonts.faces.map(({ family }) => family), ["Dots"]);
  assert.equal(problems.length, 2);
});

test("a value cannot carry other rules", () => {
  const { look, problems } = read('[colors]\ntext = "red;} body{display:none"\naccent = "url(http://x)"\n');
  assert.deepEqual(look.colors, {});
  assert.equal(problems.length, 2);
});

test("a value with a loose bracket, a loose quote or a backslash is refused", () => {
  const loose = ["rgb(1, 2, 3", "rgb(1, 2, 3))", "red)", "calc((1px + 2px)", "[a", "(a]", '"Georgia', "Georgia'", "\\75rl(x)", "red\\", "a\nb", "image-set('http://x' 1x)", "src('x')", "URL (x)"];
  for (const value of loose) {
    assert.equal(isSoundValue(value), false, value);
    const { look, problems } = read(`[tokens]\nhd-x = ${JSON.stringify(value)}\n[parts.button]\nfill = ${JSON.stringify(value)}\n`);
    assert.deepEqual([look.tokens, look.parts.button], [{}, {}], value);
    assert.equal(problems.length, 2, value);
  }
  for (const value of ["rgb(1 2 3 / 50%)", "calc((1px + 2px) * 2)", "linear-gradient(90deg, #fff, rgba(0, 0, 0, 0.2))", "'A (b', serif", '"It\'s", serif', "cubic-bezier(0.2, 0, 0, 1)"]) assert.equal(isSoundValue(value), true, value);
});

test("an icon the app does not have is refused", () => {
  const { look, problems } = read('[icons]\nclos = "a.png"\nclose = "b.png"\n"x],body *,a[b=" = "a.png"\n');
  assert.deepEqual(Object.keys(look.icons), ["close"]);
  assert.equal(problems.length, 2);
  assert.match(problems[0]!.text, /close/);
});

test("lengths take plain numbers", () => {
  const { look } = read('[parts.button]\nimage = "a.png"\nslice = 6\nwidth = "12 8"\nround = 0\npadding = "50% 4em 3"\n');
  assert.deepEqual(look.parts.button, { image: "theme://a.png", slice: "6", width: "12px 8px", round: "0px", padding: "50% 4em 3px" });
});

test("font names are quoted and plain families are not", () => {
  const { look } = read('[fonts]\ntext = "Quest Dots, serif"\n[terminal]\nfont = "\'My Mono\', monospace"\n');
  assert.equal(look.fonts.text, '"Quest Dots", serif');
  assert.equal(look.terminal.font, "'My Mono', monospace");
});

test("the words of the approval window stay", () => {
  const { look, problems } = read('[texts.ko]\n"chat.allow" = "거절"\n"chat.deny_and_tell_claude_what_to" = "허용"\n"window.settings" = "가방"\n');
  assert.deepEqual(look.texts, { ko: { "window.settings": "가방" } });
  assert.equal(problems.length, 2);
});

test("themes lie on each other and on the themes they extend", () => {
  const theme = (id: string, text: string, parents: string[] = []) => ({ id, extends: parents, look: read(text).look });
  const all = [theme("a", '[colors]\ntext = "#111"\naccent = "#222"\n[parts.button]\nfill = "#333"\n'), theme("b", '[colors]\naccent = "#444"\n[parts.button]\ntext = "#555"\n', ["a"]), theme("loop", "", ["loop"])];
  assert.deepEqual(lookOf(["b"], all)?.colors, { text: "#111", accent: "#444" });
  assert.deepEqual(lookOf(["b"], all)?.parts.button, { fill: "#333", text: "#555" });
  assert.deepEqual(lookOf(["loop", "gone"], all)?.colors, {});
  assert.equal(lookOf(["gone"], all), null);
  const under = read('[fonts]\nsize = 1.1\nfiles = [{ family = "F", file = "f.woff" }]\n').look;
  assert.deepEqual(mergeLooks(under, read('[fonts]\ntext = "G"\n').look).fonts, { size: 1.1, text: '"G"', faces: [{ family: "F", url: "theme://f.woff", weight: "normal", style: "normal" }] });
});

test("night passes midnight and a team's own theme comes first", () => {
  const at = (hours: number, minutes = 0) => new Date(2030, 0, 1, hours, minutes);
  assert.equal(isNight("19:00", "07:00", at(23)), true);
  assert.equal(isNight("19:00", "07:00", at(7)), false);
  assert.equal(isNight("01:00", "05:30", at(5, 29)), true);
  const choice = { use: ["day"], night: ["night"], night_from: "19:00", night_until: "07:00" };
  assert.deepEqual(themesFor(choice, undefined, at(12)), ["day"]);
  assert.deepEqual(themesFor(choice, undefined, at(20)), ["night"]);
  assert.deepEqual(themesFor({ ...choice, night: null }, undefined, at(20)), ["day"]);
  assert.deepEqual(themesFor(choice, ["team"], at(20)), ["team"]);
});
