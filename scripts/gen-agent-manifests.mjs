import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "packages/daemon/src/agent/manifests");
const files = readdirSync(dir).filter((name) => name.endsWith(".toml")).sort();
const lines = ["export const BUNDLED_MANIFEST_FILES: Record<string, string> = {"];
for (const name of files) {
  lines.push(`  ${JSON.stringify(name)}: ${JSON.stringify(readFileSync(join(dir, name), "utf8"))},`);
}
lines.push("};", "");
lines.push(`export const BUNDLED_CLAUDE_HOOK = ${JSON.stringify(readFileSync(join(root, "hooks/handler-agent-state.sh"), "utf8"))};`, "");
writeFileSync(join(root, "packages/daemon/src/agent/bundled.ts"), lines.join("\n"));
console.log(`${files.length} manifests -> packages/daemon/src/agent/bundled.ts`);

const assets = join(root, "vendor-ref/herdr/src/integration/assets");
if (existsSync(assets)) {
  const wanted = readdirSync(assets, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "claude")
    .flatMap((entry) => readdirSync(join(assets, entry.name)).filter((name) => !name.endsWith(".ps1") && !name.includes(".test.")).map((name) => `${entry.name}/${name}`))
    .sort();
  const renamed = (text) => text.replace(/herdr(?!:)/g, "handler").replace(/Herdr/g, "Handler").replace(/HERDR_/g, "HANDLER_");
  const out = ["export const INTEGRATION_ASSETS = {", ...wanted.map((name) => `  ${JSON.stringify(renamed(name))}: ${JSON.stringify(renamed(readFileSync(join(assets, name), "utf8")))},`), "} as const;", ""];
  writeFileSync(join(root, "packages/daemon/src/agent/bundled-integrations.ts"), out.join("\n"));
  console.log(`${wanted.length} integration files -> packages/daemon/src/agent/bundled-integrations.ts`);
}
