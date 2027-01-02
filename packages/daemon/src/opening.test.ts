import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { OPENING } from "@handler/shared/intercept-chain";

const NOT_OPENING: Record<string, string> = {
  "pane.move": "moves a pane that is already open",
  "side.open": "shows the side panel of a tab",
  "side.back": "puts a tab back into the side panel",
  "side.console": "shows the terminal in the side panel",
};
const MAKERS = new Set(["newPane", "makeTabId"]);

function openers(): Map<string, string[]> {
  const folder = fileURLToPath(new URL("../", import.meta.url)).replaceAll("\\", "/");
  const config = ts.getParsedCommandLineOfConfigFile(join(folder, "tsconfig.json"), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined })!;
  const program = ts.createProgram(config.fileNames.filter((name) => !name.endsWith(".test.ts")), { ...config.options, noEmit: true });
  const checker = program.getTypeChecker();
  const own = program.getSourceFiles().filter((file) => file.fileName.startsWith(`${folder}src/`));
  const every = (node: ts.Node, run: (each: ts.Node) => void): void => {
    run(node);
    node.forEachChild((child) => every(child, run));
  };
  const implementers = new Map<ts.Symbol, ts.ClassDeclaration[]>();
  for (const file of own)
    every(file, (node) => {
      if (!ts.isClassDeclaration(node)) return;
      for (const clause of node.heritageClauses ?? [])
        for (const type of clause.types) {
          const symbol = checker.getTypeAtLocation(type).symbol as ts.Symbol | undefined;
          if (symbol) implementers.set(symbol, [...(implementers.get(symbol) ?? []), node]);
        }
    });
  const declared = (node: ts.Node): ts.Declaration[] => {
    let symbol = ts.isShorthandPropertyAssignment(node) ? checker.getShorthandAssignmentValueSymbol(node) : checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    if (!symbol) return [];
    const { name } = symbol;
    return (symbol.declarations ?? []).flatMap((one) => {
      const around = one.parent && (ts.isInterfaceDeclaration(one.parent) || ts.isClassDeclaration(one.parent)) ? checker.getTypeAtLocation(one.parent).symbol : null;
      const same = around ? (implementers.get(around) ?? []).flatMap((each) => each.members.filter((member) => member.name?.getText() === name)) : [];
      return [one, ...same];
    });
  };
  const bodyOf = (one: ts.Node): ts.Node | null => {
    if (ts.isFunctionLike(one)) return (one as ts.FunctionLikeDeclaration).body ?? null;
    if ((ts.isVariableDeclaration(one) || ts.isPropertyDeclaration(one) || ts.isPropertyAssignment(one)) && one.initializer) return ts.isFunctionLike(one.initializer) || ts.isCallExpression(one.initializer) || ts.isIdentifier(one.initializer) ? one.initializer : null;
    return null;
  };
  const wayTo = (start: ts.Node): string[] | null => {
    const seen = new Set<ts.Node>();
    const waiting: [ts.Node, string[]][] = [[start, []]];
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const [node, way] = next;
      if (seen.has(node)) continue;
      seen.add(node);
      let found: string[] | null = null;
      every(node, (each) => {
        if (found || !(ts.isIdentifier(each) || ts.isPrivateIdentifier(each))) return;
        const at = ts.isShorthandPropertyAssignment(each.parent) ? each.parent : each;
        for (const one of declared(at)) {
          if (!own.includes(one.getSourceFile())) continue;
          const name = each.text;
          const kept = name === "panes" && one.getSourceFile().fileName.endsWith("/state.ts") && /\.panes\.set$/.test(each.parent.parent.getText());
          if (MAKERS.has(name) || kept) return void (found = [...way, name]);
          const body = bodyOf(one);
          if (body) waiting.push([body, [...way, name]]);
        }
      });
      if (found) return found;
    }
    return null;
  };
  const ways = new Map<string, string[]>();
  let methods = 0;
  for (const file of own)
    every(file, (node) => {
      if (!ts.isPropertyAssignment(node) && !ts.isMethodDeclaration(node)) return;
      const named = ts.isComputedPropertyName(node.name) ? checker.getTypeAtLocation(node.name.expression) : null;
      const method = ts.isStringLiteral(node.name) ? node.name.text : named?.isStringLiteral() ? named.value : "";
      if (!/^[a-z_]+(\.[a-z_]+)+$/.test(method)) return;
      const start = ts.isMethodDeclaration(node) ? node.body : node.initializer;
      if (!start) return;
      methods += 1;
      const way = wayTo(start);
      if (way) ways.set(method, way);
    });
  assert.ok(methods > 200, `${methods} methods`);
  return ways;
}

test("every daemon method that makes a pane, a tab, or a workspace goes through pane.open", () => {
  const ways = openers();
  for (const [name, way] of ways) assert.ok(OPENING.has(name) || name in NOT_OPENING, `${name} opens something (${way.join(" > ")}): add it to OPENING in packages/shared/src/intercept-chain.ts`);
  for (const name of [...OPENING, ...Object.keys(NOT_OPENING)]) assert.ok(ways.has(name), `${name} opens nothing`);
});
