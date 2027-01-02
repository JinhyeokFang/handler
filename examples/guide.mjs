import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { here } from "./kit.mjs";

export const docs = join(here, "..", "docs");
export const guideOf = (language) => join(docs, language === "en" ? "plugin-guide.md" : `plugin-guide.${language}.md`);

const BASE = (name) => `id = "my.dice"\nname = "${name}"\nversion = "0.1.0"\nplatforms = ["macos", "linux", "windows"]\n`;

export function blocksOf(language) {
  const text = readFileSync(guideOf(language), "utf8");
  return [...text.matchAll(/^```(\w+)([^\n]*)\n([\s\S]*?)^```$/gm)].map(([, kind, info, code]) => ({ kind, code, whole: /\bwhole\b/.test(info), ...Object.fromEntries([...info.matchAll(/(\w+)=(\S+)/g)].map(([, key, value]) => [key, value])) }));
}

export function firstSteps(language) {
  return blocksOf(language).filter(({ run }) => run === "first").map(({ code }) => code);
}

export function pluginsOf(language) {
  const named = blocksOf(language).filter(({ plugin }) => plugin);
  return Map.groupBy(named, ({ plugin }) => plugin);
}

export function writePlugin(folder, name, files) {
  const has = (file) => files.some((entry) => entry.file === file);
  const app = has("app.js") ? `\n[app]\nscript = "app.js"\n${has("style.css") ? 'style = "style.css"\n' : ""}` : "";
  mkdirSync(folder, { recursive: true });
  if (!has("handler-plugin.toml")) writeFileSync(join(folder, "handler-plugin.toml"), BASE(name) + app);
  for (const { file, code, whole } of files) {
    mkdirSync(dirname(join(folder, file)), { recursive: true });
    if (file !== "handler-plugin.toml" || whole) writeFileSync(join(folder, file), code);
    else {
      const top = /^requires = .*\n/m.exec(code)?.[0] ?? "";
      writeFileSync(join(folder, file), `${BASE(name)}${top}${app}\n${code.replace(top, "")}`);
    }
  }
  return folder;
}
