import type { Os } from "./types.js";
import { linux, macos } from "./unix.js";
import { NOT_FROM_WORKING_FOLDER, onePath, windows } from "./windows.js";

export { NOT_FROM_WORKING_FOLDER } from "./windows.js";
export { shimTarget, systemProgram } from "./windows-program.js";
export { gitBash, powerShell, type ShellLookup } from "./windows-shell.js";
export type { Os, Program } from "./types.js";

export function osFor(platform: NodeJS.Platform): Os {
  if (platform === "win32") return windows;
  return platform === "darwin" ? macos : linux;
}

export const os: Os = osFor(process.platform);

if (os.name === "windows") {
  onePath(process.env);
  process.env[NOT_FROM_WORKING_FOLDER] ??= "1";
}
