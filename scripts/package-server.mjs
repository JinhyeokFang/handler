import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { bundleNode, copyExternals, DAEMON_ENTRIES, root } from "./node-bundle.mjs";

const NODE_VERSION = "v24.22.2";
const { values: given } = parseArgs({
  options: {
    target: { type: "string", default: `${process.platform}-${process.arch}` },
    node: { type: "string" },
    out: { type: "string", default: join(root, "dist-server") },
  },
});
const [platform, arch] = given.target.split("-");
if (!["linux", "darwin"].includes(platform) || !["x64", "arm64"].includes(arch)) throw new Error(`--target ${given.target}: use linux-x64, linux-arm64, darwin-x64 or darwin-arm64`);

const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const name = `handler-server-${version}-${platform === "darwin" ? "mac" : platform}-${arch}`;
const work = join(resolve(given.out), name);
const bundle = join(work, "handler-server");

async function fetched(url) {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
  return Buffer.from(await answer.arrayBuffer());
}

async function nodeArchive() {
  const file = `node-${NODE_VERSION}-${platform}-${arch}.tar.gz`;
  const kept = join(resolve(given.out), "node", file);
  const base = `https://nodejs.org/dist/${NODE_VERSION}`;
  if (!existsSync(kept)) {
    const [archive, sums] = await Promise.all([fetched(`${base}/${file}`), fetched(`${base}/SHASUMS256.txt`)]);
    const expected = sums.toString().split("\n").find((line) => line.endsWith(`  ${file}`))?.split(" ")[0];
    if (createHash("sha256").update(archive).digest("hex") !== expected) throw new Error(`${file} does not match SHASUMS256.txt`);
    mkdirSync(join(resolve(given.out), "node"), { recursive: true });
    writeFileSync(kept, archive);
  }
  return kept;
}

async function addNode() {
  const bin = join(bundle, "node", "bin");
  mkdirSync(bin, { recursive: true });
  if (given.node) {
    cpSync(resolve(given.node), join(bin, "node"), { dereference: true });
  } else {
    const archive = await nodeArchive();
    const inside = basename(archive, ".tar.gz");
    execFileSync("tar", ["-xzf", archive, "-C", join(bundle, "node"), "--strip-components", "1", `${inside}/bin/node`, `${inside}/LICENSE`]);
  }
  chmodSync(join(bin, "node"), 0o755);
}

function contentHash(folder) {
  const hash = createHash("sha256");
  const files = readdirSync(folder, { recursive: true }).map(String).sort();
  for (const file of files) if (statSync(join(folder, file)).isFile()) hash.update(`${file}\0`).update(readFileSync(join(folder, file)));
  return hash.digest("hex").slice(0, 12);
}

execFileSync("npx", ["tsc", "-b", "packages/shared", "packages/daemon", "packages/tui", "packages/cli"], { cwd: root, stdio: "inherit" });
rmSync(work, { recursive: true, force: true });
const app = join(bundle, "app");
await bundleNode(join(app, "dist"), DAEMON_ENTRIES);
cpSync(join(root, "packages", "shared", "src", "locales"), join(app, "dist", "locales"), { recursive: true });
cpSync(join(root, "packages", "cli", "assets"), join(app, "assets"), { recursive: true });
const shell = join(root, "packages", "daemon", "shell");
cpSync(shell, join(app, "shell"), { recursive: true, filter: (path) => !["bin", "herdr"].some((each) => path === join(shell, each)) && basename(path) !== ".zsh_history" });
writeFileSync(join(app, "package.json"), `${JSON.stringify({ name: "handler-server", version, type: "module", private: true }, null, 2)}\n`);
copyExternals(app, platform, arch);

const bin = join(bundle, "bin");
mkdirSync(bin);
for (const each of readdirSync(join(shell, "bin"))) {
  if (each === "handler") continue;
  cpSync(join(shell, "bin", each), join(bin, each), { dereference: true });
  chmodSync(join(bin, each), 0o755);
}
for (const [file, into] of [["handler", bin], ["install.sh", bundle]]) {
  cpSync(join(root, "scripts", "server", file), join(into, file));
  chmodSync(join(into, file), 0o755);
}
mkdirSync(join(app, "shell", "herdr"), { recursive: true });
symlinkSync("../../../bin/handler", join(app, "shell", "herdr", "herdr"));
for (const file of ["LICENSE", "NOTICE"]) cpSync(join(root, file), join(bundle, file));
execFileSync(process.execPath, [join(root, "scripts", "licenses.mjs"), join(bundle, "THIRD-PARTY-LICENSES.txt")], { stdio: "inherit" });
await addNode();
writeFileSync(join(bundle, "release.json"), `${JSON.stringify({ version, build: contentHash(app), platform, arch }, null, 2)}\n`);

const archive = join(resolve(given.out), `${name}.tar.gz`);
execFileSync("tar", ["--no-xattrs", "-czf", archive, "-C", work, "handler-server"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
rmSync(work, { recursive: true, force: true });
console.log(`${archive} (${Math.round(statSync(archive).size / 1024 / 1024)} MB)`);
