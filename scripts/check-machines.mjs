import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = process.argv[2] ?? dirname(dirname(fileURLToPath(import.meta.url)));
const source = join(root, "packages", "app", "src");
const exceptions = JSON.parse(readFileSync(join(root, "scripts", "machine-exceptions.json"), "utf8"));
const CARRIERS = /\b(?:HandlerBridge|PluginBridge|HostApi|Plugin\w*Context)\b/;
const KEEPS = new Set(["set", "add", "push", "unshift"]);
const { SyntaxKind: Kind } = ts;

function files(folder) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    return entry.isDirectory() ? files(path) : /\.ts$/.test(entry.name) && !/\.(?:test|d)\.ts$/.test(entry.name) ? [path] : [];
  });
}

function kept(tree) {
  const names = new Set();
  for (const statement of tree.statements) if (ts.isVariableStatement(statement)) for (const { name } of statement.declarationList.declarations) if (ts.isIdentifier(name)) names.add(name.text);
  return names;
}

const carries = (node, tree) => ts.isFunctionLike(node) && node.parameters.some(({ type }) => type && CARRIERS.test(type.getText(tree)));
const carriesInside = (node, tree) => ts.isClassLike(node) && node.members.some((member) => carries(member, tree) || (ts.isPropertyDeclaration(member) && member.type && CARRIERS.test(member.type.getText(tree))));

function locals(node) {
  const names = new Set();
  const add = (name) => {
    if (ts.isIdentifier(name)) names.add(name.text);
    else for (const element of name.elements) if (element.name) add(element.name);
  };
  for (const { name } of node.parameters ?? []) add(name);
  const visit = (each) => {
    if (ts.isVariableDeclaration(each)) add(each.name);
    if (!ts.isFunctionLike(each)) ts.forEachChild(each, visit);
  };
  if (node.body) ts.forEachChild(node.body, visit);
  return names;
}

function written(node) {
  if (ts.isBinaryExpression(node) && node.operatorToken.kind >= Kind.FirstAssignment && node.operatorToken.kind <= Kind.LastAssignment) {
    const plain = [Kind.NullKeyword, Kind.TrueKeyword, Kind.FalseKeyword, Kind.NumericLiteral].includes(node.right.kind);
    let target = node.left;
    while (ts.isElementAccessExpression(target) || ts.isPropertyAccessExpression(target)) target = target.expression;
    return !plain && ts.isIdentifier(target) ? target : null;
  }
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return null;
  const { expression, name } = node.expression;
  return KEEPS.has(name.text) && ts.isIdentifier(expression) ? expression : null;
}

const found = new Map();
let read = 0;
for (const path of files(join(source, "renderer"))) {
  const tree = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const outside = kept(tree);
  const rel = relative(source, path).replaceAll("\\", "/");
  read += 1;
  const visit = (node, inside, hidden) => {
    const within = inside || carries(node, tree) || carriesInside(node, tree);
    const own = ts.isFunctionLike(node) ? new Set([...hidden, ...locals(node)]) : hidden;
    const target = within ? written(node) : null;
    if (target && outside.has(target.text) && !own.has(target.text)) {
      const key = `${rel} ${target.text}`;
      found.set(key, [...(found.get(key) ?? []), tree.getLineAndCharacterOfPosition(target.getStart()).line + 1]);
    }
    ts.forEachChild(node, (child) => visit(child, within, own));
  };
  visit(tree, false, new Set());
}

const wrong = [...found].filter(([key]) => !(key in exceptions));
const stale = Object.keys(exceptions).filter((key) => !found.has(key));
if (wrong.length > 0) console.log(`■ code that is handed a bridge changes a value the whole window shares — ${wrong.length} (keep one per computer with PerBridge in per-bridge.ts, or give the reason in scripts/machine-exceptions.json)`);
for (const [key, lines] of wrong) console.log(`  packages/app/src/${key.replace(" ", `:${lines[0]}  `)}`);
if (stale.length > 0) console.log(`■ exceptions that no longer apply — ${stale.length}`);
for (const key of stale) console.log(`  ${key}`);
console.log(`\n${read} files, ${Object.keys(exceptions).length} exceptions, ${wrong.length + stale.length} problems`);
process.exit(wrong.length + stale.length > 0 ? 1 : 0);
