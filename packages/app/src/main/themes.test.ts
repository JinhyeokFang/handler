import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { tr } from "@handler/shared/i18n";
import { lookOf } from "@handler/shared/theme-file";
import { followThemes, listThemes, saveTheme } from "./themes.js";

let home = "";
const kept = process.env.HANDLER_CONFIG_DIR;

before(() => {
  home = mkdtempSync(join(tmpdir(), "themes-"));
  process.env.HANDLER_CONFIG_DIR = home;
  const plugin = join(home, "a-plugin");
  mkdirSync(plugin);
  writeFileSync(join(plugin, "theme.toml"), '[colors]\ntext = "#101010"\n[backgrounds]\nwindow = "sky.png"\n');
  writeFileSync(join(plugin, "sky.png"), "sky");
  writeFileSync(join(home, "plugins.json"), JSON.stringify([{ plugin_id: "one.sky", plugin_root: plugin, enabled: true, name: "Sky", version: "2.0.0", description: "Blue" }, { plugin_id: "one.off", plugin_root: plugin, enabled: false, name: "Off" }]));
});

after(() => {
  if (kept === undefined) delete process.env.HANDLER_CONFIG_DIR;
  else process.env.HANDLER_CONFIG_DIR = kept;
  rmSync(home, { recursive: true, force: true });
});

test("themes come from plugins that are on and from the themes folder", () => {
  const themes = listThemes();
  assert.deepEqual(themes.map(({ id, name, version, own }) => ({ id, name, version, own })), [{ id: "one.sky", name: "Sky", version: "2.0.0", own: false }]);
  assert.match(themes[0]!.look.backgrounds.window![0]!.image!, /^handler-plugin:\/\/local\/one\.sky\/[0-9a-z]+\/sky\.png$/);
});

test("changes are saved as a new theme that extends the one in use, with its picture", () => {
  const picture = join(home, "my sea.png");
  writeFileSync(picture, "sea");
  const saved = saveTheme({ id: null, name: "나의 바다!", extends: ["one.sky"], changes: [{ section: "colors", key: "accent", value: "#ff0000" }, { section: "fonts", key: "size", value: 1.1 }, { section: "backgrounds", key: "window", value: { image: picture, size: "cover" }, file: "image" }] });
  assert.deepEqual(saved, { id: "나의-바다" });
  assert.equal(readFileSync(join(home, "themes", "나의-바다", "my-sea.png"), "utf8"), "sea");
  const themes = listThemes();
  const mine = themes.find(({ id }) => id === "나의-바다")!;
  assert.deepEqual([mine.name, mine.own, mine.problems], ["나의 바다!", true, []]);
  const look = lookOf(["나의-바다"], themes)!;
  assert.deepEqual(look.colors, { text: "#101010", accent: "#ff0000" });
  assert.equal(look.fonts.size, 1.1);
  assert.match(look.backgrounds.window![0]!.image!, /my-sea\.png$/);
});

test("an own theme is changed in place and keeps its comments", () => {
  const path = join(home, "themes", "나의-바다", "theme.toml");
  writeFileSync(path, `# mine\n${readFileSync(path, "utf8")}`);
  assert.deepEqual(saveTheme({ id: "나의-바다", name: "나의 바다!", extends: [], changes: [{ section: "colors", key: "accent", value: "#00ff00" }] }), { id: "나의-바다" });
  assert.match(readFileSync(path, "utf8"), /^# mine\n[\s\S]*accent = "#00ff00"/);
  assert.ok("error" in saveTheme({ id: "one.sky", name: "Sky", extends: [], changes: [] }));
});

test("a theme with the same name gets its own folder", () => {
  assert.deepEqual(saveTheme({ id: null, name: "나의 바다", extends: [], changes: [] }), { id: "나의-바다-2" });
  assert.ok(existsSync(join(home, "themes", "나의-바다-2", "theme.toml")));
});

test("a theme that starts from one that is not there says its line", () => {
  const folder = join(home, "themes", "lost");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "theme.toml"), 'name = "Lost"\nextends = ["one.skyy", "nowhere-at-all"]\n');
  const { problems } = listThemes().find(({ id }) => id === "lost")!;
  assert.deepEqual(problems, [
    { line: 2, text: tr("themes.problem_no_theme_near", { name: "one.skyy", near: "one.sky" }) },
    { line: 2, text: tr("themes.problem_no_theme", { name: "nowhere-at-all" }) },
  ]);
  rmSync(folder, { recursive: true });
});

test("saving a theme file is noticed", async () => {
  let told = () => {};
  const noticed = new Promise<void>((resolve) => (told = resolve));
  const follow = followThemes(() => told());
  const again = setInterval(() => writeFileSync(join(home, "themes", "나의-바다-2", "theme.toml"), `name = "x${Date.now()}"\n`), 200);
  try {
    await noticed;
  } finally {
    clearInterval(again);
    follow.stop();
  }
});
