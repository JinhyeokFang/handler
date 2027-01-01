import { spawnSync } from "node:child_process";

const [program, ...args] = process.platform === "win32" ? ["pwsh", "-NoProfile", "-File", ".github/checks/check-windows.ps1"] : ["bash", ".github/checks/check-linux.sh"];
process.exit(spawnSync(program, args, { stdio: "inherit" }).status ?? 1);
