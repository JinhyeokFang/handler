import childProcess, { ChildProcess, type SpawnOptions } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

type StartsChild = { spawn(options: SpawnOptions): unknown };
type Sync = (...given: unknown[]) => unknown;

let outlives = false;
let shows = false;

export function outliving<T>(start: () => T, { shown = false } = {}): T {
  outlives = true;
  shows = shown;
  try {
    return start();
  } finally {
    outlives = false;
    shows = false;
  }
}

function hideSync(name: "spawnSync" | "execFileSync" | "execSync"): void {
  const run = childProcess[name] as Sync;
  (childProcess as unknown as Record<string, Sync>)[name] = (...given) => {
    const last = given.at(-1);
    if (typeof last === "object" && last !== null && !Array.isArray(last)) return run(...given.slice(0, -1), { windowsHide: true, ...last });
    return run(...given, { windowsHide: true });
  };
}

function hideConsoles(): void {
  const starts = ChildProcess.prototype as unknown as StartsChild;
  const { spawn } = starts;
  starts.spawn = function (this: ChildProcess, options) {
    return spawn.call(this, { ...options, windowsHide: !shows, detached: outlives && options.detached });
  };
  for (const name of ["spawnSync", "execFileSync", "execSync"] as const) hideSync(name);
  syncBuiltinESMExports();
}

if (process.platform === "win32") hideConsoles();
