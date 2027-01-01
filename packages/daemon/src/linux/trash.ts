import { cp, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const two = (value: number): string => String(value).padStart(2, "0");

function localTime(at: Date): string {
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;
}

export async function moveToTrash(path: string, root = join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "Trash")): Promise<void> {
  const [files, info] = [join(root, "files"), join(root, "info")];
  for (const folder of [files, info]) await mkdir(folder, { recursive: true, mode: 0o700 });
  const record = `[Trash Info]\nPath=${path.split("/").map(encodeURIComponent).join("/")}\nDeletionDate=${localTime(new Date())}\n`;
  for (let copy = 1; ; copy += 1) {
    const name = copy === 1 ? basename(path) : `${basename(path)}.${copy}`;
    const note = join(info, `${name}.trashinfo`);
    try {
      await writeFile(note, record, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    try {
      await rename(path, join(files, name)).catch(async (error: NodeJS.ErrnoException) => {
        if (error.code !== "EXDEV") throw error;
        await cp(path, join(files, name), { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
        await rm(path, { recursive: true });
      });
      return;
    } catch (error) {
      await rm(note, { force: true });
      throw error;
    }
  }
}
