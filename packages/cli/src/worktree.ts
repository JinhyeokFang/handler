import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { ArgCursor, unknownOption } from "./args.js";
import { err, printMethodResponse } from "./common.js";

const LIST_USAGE = "usage: handler worktree list [--workspace ID | --cwd PATH] [--trust-repository]";
const CREATE_USAGE =
  "usage: handler worktree create [--workspace ID | --cwd PATH] [--branch NAME] [--base REF] [--path PATH] [--label TEXT] [--focus] [--no-focus] [--trust-repository]";
const OPEN_USAGE =
  "usage: handler worktree open [--workspace ID | --cwd PATH] (--path PATH | --branch NAME) [--label TEXT] [--focus] [--no-focus] [--trust-repository]";
const REMOVE_USAGE = "usage: handler worktree remove --workspace ID [--force] [--trust-repository]";

function normalizePathArg(value: string): string {
  const expanded = value === "~" ? homedir() : value.startsWith("~/") ? join(homedir(), value.slice(2)) : value;
  return isAbsolute(expanded) ? expanded : resolve(process.cwd(), expanded);
}

type Spec = { values: Record<string, string>; paths: string[]; flags: Record<string, [string, boolean]> };

function parse(args: string[], spec: Spec): Record<string, unknown> | number {
  const params: Record<string, unknown> = {};
  const cursor = new ArgCursor(args);
  while (!cursor.done) {
    const arg = cursor.peek();
    if (arg in spec.values) {
      const value = cursor.value(arg);
      if (value === null) return 2;
      params[spec.values[arg]!] = spec.paths.includes(arg) ? normalizePathArg(value) : value;
    } else if (arg in spec.flags) {
      const [key, value] = spec.flags[arg]!;
      params[key] = value;
      cursor.skip();
    } else if (arg === "--json") cursor.skip();
    else return unknownOption(arg);
  }
  return params;
}

export async function runWorktreeCommand(args: string[]): Promise<number> {
  const rest = args.slice(1);
  const common = { "--workspace": "workspace_id", "--cwd": "cwd" };
  const trust: Record<string, [string, boolean]> = { "--trust-repository": ["trust_repository", true] };
  const focus: Record<string, [string, boolean]> = { "--focus": ["focus", true], "--no-focus": ["focus", false] };
  switch (args[0]) {
    case undefined:
      printWorktreeHelp();
      return 2;
    case "list": {
      const params = parse(rest, { values: common, paths: ["--cwd"], flags: trust });
      if (typeof params === "number") return params;
      if (params.workspace_id !== undefined && params.cwd !== undefined) {
        err(LIST_USAGE);
        return 2;
      }
      return printMethodResponse("cli:worktree:list", "worktree.list", { trust_repository: false, ...params });
    }
    case "create": {
      const params = parse(rest, {
        values: { ...common, "--branch": "branch", "--base": "base", "--path": "path", "--label": "label" },
        paths: ["--cwd", "--path"],
        flags: { ...focus, ...trust },
      });
      if (typeof params === "number") return params;
      if (params.workspace_id !== undefined && params.cwd !== undefined) {
        err(CREATE_USAGE);
        return 2;
      }
      return printMethodResponse("cli:worktree:create", "worktree.create", { focus: false, trust_repository: false, ...params });
    }
    case "open": {
      const params = parse(rest, {
        values: { ...common, "--path": "path", "--branch": "branch", "--label": "label" },
        paths: ["--cwd", "--path"],
        flags: { ...focus, ...trust },
      });
      if (typeof params === "number") return params;
      if ((params.workspace_id !== undefined && params.cwd !== undefined) || (params.path !== undefined) === (params.branch !== undefined)) {
        err(OPEN_USAGE);
        return 2;
      }
      return printMethodResponse("cli:worktree:open", "worktree.open", { focus: false, trust_repository: false, ...params });
    }
    case "remove": {
      const params = parse(rest, { values: { "--workspace": "workspace_id" }, paths: [], flags: { "--force": ["force", true], ...trust } });
      if (typeof params === "number") return params;
      if (params.workspace_id === undefined) {
        err(REMOVE_USAGE);
        return 2;
      }
      return printMethodResponse("cli:worktree:remove", "worktree.remove", { force: false, trust_repository: false, ...params });
    }
    case "help":
    case "--help":
    case "-h":
      printWorktreeHelp();
      return 0;
    default:
      printWorktreeHelp();
      return 2;
  }
}

function printWorktreeHelp(): void {
  err("handler worktree commands:");
  for (const usage of [LIST_USAGE, CREATE_USAGE, OPEN_USAGE, REMOVE_USAGE]) err(`  ${usage.slice("usage: ".length)}`);
}
