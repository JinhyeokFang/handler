import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readlink, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { os } from "@handler/shared";
import { download, fileFor, type Release } from "@handler/shared/release";
import { NotTrusted } from "./new-version.js";
import { appFile, buildName, currentOf, pointTo, versionsOf } from "./place.js";

const run = promisify(execFile);
const UNPACK_MS = 10 * 60_000;

export async function fetchFolder(release: Release, running: string, told: (share: number) => void): Promise<string | null> {
  const file = fileFor(release, "app");
  const current = currentOf(running);
  if (!file || !current) return null;
  const folder = await mkdtemp(join(versionsOf(current), ".new-"));
  try {
    const packed = join(folder, file.name);
    await download(file, packed, told);
    const unpacked = join(folder, "unpacked");
    await mkdir(unpacked);
    if (os.name === "windows") await run(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", packed, "-C", unpacked], { timeout: UNPACK_MS, windowsHide: true });
    else {
      await chmod(packed, 0o700);
      await run(packed, ["--appimage-extract"], { cwd: unpacked, timeout: UNPACK_MS, maxBuffer: 64 * 1024 * 1024 });
    }
    await rm(packed);
    const app = os.name === "windows" ? unpacked : join(unpacked, "squashfs-root", "app");
    if (!buildName(app).startsWith(`${release.version}-`)) throw new NotTrusted(buildName(app));
    return app;
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
}

export async function putFolderInPlace(app: string, running: string): Promise<{ undo: () => Promise<void> }> {
  const current = currentOf(running)!;
  const before = resolve(dirname(current), await readlink(current));
  const folder = join(versionsOf(current), buildName(app));
  await rm(folder, { recursive: true, force: true });
  await rename(app, folder);
  const made = app.slice(versionsOf(current).length + 1).split(/[\\/]/)[0]!;
  await rm(join(versionsOf(current), made), { recursive: true, force: true });
  const undo = async () => pointTo(current, before);
  try {
    await run(join(folder, appFile), [join(folder, "resources", "app", "dist", "setup.js"), "install", "--from", folder], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true });
  } catch (error) {
    await undo();
    throw error;
  }
  return { undo };
}
