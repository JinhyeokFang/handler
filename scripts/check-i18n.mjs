import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = process.argv[2] ?? dirname(dirname(fileURLToPath(import.meta.url)));
const HANGUL = /[ㄱ-ㅎㅏ-ㅣ가-힣]/;
const SKIPPED = new Set(["node_modules", "dist", "dist-dev-ui", "locales", "__pycache__", ".git"]);
const SOURCE = "ko";
const SLOT = /\{\{|\}\}|\{(\w+)(?:([:#])([^{}]+))?\}/g;
const exceptions = JSON.parse(readFileSync(join(root, "scripts", "i18n-exceptions.json"), "utf8"));
const findings = new Map();
const named = (path) => relative(root, path).replaceAll("\\", "/");

function report(rule, where, detail) {
  const list = findings.get(rule) ?? [];
  findings.set(rule, list);
  list.push(`${where}  ${detail.replace(/\s+/g, " ").slice(0, 140)}`);
}

function files(folder) {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return SKIPPED.has(entry.name) ? [] : files(path);
    return entry.isFile() ? [path] : [];
  });
}

function slots(message) {
  const found = new Map();
  for (const [, name, kind, rest] of message.matchAll(SLOT)) {
    if (!name) continue;
    if (!found.has(name)) found.set(name, []);
    if (kind === "#") found.get(name).push(rest.split("|").length);
  }
  return found;
}

function allowed(rel, text) {
  const rule = exceptions[rel] ?? exceptions[`${dirname(rel)}/*`];
  if (!rule) return false;
  return !rule.only || rule.only.some((part) => text.includes(part));
}

function readScope(name, localesFolder, sources, reserved = () => false) {
  const names = existsSync(localesFolder) ? readdirSync(localesFolder).filter((each) => each.endsWith(".json")) : [];
  const catalogs = new Map(names.map((each) => [each.slice(0, -".json".length), JSON.parse(readFileSync(join(localesFolder, each), "utf8"))]));
  const own = catalogs.get(SOURCE) ?? {};
  const used = new Set();
  const given = new Map();
  const everywhere = (key) => new Set([...catalogs.values()].flatMap((messages) => [...slots(messages[key] ?? "").keys()]));
  const starts = new Set();

  for (const path of sources) {
    const rel = named(path);
    const source = readFileSync(path, "utf8");
    if (!/\.(ts|mjs|js)$/.test(path)) {
      source.split("\n").forEach((line, index) => {
        if (HANGUL.test(line) && !allowed(rel, line)) report("Korean text that skips the translation files", `${rel}:${index + 1}`, line.trim());
      });
      for (const [, key] of source.matchAll(/["'$\s]([a-z][\w-]*(?:\.[\w-]+)+)\b/g)) if (key in own) used.add(key);
      continue;
    }
    const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
    const at = (node) => `${rel}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    const visit = (node) => {
      if (ts.isStringLiteralLike(node) && node.text in own) used.add(node.text);
      if (ts.isTemplateExpression(node) && /^[a-z][\w-]*\.[\w.-]*$/.test(node.head.text)) starts.add(node.head.text);
      const piece = ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || node.kind === ts.SyntaxKind.RegularExpressionLiteral;
      if (piece && HANGUL.test(node.getText()) && !allowed(rel, node.getText())) report("Korean text that skips the translation files", at(node), node.getText());
      if (ts.isCallExpression(node) && ["tr", "t"].includes(node.expression.name?.text ?? node.expression.text) && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
        const key = node.arguments[0].text;
        if (/^[a-z][\w-]*\./.test(key)) {
          if (!(key in own)) report("key missing from the translation files", at(node), key);
          else given.set(key, [...(given.get(key) ?? []), checkValues(at(node), key, everywhere(key), node.arguments[1])]);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
  }

  for (const [language, messages] of catalogs) {
    const rel = named(join(localesFolder, `${language}.json`));
    const keys = Object.keys(messages);
    if (keys.join("\n") !== [...keys].sort().join("\n")) report("keys are not in alphabetical order", rel, "sort the keys");
    for (const key of Object.keys(own)) if (!(key in messages)) report("text without a translation", rel, `${key}  ${own[key]}`);
    const forms = new Intl.PluralRules(language).resolvedOptions().pluralCategories.length;
    for (const key of keys) {
      if (!(key in own)) report("key missing from ko.json", rel, key);
      if (typeof messages[key] !== "string" || messages[key].trim() === "") report("empty text", rel, key);
      if (language !== SOURCE && HANGUL.test(messages[key]) && !(exceptions[rel]?.keys ?? []).includes(key)) report("Korean left in a translation", rel, `${key}  ${messages[key]}`);
      const mine = slots(messages[key]);
      const theirs = slots(own[key] ?? messages[key]);
      const lost = [...theirs.keys()].filter((slot) => !mine.has(slot));
      const extra = [...mine.keys()].filter((slot) => !theirs.has(slot) && !(given.get(key)?.every((names) => names === null || names.includes(slot)) ?? false));
      if (lost.length + extra.length > 0) report("placeholders differ from ko.json", rel, `${key}  ${[...lost.map((slot) => `missing ${slot}`), ...extra.map((slot) => `extra ${slot}`)].join(", ")}`);
      for (const [slot, counts] of mine) if (counts.some((count) => count !== forms)) report("wrong number of plural forms", rel, `${key}  ${slot} needs ${forms}`);
    }
  }
  if (catalogs.size > 0 && !catalogs.has("en")) report("no English translation file", name, relative(root, localesFolder));
  for (const key of Object.keys(own)) if (key.includes("@") && !(key.split("@")[0] in own && ["windows", "linux", "other"].includes(key.split("@")[1]))) report("text for one system has no common text", name, key);
  for (const key of Object.keys(own)) if (!used.has(key.split("@")[0]) && !reserved(key) && ![...starts].some((start) => key.startsWith(start))) report("unused text", relative(root, join(localesFolder, `${SOURCE}.json`)), `${key}  ${own[key]}`);
  return [catalogs.size, Object.keys(own).length];
}

function checkValues(where, key, wanted, values) {
  if (!values) {
    if (wanted.size > 0) report("value not passed", where, `${key}  ${[...wanted].join(", ")}`);
    return [];
  }
  if (!ts.isObjectLiteralExpression(values) || values.properties.some(ts.isSpreadAssignment)) return null;
  const given = values.properties.map((property) => property.name.text);
  for (const name of wanted) if (!given.includes(name)) report("value not passed", where, `${key}  ${name}`);
  for (const name of given) if (!wanted.has(name)) report("unused value", where, `${key}  ${name}`);
  return given;
}

const isSource = (path) => /\.(ts|mjs|js|py|sh|html|toml)$/.test(path) || (!basename(path).includes(".") && basename(path) !== "LICENSE");
const isTest = (path) => /\.test\.ts$/.test(path);
const shell = join(root, "packages", "daemon", "shell");
const parts = readdirSync(shell).map((name) => join(shell, name)).filter((folder) => existsSync(join(folder, "locales")));
const packaged = files(join(root, "packages")).filter((path) => isSource(path) && !isTest(path) && !parts.some((folder) => path.startsWith(`${folder}${sep}`)));
const [languages, count] = readScope("packages", join(root, "packages", "shared", "src", "locales"), packaged);
const called = readFileSync(join(root, "packages", "daemon", "src", "plugins", "core-parts.ts"), "utf8");
let owned = 0;
for (const folder of parts) owned += readScope(basename(folder), join(folder, "locales"), files(folder).filter(isSource), (key) => called.includes(key))[1];

for (const [rule, items] of findings) {
  console.log(`■ ${rule} — ${items.length}`);
  for (const item of items) console.log(`  ${item}`);
}
const total = [...findings.values()].reduce((sum, items) => sum + items.length, 0);
console.log(`\n${languages} languages, ${count} texts, ${owned} script texts, ${total} problems`);
process.exit(total > 0 ? 1 : 0);
