import { ArgCursor, unknownOption } from "./args.js";
import { err, parseEnvAssignment, parseTokenAssignment, parseU64Flag, printMethodResponse, sendOkRequest, UsageMessage } from "./common.js";

const REPORT_USAGE = "usage: handler workspace report-metadata <workspace_id> --source ID [--token NAME=VALUE] [--clear-token NAME] [--seq N] [--ttl-ms N]";

export async function runWorkspaceCommand(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  switch (sub) {
    case undefined:
      printWorkspaceHelp();
      return 2;
    case "list":
      if (rest.length > 0) {
        err("usage: handler workspace list");
        return 2;
      }
      return printMethodResponse("cli:workspace:list", "workspace.list");
    case "create":
      return workspaceCreate(rest);
    case "get":
    case "focus":
      if (rest.length !== 1) {
        err(`usage: handler workspace ${sub} <workspace_id>`);
        return 2;
      }
      return printMethodResponse(`cli:workspace:${sub}`, `workspace.${sub}`, { workspace_id: rest[0] });
    case "rename":
      if (rest.length < 2) {
        err("usage: handler workspace rename <workspace_id> <label>");
        return 2;
      }
      return printMethodResponse("cli:workspace:rename", "workspace.rename", { workspace_id: rest[0], label: rest.slice(1).join(" ") });
    case "settings":
      return workspaceSettings(rest);
    case "report-metadata":
      return workspaceReportMetadata(rest);
    case "close": {
      const ids = rest.filter((arg) => arg !== "--group");
      if (ids.length === 1 && !ids[0]!.startsWith("-") && rest.length - ids.length <= 1) {
        return printMethodResponse("cli:workspace:close", "workspace.close", { workspace_id: ids[0], close_group: rest.length === 2 });
      }
      err("usage: handler workspace close <workspace_id> [--group]");
      return 2;
    }
    case "help":
    case "--help":
    case "-h":
      printWorkspaceHelp();
      return 0;
    default:
      printWorkspaceHelp();
      return 2;
  }
}

async function workspaceCreate(args: string[]): Promise<number> {
  const params: Record<string, unknown> = { focus: false, env: {} };
  const env: Record<string, string> = {};
  const cursor = new ArgCursor(args);
  while (!cursor.done) {
    const arg = cursor.peek();
    if (arg === "--cwd" || arg === "--label") {
      const value = cursor.value(arg);
      if (value === null) return 2;
      params[arg.slice(2)] = value;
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
  return printMethodResponse("cli:workspace:create", "workspace.create", params);
}

const SETTINGS_USAGE = "usage: handler workspace settings <workspace_id> [KEY=VALUE ...]  (keys: color, icon, cwd, model, effort, permission_mode, instructions, muted, and keys added by plugins; an empty value clears the key)";

async function workspaceSettings(args: string[]): Promise<number> {
  const [workspaceId, ...pairs] = args;
  if (!workspaceId || pairs.some((pair) => !/^[a-z_]+=/.test(pair))) {
    err(SETTINGS_USAGE);
    return 2;
  }
  if (pairs.length === 0) return printMethodResponse("cli:workspace:settings", "workspace.get", { workspace_id: workspaceId });
  const settings = Object.fromEntries(
    pairs.map((pair) => {
      const at = pair.indexOf("=");
      const [key, value] = [pair.slice(0, at), pair.slice(at + 1)];
      return [key, value === "" ? null : key === "muted" ? value === "true" : value];
    }),
  );
  return printMethodResponse("cli:workspace:settings", "workspace.update_settings", { workspace_id: workspaceId, settings });
}

async function workspaceReportMetadata(args: string[]): Promise<number> {
  const workspaceId = args[0];
  if (workspaceId === undefined) {
    err(REPORT_USAGE);
    return 2;
  }
  let source: string | null = null;
  const tokens: Record<string, string | null> = {};
  let seq: number | null = null;
  let ttl: number | null = null;
  const cursor = new ArgCursor(args);
  cursor.skip();
  while (!cursor.done) {
    const arg = cursor.peek();
    if (arg === "--source") {
      source = cursor.value(arg);
      if (source === null) return 2;
    } else if (arg === "--token") {
      const value = cursor.value(arg);
      if (value === null) return 2;
      try {
        const [key, val] = parseTokenAssignment(value);
        tokens[key] = val;
      } catch (e) {
        if (e instanceof UsageMessage) {
          err(e.message);
          return 2;
        }
        throw e;
      }
    } else if (arg === "--clear-token") {
      const value = cursor.value(arg);
      if (value === null) return 2;
      tokens[value] = null;
    } else if (arg === "--seq" || arg === "--ttl-ms") {
      const value = cursor.value(arg);
      if (value === null) return 2;
      const parsed = parseU64Flag(arg, value);
      if (arg === "--seq") seq = parsed;
      else ttl = parsed;
    } else return unknownOption(arg);
  }
  if (source === null || source.trim().length === 0) {
    err("missing required --source");
    return 2;
  }
  if (Object.keys(tokens).length === 0) {
    err("missing token to set or clear");
    return 2;
  }
  return sendOkRequest("workspace.report_metadata", { workspace_id: workspaceId, source, tokens, seq, ttl_ms: ttl });
}

function printWorkspaceHelp(): void {
  err("handler workspace commands:");
  err("  handler workspace list");
  err("  handler workspace create [--cwd PATH] [--label TEXT] [--env KEY=VALUE] [--focus] [--no-focus]");
  err("  handler workspace get <workspace_id>");
  err("  handler workspace focus <workspace_id>");
  err("  handler workspace rename <workspace_id> <label>");
  err(`  ${SETTINGS_USAGE.slice("usage: ".length)}`);
  err(`  ${REPORT_USAGE.slice("usage: ".length)}`);
  err("  handler workspace close <workspace_id> [--group]");
}
