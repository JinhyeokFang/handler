import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeLooks, parseTheme } from "@handler/shared/theme-file";
import { approvalRules } from "./approval.js";
import { checkedLook } from "./checked.js";
import { colorsOf, compileLook, spriteStyle, terminalOf } from "./compile.js";
import { hardToRead, hexOf, ratio, readableColor, readColor } from "./contrast.js";

Object.assign(globalThis, { CSS: { escape: (name: string) => name, supports: () => true } });

const look = (text: string) => parseTheme(text, (file) => `handler-plugin://local/t/1/${file}`).look;

test("colors read from hex and rgb", () => {
  assert.deepEqual(readColor("#fff"), [255, 255, 255, 1]);
  assert.deepEqual(readColor("rgba(1, 2, 3, 0.5)"), [1, 2, 3, 0.5]);
  assert.deepEqual(readColor("rgb(1 2 3 / 50%)"), [1, 2, 3, 0.5]);
  assert.equal(readColor("var(--x)"), null);
  assert.equal(hexOf([255, 0, 16, 1]), "#ff0010");
});

test("the better color always reads", () => {
  for (const back of ["#000000", "#ffffff", "#777777", "#c08040", "#2a5f8f"]) {
    for (const front of ["#808080", "#101010", "#f0f0f0", "#ff0000"]) {
      assert.ok(ratio(readColor(readableColor(readColor(front)!, readColor(back)!))!, readColor(back)!) >= 4.5, `${front} on ${back}`);
    }
  }
});

test("hard colors are told with a value that reads", () => {
  const made = look('[colors]\nbackground = "#101010"\ntext = "#303030"\n[parts.button]\nfill = "#ffffff"\ntext = "#eeeeee"\n');
  const found = hardToRead(made, colorsOf(made), terminalOf(made, readColor), readColor);
  assert.ok(found.some(({ section, key }) => section === "colors" && key === "text"));
  assert.ok(found.some(({ section, key }) => section === "parts.button" && key === "text"));
});

test("a dark part of a light theme keeps its own words readable under the pointer", () => {
  const css = compileLook(look('[colors]\nbackground = "#ffffff"\ntext = "#202020"\nhover = "#f4e0ae"\n[parts.chat_header]\ntext = "#fff1cf"\n[parts.menu]\ntext = "#202020"\n'), readColor);
  const line = (place: string) => css.split("\n").find((each) => each.includes(place) && each.includes("--hd-hover"));
  assert.match(line(".ag-footer")!, /--ag-hover:color-mix\(in srgb, #fff1cf/);
  assert.match(line(".ag-footer-more")!, /--ag-hover:#f4e0ae/);
});

test("a light theme brings its own text, terminal and code colors", () => {
  const css = compileLook(look('base = "light"\n'), readColor);
  assert.match(css, /--hd-bg:#faf8f3!important/);
  assert.match(css, /color-scheme:light!important/);
  assert.match(css, /--hd-ansi-1:#b3261e!important/);
  assert.match(css, /hljs-keyword/);
});

test("a picture lies on the color of its place and keeps the edge it does not move along", () => {
  const css = compileLook(look('[colors]\nsidebar = "#123456"\n[backgrounds]\nsidebar = { image = "a.png", position = "left bottom", move = "left", tile = 64 }\n'), readColor);
  assert.match(css, /--hd-sidebar-tint:#123456!important/);
  const rules = css.split("\n").filter((line) => line.includes("#sidebar"));
  assert.ok(rules.some((line) => line.includes("background-image:url")));
  assert.ok(rules.every((line) => !/[{;]background:/.test(line) && !line.includes("background-color")));
  assert.match(css, /@keyframes theme-place-sidebar\{to\{background-position:calc\(0% \+ -64px\) 100%\}\}/);
});

test("a light theme or a light back alone gives the terminal colors that read on it", () => {
  for (const text of ['base = "light"\n', '[terminal]\nbackground = "#ffffff"\n', 'base = "light"\n[terminal]\nbackground = "#101010"\n', 'base = "light"\n[colors]\nbackground = "#eee8d5"\n', '[colors]\nbackground = "#0a1e2b"\n']) {
    const made = look(text);
    const terminal = terminalOf(made, readColor);
    const back = readColor(terminal.background)!;
    assert.ok(ratio(readColor(terminal.text)!, back) >= 4.5, text);
    for (const at of [1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14]) assert.ok(ratio(readColor(terminal.colors[at]!)!, back) >= 3, `${text} ${at}`);
    assert.deepEqual(hardToRead(made, colorsOf(made), terminal, readColor).filter(({ section }) => section === "terminal"), [], text);
  }
});

test("colors of the terminal that do not read are told with a whole list that does", () => {
  const list = Array.from({ length: 16 }, (_, at) => (at === 4 ? "#202040" : "#dddddd"));
  const made = look(`[terminal]\nbackground = "#101010"\ncolors = ${JSON.stringify(list)}\n`);
  const [found] = hardToRead(made, colorsOf(made), terminalOf(made, readColor), readColor).filter(({ section }) => section === "terminal");
  assert.equal(found!.key, "colors");
  assert.ok(ratio(readColor(found!.value![4]!)!, readColor("#101010")!) >= 3);
  assert.deepEqual(found!.value!.filter((_, at) => at !== 4), list.filter((_, at) => at !== 4));
});

test("a picker keeps its arrow whatever its box looks like", () => {
  for (const part of ['fill = "#eeeeee"', 'image = "slot.png"\nslice = 3', 'image = "slot.png"\nhover = "slot-on.png"\nslice = "3 fill"']) {
    const rules = compileLook(look(`[parts.input]\n${part}\ntext = "#332211"\n`), readColor).split("\n").filter((line) => line.includes("select.st-select"));
    assert.equal(rules.length, 2, part);
    for (const line of rules) {
      assert.match(line, /background-image:url\("data:image\/svg\+xml,[^"]*%23332211/);
      assert.doesNotMatch(line, /\bfill!|background-image:none/);
    }
  }
});

test("words a theme leaves out read on the fill of their part", () => {
  const css = compileLook(look('[colors]\nbackground = "#f8ebc8"\ntext = "#3b2a1a"\nblue = "#2c5fa0"\n[parts.pane_title]\nimage = "a.png"\nfill = "#83502c"\ntext = "#fff1cf"\n'), readColor);
  const line = css.split("\n").find((each) => each.includes(".pane-title") && each.includes("--hd-text-tertiary"))!;
  for (const name of ["hd-text-secondary", "hd-text-tertiary", "hd-blue", "hd-accent", "hd-red"]) assert.ok(ratio(readColor(new RegExp(`--${name}:([^!]+)!`).exec(line)![1]!)!, readColor("#83502c")!) >= 4.5, name);
});

test("the edge of the terminal has the back the terminal has", () => {
  const css = compileLook(look('[terminal]\nbackground = "#ffffff"\n'), readColor);
  assert.match(css, /:is\(\.pane-terminal, \.pane-terminal \.xterm-viewport\)\{background-color:#ffffff!important\}/);
});

test("corners set by hand win over a flat theme, and its text grows with the size", () => {
  const theme = '[shape]\nround = 0\nflat = true\n[tokens]\nhd-text-13 = "calc(14px * var(--hd-text-scale))"\n';
  assert.match(compileLook(look(theme), readColor), /border-radius:0!important/);
  const css = compileLook(mergeLooks(look(theme), look("[shape]\nround = 1\n[fonts]\nsize = 1.4\n")), readColor);
  assert.doesNotMatch(css, /html:root \*,[^{]*\{border-radius:0/);
  assert.match(css, /--hd-text-scale:1\.4!important/);
  assert.match(css, /--hd-text-13:calc\(14px \* var\(--hd-text-scale\)\)/);
});

test("nothing of a theme moves while the window is not seen", () => {
  const css = compileLook(look('[status]\nworking = { image = "a.png", frames = 4 }\n'), readColor);
  assert.match(css, /body\.unseen :is\(\*, #a#a#a\)[^{]*\{animation:none!important\}/);
  assert.doesNotMatch(spriteStyle({ image: "a.png", frames: 4, seconds: 1, size: null, tint: false }, true), /!important/);
});

test("a button inside a title keeps the font of the window", () => {
  assert.match(compileLook(look('[fonts]\nheading = "Serif"\n'), readColor), /:where\(button, input, select\)\{font-family:var\(--hd-font\)!important\}/);
});

test("the approval window gets measured colors and nothing a theme wrote", () => {
  const made = look('[colors]\nbackground = "#222222"\npanel = "#222222"\ntext = "#222222"\naccent = "#232323"\n[fonts]\nsize = 0.5\n[parts.approval]\nimage = "a.png"\nslice = "9 fill"\nwidth = 400\nfill = "#333333"\ntext = "#333333"\npadding = "0 0 0 900px"\n[parts.code]\nfill = "#444444"\ntext = "#444444"\n');
  const rules = approvalRules(made, readColor);
  const rows = (at: string) => rules.find((rule) => rule.at === at)!.rows;
  const root = rows(".ag-safe");
  for (const name of ["--hd-text", "--hd-text-secondary", "--hd-text-tertiary", "--hd-accent", "--hd-red"]) assert.ok(ratio(readColor(root[name]!)!, readColor("#333333")!) >= 4.5, name);
  assert.equal(root["--hd-text-scale"], "0.9");
  const dialog = rows(".ag-safe :is(.ag-dialog)");
  assert.equal(dialog["border-image-width"], "24px");
  assert.equal(dialog["border-image-slice"], "9");
  assert.equal(dialog.padding, "24px");
  const block = rows(".ag-safe :is(.ag-pre, pre, .ag-diff, .ag-plan-body, textarea)");
  assert.ok(ratio(readColor(block.color!)!, readColor("#444444")!) >= 4.5);
  assert.ok(rules.every(({ at }) => at.startsWith(".ag-safe")));
  const named = approvalRules(made, readColor, (variable) => variable.replace("--", "--k9-"));
  assert.doesNotMatch(JSON.stringify(named), /--(?!k9-)/);
});

test("the approval window never takes a font of a theme", () => {
  const rules = approvalRules(look('[fonts]\ntext = "Liar"\nmono = "Liar"\nfiles = [{ family = "Liar", file = "liar.woff2" }]\n[parts.approval]\nfont = "Liar"\n[parts.code]\nfont = "Liar"\n'), readColor);
  assert.doesNotMatch(JSON.stringify(rules), /Liar|font-family|--hd-font/);
});

test("no rule of a theme names the approval window or a layer", () => {
  const css = compileLook(look('[parts.approval]\nfill = "#333333"\n[parts.dialog]\nfill = "#444444"\n'), readColor);
  assert.doesNotMatch(css, /@layer|ag-permission|ag-trust|ag-plan(?!-body)|#333333/);
});

test("a value that does not fit its place is left out and told", () => {
  const made = look('[colors]\ntext = "12px"\naccent = "#123456"\n[parts.button]\nround = "red"\nfill = "#654321"\n[shape]\nshadow = "big"\n[icons]\nclose = { image = "a.png", size = "wide" }\n');
  const fits: Record<string, RegExp> = { color: /^#/, "border-radius": /^\d/, "box-shadow": /^none$/, width: /^\d/, background: /^#/ };
  const { look: kept, wrong } = checkedLook(made, (property, value) => fits[property]!.test(value));
  assert.deepEqual(wrong.sort(), ["colors.text", "icons.close.size", "parts.button.round", "shape.shadow"]);
  assert.deepEqual(kept.colors, { accent: "#123456" });
  assert.deepEqual(kept.parts.button, { fill: "#654321" });
  assert.equal(kept.icons.close!.size, null);
});

test("a look kept from before cannot break out of its rule", () => {
  const made = { ...look(""), colors: { text: "red}*{display:none" }, tokens: { "--hd-round": "1;} body{opacity:0" }, icons: { 'x"],body *,a[b="': { image: "a.png", frames: 1, seconds: 1, size: null, tint: false } } };
  const { look: kept, wrong } = checkedLook(made, () => true);
  assert.deepEqual(wrong.sort(), ["colors.text", "icons.x\"],body *,a[b=\"", "tokens.--hd-round"]);
  const css = compileLook(kept, readColor);
  assert.doesNotMatch(css, /display:none!important\}\*|body\{opacity:0|body \*/);
});
