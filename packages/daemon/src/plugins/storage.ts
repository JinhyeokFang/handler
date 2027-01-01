import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DaemonStorage } from "@handler/shared/plugin-daemon";

export function storageIn(folder: string): DaemonStorage {
  const path = join(folder, "storage.json");
  let values: Map<string, unknown> | null = null;
  const read = (): Map<string, unknown> => {
    values ??= new Map(existsSync(path) ? Object.entries(JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : []);
    return values;
  };
  const write = () => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(`${path}.tmp`, `${JSON.stringify(Object.fromEntries(read()), null, 2)}\n`, { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  };
  return {
    get: <T>(key: string) => (read().get(key) ?? null) as T | null,
    set(key, value) {
      if (value === undefined || JSON.stringify(value) === undefined) throw new Error(`${key}: only JSON values can be stored`);
      read().set(key, structuredClone(value));
      write();
    },
    delete(key) {
      if (read().delete(key)) write();
    },
    keys: () => [...read().keys()],
  };
}
