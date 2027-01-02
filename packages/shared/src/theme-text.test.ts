import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "smol-toml";
import { setThemeText } from "./theme-text.js";

const at = (text: string, ...path: string[]) => path.reduce<unknown>((value, key) => (value as Record<string, unknown>)[key], parse(text));

const FORMS: Record<string, string> = {
  "a table": '[colors]\naccent = "#111"\n',
  "an inline table": 'colors = { accent = "#111", text = "#222" }\n',
  "a dotted key": 'colors.accent = "#111"\ncolors.text = "#222"\n\n[shape]\nround = 0\n',
  nothing: "",
};

for (const [name, text] of Object.entries(FORMS)) {
  test(`a color is changed and another is added in ${name}`, () => {
    const made = setThemeText(setThemeText(`# mine\n${text}`, "colors", "accent", "#abc"), "colors", "red", "#f00");
    assert.match(made, /^# mine\n/);
    assert.deepEqual([at(made, "colors", "accent"), at(made, "colors", "red")], ["#abc", "#f00"]);
    if (text.includes("text")) assert.equal(at(made, "colors", "text"), "#222");
  });
}

test("a part is changed in every way it can be written", () => {
  for (const text of ['[parts.button]\nfill = "#111"\n', '[parts]\nbutton = { fill = "#111", text = "#222" }\n', 'parts.button.fill = "#111"\n', 'parts = { button = { fill = "#111" } }\n', '[parts]\nbutton.fill = "#111"\n']) {
    assert.equal(at(setThemeText(text, "parts.button", "fill", "#abc"), "parts", "button", "fill"), "#abc", text);
  }
});

test("a background written as tables is replaced by the picked picture", () => {
  const picture = { image: "sea.png", size: "cover" };
  for (const text of ['[backgrounds.window]\nimage = "a.png"\n\n[colors]\ntext = "#111"\n', '[[backgrounds.window]]\nimage = "a.png"\n\n[[backgrounds.window]]\nimage = "b.png"\n\n[colors]\ntext = "#111"\n', '[backgrounds]\nwindow = "a.png"\nsidebar = "s.png"\n\n[colors]\ntext = "#111"\n']) {
    const made = setThemeText(text, "backgrounds", "window", picture);
    assert.deepEqual({ ...(at(made, "backgrounds", "window") as object) }, picture, text);
    assert.equal(at(made, "colors", "text"), "#111");
  }
});
