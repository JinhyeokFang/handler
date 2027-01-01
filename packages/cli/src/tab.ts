import { ArgCursor, unknownOption } from "./args.js";
import { err, parseEnvAssignment, printMethodResponse, UsageMessage } from "./common.js";

export async function runTabCommand(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  switch (sub) {
    case undefined:
      printTabHelp();
      return 2;
    case "list": {
      let workspaceId: string | null = null;
      const cursor = new ArgCursor(rest);
      while (!cursor.done) {
        const arg = cursor.peek();
        if (arg !== "--workspace") return unknownOption(arg);
        workspaceId = cursor.value(arg);
        if (workspaceId === null) return 2;
      }
      return printMethodResponse("cli:tab:list", "tab.list", { workspace_id: workspaceId });
    }
    case "create":
      return tabCreate(rest);
    case "get":
    case "focus":
    case "close":
      if (rest.length !== 1) {
        err(`usage: handler tab ${sub} <tab_id>`);
        return 2;
      }
      return printMethodResponse(`cli:tab:${sub}`, `tab.${sub}`, { tab_id: rest[0] });
    case "closed":
      return printMethodResponse("cli:tab:closed", "tab.closed", {});
    case "reopen":
      if (rest.length > 1) {
        err("usage: handler tab reopen [<closed_id>]");
        return 2;
      }
      return printMethodResponse("cli:tab:reopen", "tab.reopen", { closed_id: rest[0] ?? null });
    case "rename":
      if (rest.length < 2) {
        err("usage: handler tab rename <tab_id> <label>");
        return 2;
      }
      return printMethodResponse("cli:tab:rename", "tab.rename", { tab_id: rest[0], label: rest.slice(1).join(" ") });
    case "help":
    case "--help":
    case "-h":
      printTabHelp();
      return 0;
    default:
      printTabHelp();
      return 2;
  }
}

async function tabCreate(args: string[]): Promise<number> {
  const params: Record<string, unknown> = { workspace_id: null, cwd: null, focus: false, label: null };
  const env: Record<string, string> = {};
  const cursor = new ArgCursor(args);
  while (!cursor.done) {
    const arg = cursor.peek();
    if (arg === "--workspace" || arg === "--cwd" || arg === "--label") {
      const value = cursor.value(arg);
      if (value === null) return 2;
      params[arg === "--workspace" ? "workspace_id" : arg.slice(2)] = value;
    } else if (arg === "--focus" || arg === "--no-focus") {
      params.focus = arg === "--focus";
      cursor.skip();
    } else if (arg === "--env") {
      const value = cursor.value(arg);
      if (value === null) return 2;
      try {
        const [key, val] = parseEnvAssignment(value);
        env[key] = val;
      } catch (e) {
        if (e instanceof UsageMessage) {
          err(e.message);
          return 2;
        }
        throw e;
      }
    } else return unknownOption(arg);
  }
  params.env = env;
  return printMethodResponse("cli:tab:create", "tab.create", params);
}

function printTabHelp(): void {
  err("handler tab commands:");
  err("  handler tab list [--workspace <workspace_id>]");
  err("  handler tab create [--workspace <workspace_id>] [--cwd PATH] [--label TEXT] [--env KEY=VALUE] [--focus] [--no-focus]");
  err("  handler tab get <tab_id>");
  err("  handler tab focus <tab_id>");
  err("  handler tab rename <tab_id> <label>");
  err("  handler tab close <tab_id>");
  err("  handler tab closed");
  err("  handler tab reopen [<closed_id>]");
}
