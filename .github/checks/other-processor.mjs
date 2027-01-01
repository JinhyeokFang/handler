import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const run = (...args) => execFileSync(process.execPath, args, { stdio: "inherit" });
const keep = (folder) => {
  mkdirSync("dist-release", { recursive: true });
  for (const name of readdirSync(folder)) if (/\.(AppImage|deb|exe|zip|tar\.gz)$/.test(name)) renameSync(join(folder, name), join("dist-release", name));
};

async function addNative(arch) {
  const { packages } = JSON.parse(readFileSync("package-lock.json", "utf8"));
  const wanted = Object.entries(packages).filter(([path, { optional, os, cpu }]) => path.startsWith("node_modules/@koromix/") && optional && os?.includes(process.platform) && cpu?.includes(arch));
  for (const [path, { resolved, integrity }] of wanted) {
    const answer = await fetch(resolved);
    if (!answer.ok) throw new Error(`${resolved}: ${answer.status}`);
    const bytes = Buffer.from(await answer.arrayBuffer());
    if (`sha512-${createHash("sha512").update(bytes).digest("base64")}` !== integrity) throw new Error(`${resolved} does not match package-lock.json`);
    rmSync(path, { recursive: true, force: true });
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "package.tgz"), bytes);
    execFileSync("tar", ["-xzf", "package.tgz", "--strip-components", "1"], { cwd: path, stdio: "inherit" });
    rmSync(join(path, "package.tgz"));
  }
}

keep("dist");
if (process.platform === "win32") await addNative("arm64");
run("scripts/package-desktop.mjs", "--arch", "arm64");
keep("dist");
if (process.platform === "linux") {
  for (const arch of ["x64", "arm64"]) run("scripts/package-server.mjs", "--target", `linux-${arch}`);
  keep("dist-server");
}
