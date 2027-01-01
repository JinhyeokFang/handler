import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const ALLOWED = new Set(["MIT", "ISC", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "BlueOak-1.0.0", "0BSD", "Unlicense", "CC0-1.0"]);
const WITH_THEIR_OWN = ["electron"];
const SEPARATOR = "=".repeat(72);
const read = (path) => JSON.parse(readFileSync(path, "utf8"));

function folderOf(name, from) {
  for (let dir = from; ; dir = dirname(dir)) {
    const found = join(dir, "node_modules", name);
    if (existsSync(join(found, "package.json"))) return found;
    if (dir === dirname(dir)) return null;
  }
}

function shipped() {
  const found = new Map();
  const visit = (name, from, optional, parent = null) => {
    if (name.startsWith("@handler/")) return;
    const folder = folderOf(name, from);
    if (!folder && !optional) throw new Error(`${name} is not installed; run npm ci first`);
    if (!folder || found.has(folder)) return;
    const { version, license, dependencies = {}, optionalDependencies = {} } = read(join(folder, "package.json"));
    found.set(folder, { name, version, license, folder, parent });
    for (const each of Object.keys(dependencies)) visit(each, folder, each in optionalDependencies);
    for (const each of Object.keys(optionalDependencies)) visit(each, folder, true, folder);
  };
  for (const each of readdirSync(join(root, "packages"))) {
    const folder = join(root, "packages", each);
    if (!existsSync(join(folder, "package.json"))) continue;
    const { dependencies = {}, optionalDependencies = {} } = read(join(folder, "package.json"));
    for (const name of Object.keys(dependencies)) visit(name, folder, false);
    for (const name of Object.keys(optionalDependencies)) visit(name, folder, true);
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function textOf(folder) {
  const names = readdirSync(folder).filter((name) => /^(licen[cs]e|copying|notice)/i.test(name));
  return names.map((name) => readFileSync(join(folder, name), "utf8").trim()).join("\n\n");
}

const packages = shipped();
const fromSameScope = ({ name, license }) => packages.filter((other) => name.startsWith("@") && other.license === license && other.name.startsWith(`${name.split("/")[0]}/`)).map(({ folder }) => textOf(folder)).find(Boolean);
const fromParent = ({ license, parent }) => parent && packages.some((other) => other.folder === parent && other.license === license) && textOf(parent);
const refused = packages.filter(({ license }) => !ALLOWED.has(license));
for (const { name, version, license } of refused) console.error(`${name} ${version}: ${license ?? "no license"} is not on the list of licenses Handler can ship`);
if (refused.length > 0) process.exit(1);

const out = process.argv[2];
if (out) {
  const own = readdirSync(join(root, "licenses")).sort().map((name) => `${name.replace(/\.txt$/, "")}\n\n${readFileSync(join(root, "licenses", name), "utf8").trim()}`);
  const parts = packages.map((each) => {
    const text = textOf(each.folder) || fromSameScope(each) || fromParent(each);
    if (!text) throw new Error(`${each.name} has no license text`);
    return `${each.name} ${each.version} (${each.license})\n\n${text}`;
  });
  const head = `Handler includes the software below. herdr, which Handler is based on, uses the Apache License 2.0 in the LICENSE file.\n${WITH_THEIR_OWN.join(", ")} comes with its own license files in the app.`;
  writeFileSync(out, `${[head, ...own, ...parts].join(`\n\n${SEPARATOR}\n\n`)}\n`);
}
console.log(`${packages.length} packages, all with a license Handler can ship`);
