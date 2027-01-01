import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { download, fileFor, type Release } from "@handler/shared/release";

const run = promisify(execFile);
const LOOK = { maxBuffer: 64 * 1024 * 1024 };
const KEPT = 3;
const APP = "Handler.app";

export class NotTrusted extends Error {}

export function pinnedRequirement(said: string): string | null {
  const requirement = /^(?:# )?designated => (.*)$/m.exec(said)?.[1] ?? null;
  return requirement && !/^cdhash /.test(requirement) ? requirement : null;
}

async function infoOf(bundle: string, key: string): Promise<string> {
  return (await run("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", join(bundle, "Contents", "Info.plist")])).stdout.trim();
}

export async function checkBundle(bundle: string, running: string, version: string): Promise<void> {
  const [id, own, found] = await Promise.all([infoOf(bundle, "CFBundleIdentifier"), infoOf(running, "CFBundleIdentifier"), infoOf(bundle, "CFBundleShortVersionString")]);
  if (id !== own || found !== version) throw new NotTrusted(`${id} ${found}`);
  const said = await run("/usr/bin/codesign", ["-d", "-r-", running]).then(({ stdout, stderr }) => `${stdout}\n${stderr}`);
  const requirement = pinnedRequirement(said);
  await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", ...(requirement ? [`-R=${requirement}`] : []), bundle]).catch((error: Error) => {
    throw new NotTrusted(error.message);
  });
}

export async function fetchBundle(release: Release, running: string, told: (share: number) => void): Promise<string | null> {
  const file = fileFor(release, "app");
  if (!file) return null;
  const parent = dirname(running);
  await access(parent, constants.W_OK);
  const folder = await mkdtemp(join(parent, ".handler-new-"));
  try {
    const zip = join(folder, "app.zip");
    await download(file, zip, told);
    const unpacked = join(folder, "unpacked");
    await run("/usr/bin/ditto", ["-x", "-k", zip, unpacked]);
    await rm(zip);
    const bundle = join(unpacked, APP);
    await checkBundle(bundle, running, release.version);
    return bundle;
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
}

export async function putInPlace(bundle: string, running: string, stamp: string): Promise<{ undo: () => Promise<void> }> {
  const old = `${running}.prev-${stamp}`;
  await rename(running, old);
  try {
    await rename(bundle, running);
  } catch (error) {
    await rename(old, running);
    throw error;
  }
  await rm(dirname(dirname(bundle)), { recursive: true, force: true });
  return {
    undo: async () => {
      await rename(running, `${running}.failed-${stamp}`);
      await rename(old, running);
      await rm(`${running}.failed-${stamp}`, { recursive: true, force: true });
    },
  };
}

export async function dropOldBundles(running: string): Promise<void> {
  const mark = `${basename(running)}.prev-`;
  const old = (await readdir(dirname(running))).filter((name) => name.startsWith(mark) && /^\d{8}-\d{6}$/.test(name.slice(mark.length))).sort();
  if (old.length <= KEPT) return;
  const { stdout: used } = await run("/usr/sbin/lsof", ["-n", "-P", "-w", "-d", "txt", "-Fn"], LOOK).catch((error: Error & { stdout?: string }) => ({ stdout: error.stdout ?? "" }));
  if (!used) return;
  for (const name of old.slice(0, -KEPT)) {
    const path = join(dirname(running), name);
    if (!used.includes(`${path}/`)) await rm(path, { recursive: true, force: true });
  }
}

export function stampOf(now: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
}
