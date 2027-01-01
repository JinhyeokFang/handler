import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Os } from "./types.js";

export function isProgram(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const SSH_NEEDS = new Set(["HOME", "USER", "LOGNAME", "PATH", "SHELL", "TMPDIR", "LANG", "SSH_AUTH_SOCK", "KRB5CCNAME"]);

const unix: Omit<Os, "name" | "opener"> = {
  commandFile: "handler",
  program: (file, args = []) => ({ file, args, options: {} }),
  commandLine: (text, options) => ({ file: "/bin/sh", args: [options?.login ? "-lc" : "-c", text], options: {} }),
  claudeCommand: (text) => ({ file: "/bin/sh", args: ["-lc", text], options: {} }),
  commandArgv: (text, options) => ["/bin/sh", options?.login ? "-lc" : "-c", text],
  findProgram(name, env = process.env) {
    if (name.includes("/")) return isProgram(name) ? name : null;
    return (env.PATH ?? "").split(":").filter((dir) => dir !== "").map((dir) => join(dir, name)).find(isProgram) ?? null;
  },
  socketAddress: (path) => path,
  socketInUse: (path) => path,
  ssh: {
    sharesOneConnection: true,
    settings: () => [join(homedir(), ".ssh", "config"), "/etc/ssh/ssh_config"],
    needs: (name) => SSH_NEEDS.has(name) || name.startsWith("LC_"),
  },
  treeAlive(pid) {
    try {
      process.kill(-pid, 0);
      return true;
    } catch {
      return false;
    }
  },
  stopTree(pid, signal = "SIGTERM") {
    try {
      process.kill(-pid, signal);
      return true;
    } catch {
      return false;
    }
  },
};

export const macos: Os = {
  ...unix,
  name: "macos",
  opener: (url) => ({ file: "open", args: [url], options: {} }),
};

export const linux: Os = {
  ...unix,
  name: "linux",
  opener: (url, env = process.env) => (env.DISPLAY || env.WAYLAND_DISPLAY ? { file: "xdg-open", args: [url], options: {} } : null),
};
