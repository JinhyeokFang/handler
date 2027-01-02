import { build } from "esbuild";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = dirname(dirname(fileURLToPath(import.meta.url)));
const daemonDir = join(root, "packages", "daemon");
const PLATFORM = /-(linux|win32|darwin)-(x64|arm64)(-musl)?$/;
const SDK = "@anthropic-ai/claude-agent-sdk";
const EXTERNAL = ["node-pty", SDK];

function packageDir(name, from) {
  for (let dir = from; ; dir = dirname(dir)) {
    const found = join(dir, "node_modules", name);
    if (existsSync(join(found, "package.json"))) return found;
    if (dir === dirname(dir)) return null;
  }
}

function copyPackage(name, from, into, target, seen) {
  if (seen.has(name)) return;
  const source = packageDir(name, from);
  if (!source && PLATFORM.exec(name)?.[0] === target) throw new Error(`${name} is not installed; it is needed to build for ${target.slice(1)}`);
  if (!source) return;
  seen.add(name);
  cpSync(source, join(into, "node_modules", name), { recursive: true, dereference: true, filter: (path) => !/\/(test|tests|docs|\.github)$/.test(path) });
  const { dependencies = {}, peerDependencies = {}, optionalDependencies = {} } = JSON.parse(readFileSync(join(source, "package.json"), "utf8"));
  const optional = Object.keys(optionalDependencies).filter((each) => (PLATFORM.exec(each)?.[0] ?? target) === target);
  for (const each of [...Object.keys(dependencies), ...Object.keys(peerDependencies), ...optional]) copyPackage(each, source, into, target, seen);
}

export function copyExternals(into, platform, arch, withSdk = false) {
  const target = `-${platform}-${arch}`;
  const seen = new Set();
  copyPackage("node-pty", daemonDir, into, target, seen);
  if (platform === "win32") copyPackage("koffi", daemonDir, into, target, seen);
  if (withSdk) cpSync(packageDir(SDK, daemonDir), join(into, "node_modules", SDK), { recursive: true, dereference: true });
  const prebuilds = join(into, "node_modules", "node-pty", "prebuilds");
  for (const name of readdirSync(prebuilds)) if (`-${name}` !== target) rmSync(join(prebuilds, name), { recursive: true, force: true });
  if (platform === "darwin") chmodSync(join(prebuilds, `${platform}-${arch}`, "spawn-helper"), 0o755);
}

export async function bundleNode(outdir, entries) {
  mkdirSync(outdir, { recursive: true });
  for (const [name, source] of Object.entries(entries)) {
    await build({
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node24",
      external: EXTERNAL,
      banner: { js: 'import { createRequire as __handlerCreateRequire } from "node:module"; const require = __handlerCreateRequire(import.meta.url);' },
      logLevel: "warning",
      entryPoints: [join(root, "packages", source)],
      outfile: join(outdir, `${name}.js`),
    });
  }
}

export const DAEMON_ENTRIES = {
  daemon: "daemon/src/main.ts",
  holder: "daemon/src/holder/main.ts",
  "search-indexer": "daemon/src/search/indexer-main.ts",
  "search-searcher": "daemon/src/search/searcher-main.ts",
  "search-stores": "daemon/src/search/stores-main.ts",
  "plugin-watch": "daemon/src/plugins/watch-main.ts",
  cli: "cli/src/main.ts",
};
