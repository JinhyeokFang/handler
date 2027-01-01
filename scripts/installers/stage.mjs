import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { bundleNode, copyExternals, DAEMON_ENTRIES, root } from "../node-bundle.mjs";

const DOWNLOAD_TRIES = 4;

export const APP_NAME = "Handler";
export const SYSTEMS = { darwin: "mac", win32: "windows", linux: "linux" };
export const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
export const electronVersion = JSON.parse(readFileSync(join(root, "node_modules", "electron", "package.json"), "utf8")).version;
const shellSource = join(root, "packages", "daemon", "shell");
const windows = process.platform === "win32";
if (existsSync(join(root, ".env"))) process.loadEnvFile(join(root, ".env"));

function npm(...args) {
  execFileSync(windows ? "npm.cmd" : "npm", args, { cwd: root, stdio: "inherit", shell: windows });
}

function contentHash(folder) {
  const hash = createHash("sha256");
  for (const file of readdirSync(folder, { recursive: true }).map(String).sort()) if (statSync(join(folder, file)).isFile()) hash.update(`${file}\0`).update(readFileSync(join(folder, file)));
  return hash.digest("hex").slice(0, 12);
}

export async function stageApp(stage, platform, arch) {
  execFileSync(process.execPath, [join(root, "node_modules", "typescript", "bin", "tsc"), "-b", "packages/shared", "packages/daemon", "packages/tui", "packages/cli"], { cwd: root, stdio: "inherit" });
  npm("run", "build", "-w", "@handler/app");
  const appDist = join(root, "packages", "app", "dist");
  const dist = join(stage, "dist");
  mkdirSync(dist, { recursive: true });
  for (const name of readdirSync(appDist)) if (!name.endsWith(".map") && name !== "test") cpSync(join(appDist, name), join(dist, name), { recursive: true });
  const skipped = [...readdirSync(join(shellSource, "bin")).filter((name) => /^handler(\.|$)/.test(name)).map((name) => join(shellSource, "bin", name)), join(shellSource, "herdr")];
  cpSync(shellSource, join(stage, "shell"), { recursive: true, filter: (path) => !skipped.includes(path) && !/[\\/]\.(zsh_history|DS_Store)$/.test(path) });
  for (const assets of [join(root, "packages", "app", "assets"), join(root, "packages", "cli", "assets")]) cpSync(assets, join(stage, "assets"), { recursive: true });
  await bundleNode(dist, { ...DAEMON_ENTRIES, ...(platform === "darwin" ? {} : { setup: "app/src/main/setup.ts" }) });
  const names = platform === "linux" ? { desktopName: "handler.desktop" } : {};
  writeFileSync(join(stage, "package.json"), `${JSON.stringify({ name: "handler", productName: APP_NAME, version, type: "module", main: "dist/main.js", private: true, ...names }, null, 2)}\n`);
  copyExternals(stage, platform, arch, process.env.HANDLER_BUNDLE_CLAUDE_SDK === "1");
  writeFileSync(join(stage, "build.json"), `${JSON.stringify({ version, build: contentHash(dist) })}\n`);
}

export function addCommands(resources, { handler, links = true }) {
  const bin = join(resources, "bin");
  mkdirSync(bin, { recursive: true });
  for (const [name, text] of Object.entries(handler)) writeFileSync(join(bin, name), text, { mode: 0o755 });
  if (links) {
    mkdirSync(join(resources, "herdr"), { recursive: true });
    symlinkSync("../bin/handler", join(resources, "herdr", "herdr"));
  }
  for (const name of readdirSync(join(shellSource, "bin"))) {
    if (/^handler(\.|$)/.test(name)) continue;
    cpSync(join(shellSource, "bin", name), join(bin, name), { dereference: true });
    chmodSync(join(bin, name), 0o755);
  }
}

export function addLicenses(resources) {
  for (const name of ["LICENSE", "NOTICE"]) cpSync(join(root, name), join(resources, name));
  const collect = join(root, "scripts", "licenses.mjs");
  if (existsSync(collect)) execFileSync(process.execPath, [collect, join(resources, "THIRD-PARTY-LICENSES.txt")], { cwd: root, stdio: "inherit" });
}

export function addExtraPlugins(resources) {
  const extra = process.env.HANDLER_EXTRA_PLUGINS;
  if (!extra) return;
  execFileSync(process.execPath, [resolve(root, extra, "build.mjs"), join(resources, "plugins")], { cwd: root, stdio: "inherit" });
  const commands = resolve(root, extra, "bin");
  if (existsSync(commands)) cpSync(commands, join(resources, "bin"), { recursive: true });
}

export function packagerOptions(stage, out, platform, arch) {
  return {
    dir: stage,
    out,
    name: APP_NAME,
    platform,
    arch,
    electronVersion,
    appVersion: version,
    asar: false,
    prune: false,
    overwrite: true,
    derefSymlinks: true,
    ...(process.env.ELECTRON_CACHE ? { download: { cacheRoot: resolve(process.env.ELECTRON_CACHE) } } : {}),
  };
}

export async function fetchChecked(url, sha256) {
  for (let tries = 1; ; tries += 1) {
    try {
      const answer = await fetch(url, { headers: { connection: "close" } });
      if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
      const bytes = Buffer.from(await answer.arrayBuffer());
      if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error(`${url} does not match its checksum`);
      return bytes;
    } catch (error) {
      if (tries === DOWNLOAD_TRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, tries * 2000));
    }
  }
}

export function emptyFolder(path) {
  rmSync(path, { recursive: true, force: true });
  mkdirSync(path, { recursive: true });
  return path;
}
