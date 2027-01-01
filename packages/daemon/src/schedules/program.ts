import { os } from "@handler/shared";
import { shellLine } from "../terminal-config.js";

const KEEPS_EXIT_CODE = '"$1" -lc "$2"; code=$?; printf %s "$code" > "$3"; exit "$code"';
const KEEPS_EXIT_CODE_IN_NODE = `
const [file, args, verbatim, exitPath] = process.argv.slice(1);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const { status, error } = require("node:child_process").spawnSync(file, JSON.parse(args), { stdio: "inherit", windowsHide: true, windowsVerbatimArguments: verbatim === "1", env });
if (error) console.error(error.message);
require("node:fs").writeFileSync(exitPath, String(status ?? 1));
process.exit(status ?? 1);
`;

export interface ScheduledProgram {
  file: string;
  args: string[];
  env?: Record<string, string>;
}

export function scheduledProgram(shell: string, command: string, exitPath: string): ScheduledProgram {
  if (os.name !== "windows") return { file: "/bin/sh", args: ["-c", KEEPS_EXIT_CODE, "handler-schedule", shell, command, exitPath] };
  const line = shellLine(command);
  return {
    file: process.execPath,
    args: ["-e", KEEPS_EXIT_CODE_IN_NODE, line.file, JSON.stringify(line.args), line.options.windowsVerbatimArguments ? "1" : "0", exitPath],
    ...(process.versions.electron ? { env: { ELECTRON_RUN_AS_NODE: "1" } } : {}),
  };
}
