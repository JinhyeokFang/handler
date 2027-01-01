import { HERDR_RIGHT_CLICK } from "@handler/shared";
import {
  CliIoError,
  currentPaneId,
  err,
  expandEqualsArgs,
  parseEnvAssignment,
  parsePaneAgentState,
  parseReadFormat,
  parseReadSource,
  parseSplitDirection,
  parseTokenAssignment,
  parseU32Flag,
  parseFormatFlag,
  parseU64Flag,
  printMethodResponse,
  printResponse,
  renderTable,
  shortenHome,
  out,
  printReadResponse,
  sendOkRequest,
  sendRequest,
  UsageMessage,
} from "./common.js";

type Params = Record<string, unknown>;

class ParseFailure extends Error {}

function fail(message: string): never {
  throw new ParseFailure(message);
}

function soft<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof CliIoError || e instanceof UsageMessage) fail(e.message);
    throw e;
  }
}

function valueAt(args: string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (value === undefined) fail(`missing value for ${flag}`);
  return value;
}

function parsePaneDirection(value: string): string {
  if (["left", "right", "up", "down"].includes(value)) return value;
  fail(`invalid pane direction: ${value} (expected left, right, up, or down)`);
}

function parseFloatArg(value: string, label: string): number {
  const trimmed = value.trim() === value ? value : "";
  const parsed = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(trimmed) ? Number(trimmed) : /^[+-]?(inf|infinity|nan)$/i.test(trimmed) ? Infinity : NaN;
  if (Number.isNaN(parsed) || !Number.isFinite(parsed)) fail(`invalid ${label}: ${value}`);
  return parsed;
}

function parseOptionalCurrentPane(args: string[]): string | null {
  let paneId: string | null = null;
  for (let i = 0; i < args.length; ) {
    const arg = args[i]!;
    if (arg === "--pane") {
      paneId = valueAt(args, i, arg);
      i += 2;
    } else if (arg === "--current") {
      paneId = currentPaneId();
      i += 1;
    } else fail(`unknown option: ${arg}`);
  }
  return paneId;
}

function parseNeighbor(args: string[], usage: string): Params {
  let paneId: string | null = null;
  let direction: string | null = null;
  for (let i = 0; i < args.length; ) {
    const arg = args[i]!;
    if (arg === "--pane") {
      paneId = valueAt(args, i, arg);
      i += 2;
    } else if (arg === "--current") {
      paneId = null;
      i += 1;
    } else if (arg === "--direction") {
      direction = parsePaneDirection(valueAt(args, i, arg));
      i += 2;
    } else fail(`unknown option: ${arg}`);
  }
  if (direction === null) fail(usage);
  return { pane_id: paneId, direction };
}

const NEIGHBOR_USAGE = "usage: handler pane neighbor --direction left|right|up|down [--pane ID|--current]";
const FOCUS_USAGE = "usage: handler pane focus --direction left|right|up|down [--pane ID|--current]";
const RESIZE_USAGE = "usage: handler pane resize --direction left|right|up|down [--amount FLOAT] [--pane ID|--current]";
const READ_USAGE = "usage: handler pane read <pane_id> [--source visible|recent|recent-unwrapped|detection] [--lines N] [--format text|ansi] [--ansi] [--raw]";
const INPUT_USAGE = "usage: handler pane input [<pane_id>|--pane ID|--current] --right-click handler|pane";
const SPLIT_USAGE =
  "usage: handler pane split [<pane_id>|--pane ID|--current] --direction right|down [--ratio FLOAT] [--cwd PATH] [--env KEY=VALUE] [--right-click handler|pane] [--focus] [--no-focus]";
const MOVE_USAGE =
  "usage: handler pane move <pane_id> --tab <tab_id> --split right|down [--target-pane ID] [--ratio FLOAT] [--focus|--no-focus]\n       handler pane move <pane_id> --new-tab [--workspace ID] [--label TEXT] [--focus|--no-focus]\n       handler pane move <pane_id> --new-workspace [--label TEXT] [--tab-label TEXT] [--focus|--no-focus]";
const SWAP_USAGE = "usage: handler pane swap --direction left|right|up|down [--pane ID|--current]\n       handler pane swap --source-pane ID --target-pane ID";
const WAIT_USAGE =
  "usage: handler pane wait-output <pane_id> (--match TEXT | --regex PATTERN) [--source visible|recent|recent-unwrapped] [--lines N] [--timeout MS] [--raw]";
const REPORT_AGENT_USAGE =
  "usage: handler pane report-agent <pane_id> --source ID --agent LABEL --state idle|working|blocked|unknown [--message TEXT] [--seq N] [--agent-session-id ID] [--agent-session-path PATH] [-- <resume-command...>]";
const REPORT_SESSION_USAGE =
  "usage: handler pane report-agent-session <pane_id> --source ID --agent LABEL [--seq N] [--agent-session-id ID] [--agent-session-path PATH] [--session-start-source SOURCE] [-- <resume-command...>]";
const RELEASE_USAGE = "usage: handler pane release-agent <pane_id> --source ID --agent LABEL [--seq N]";
const METADATA_USAGE =
  "usage: handler pane report-metadata <pane_id> --source ID [--agent LABEL] [--applies-to-source ID] [--title TEXT|--clear-title] [--display-agent TEXT|--clear-display-agent] [--state-label STATUS=TEXT] [--clear-state-labels] [--token NAME=VALUE] [--clear-token NAME] [--seq N] [--ttl-ms N]";

async function withParse(parse: () => Params, run: (params: Params) => Promise<number>): Promise<number> {
  let params: Params;
  try {
    params = parse();
  } catch (e) {
    if (e instanceof ParseFailure) {
      err(e.message);
      return 2;
    }
    throw e;
  }
  return run(params);
}

export async function runPaneCommand(args: string[]): Promise<number> {
  const rest = args.slice(1);
  switch (args[0]) {
    case undefined:
      printPaneHelp();
      return 2;
    case "list": {
      const parsed = parseFormatFlag(rest, "usage: handler pane list [--workspace ID] [--format json|table]");
      if (!parsed) return 2;
      const options = parsed.rest;
      return withParse(
        () => {
          let workspaceId: string | null = null;
          for (let i = 0; i < options.length; ) {
            if (options[i] !== "--workspace") fail(`unknown option: ${options[i]}`);
            workspaceId = valueAt(options, i, "--workspace");
            i += 2;
          }
          return { workspace_id: workspaceId };
        },
        (params) => (parsed.format === "table" ? printPaneTable(params) : printMethodResponse("cli:pane:list", "pane.list", params)),
      );
    }
    case "current":
      return withParse(
        () => {
          let caller = currentPaneId();
          for (let i = 0; i < rest.length; ) {
            const arg = rest[i]!;
            if (arg === "--pane") {
              caller = valueAt(rest, i, arg);
              i += 2;
            } else if (arg === "--current") {
              caller = currentPaneId();
              i += 1;
            } else fail(`unknown option: ${arg}`);
          }
          return { caller_pane_id: caller };
        },
        (params) => printMethodResponse("cli:pane:current", "pane.current", params),
      );
    case "get":
      if (rest.length !== 1) {
        err("usage: handler pane get <pane_id>");
        return 2;
      }
      return printMethodResponse("cli:pane:get", "pane.get", { pane_id: rest[0] });
    case "layout":
    case "edges":
      return withParse(
        () => ({ pane_id: parseOptionalCurrentPane(rest) }),
        (params) => printMethodResponse(`cli:pane:${args[0]}`, `pane.${args[0]}`, params),
      );
    case "process-info":
      return withParse(
        () => ({ pane_id: parseOptionalCurrentPane(rest) }),
        (params) => printMethodResponse("cli:pane:process_info", "pane.process_info", params),
      );
    case "neighbor":
      return withParse(
        () => parseNeighbor(rest, NEIGHBOR_USAGE),
        (params) => printMethodResponse("cli:pane:neighbor", "pane.neighbor", params),
      );
    case "focus":
      return withParse(
        () => {
          try {
            return parseNeighbor(rest, FOCUS_USAGE);
          } catch (e) {
            if (e instanceof ParseFailure) fail(FOCUS_USAGE);
            throw e;
          }
        },
        (params) => printMethodResponse("cli:pane:focus", "pane.focus_direction", params),
      );
    case "resize":
      return withParse(() => parseResize(rest), (params) => printMethodResponse("cli:pane:resize", "pane.resize", params));
    case "zoom":
      return withParse(() => parseZoom(rest), (params) => printMethodResponse("cli:pane:zoom", "pane.zoom", params));
    case "read":
      return withParse(
        () => parseRead(rest),
        async (params) => printReadResponse(await sendRequest("cli:pane:read", "pane.read", params)),
      );
    case "rename": {
      if (rest.length < 2) {
        err("usage: handler pane rename <pane_id> <label>|--clear");
        return 2;
      }
      const label = rest.length === 2 && rest[1] === "--clear" ? null : rest.slice(1).join(" ");
      return printMethodResponse("cli:pane:rename", "pane.rename", { pane_id: rest[0], label });
    }
    case "input":
      return withParse(() => parseInput(rest), (params) => printMethodResponse("cli:pane:input:set", "pane.input.set", params));
    case "split":
      return withParse(() => parseSplit(rest), (params) => printMethodResponse("cli:pane:split", "pane.split", params));
    case "swap":
      return withParse(() => parseSwap(rest), (params) => printMethodResponse("cli:pane:swap", "pane.swap", params));
    case "move":
      return withParse(() => parseMove(rest), (params) => printMethodResponse("cli:pane:move", "pane.move", params));
    case "close":
      if (rest.length !== 1) {
        err("usage: handler pane close <pane_id>");
        return 2;
      }
      return printMethodResponse("cli:pane:close", "pane.close", { pane_id: rest[0] });
    case "send-text":
      if (rest.length < 2) {
        err("usage: handler pane send-text <pane_id> <text>");
        return 2;
      }
      return sendOkRequest("pane.send_text", { pane_id: rest[0], text: rest.slice(1).join(" ") });
    case "send-keys":
      if (rest.length < 2) {
        err("usage: handler pane send-keys <pane_id> <key> [key ...]");
        return 2;
      }
      return sendOkRequest("pane.send_keys", { pane_id: rest[0], keys: rest.slice(1) });
    case "run":
      if (rest.length < 2) {
        err("usage: handler pane run <pane_id> <command>");
        return 2;
      }
      return sendOkRequest("pane.send_input", { pane_id: rest[0], text: rest.slice(1).join(" "), keys: ["Enter"] });
    case "wait-output":
      return withParse(() => parseWaitOutput(rest), (params) => printMethodResponse("cli:pane:wait-output", "pane.wait_for_output", params));
    case "report-agent":
      return paneReportAgent(rest);
    case "report-agent-session":
      return paneReportAgentSession(rest);
    case "release-agent":
      return paneReleaseAgent(rest);
    case "report-metadata":
      return paneReportMetadata(rest);
    case "help":
    case "--help":
    case "-h":
      printPaneHelp();
      return 0;
    default:
      printPaneHelp();
      return 2;
  }
}

function parseResize(args: string[]): Params {
  let paneId: string | null = null;
  let direction: string | null = null;
  let amount: number | null = null;
  for (let i = 0; i < args.length; ) {
    const arg = args[i]!;
    if (arg === "--pane") {
      paneId = valueAt(args, i, arg);
      i += 2;
    } else if (arg === "--current") {
      paneId = null;
      i += 1;
    } else if (arg === "--direction") {
      direction = parsePaneDirection(valueAt(args, i, arg));
      i += 2;
    } else if (arg === "--amount") {
      amount = parseFloatArg(valueAt(args, i, arg), "amount");
      i += 2;
    } else fail(`unknown option: ${arg}`);
  }
  if (direction === null) fail(RESIZE_USAGE);
  return { pane_id: paneId, direction, amount };
}

function parseZoom(args: string[]): Params {
  let paneId: string | null = null;
  let mode = "toggle";
  let modeSeen = false;
  let i = 0;
  if (args[0] !== undefined && !args[0].startsWith("--")) {
    paneId = args[0];
    i = 1;
  }
  while (i < args.length) {
    const arg = args[i]!;
    if (arg === "--pane") {
      paneId = valueAt(args, i, arg);
      i += 2;
    } else if (arg === "--current") {
      paneId = null;
      i += 1;
    } else if (arg === "--toggle" || arg === "--on" || arg === "--off") {
      if (modeSeen) fail("provide only one of --toggle, --on, or --off");
      mode = arg.slice(2);
      modeSeen = true;
      i += 1;
    } else fail(`unknown option: ${arg}`);
  }
  return { pane_id: paneId, mode };
}

function parseRead(raw: string[]): Params {
  const args = expandEqualsArgs(raw, ["--source", "--lines", "--format"]);
  let paneId: string | null = null;
  let source = "recent";
  let lines: number | null = null;
  let format = "text";
  let stripAnsi = true;
  for (let i = 0; i < args.length; ) {
    const arg = args[i]!;
    if (arg === "--source") {
      source = soft(() => parseReadSource(valueAt(args, i, arg)));
      i += 2;
    } else if (arg === "--lines") {
      lines = soft(() => parseU32Flag("--lines", valueAt(args, i, arg)));
      i += 2;
    } else if (arg === "--format") {
      format = soft(() => parseReadFormat(valueAt(args, i, arg)));
      i += 2;
    } else if (arg === "--ansi") {
      format = "ansi";
      i += 1;
    } else if (arg === "--raw") {
      format = "ansi";
      stripAnsi = false;
      i += 1;
    } else if (arg.startsWith("-")) fail(`unknown option: ${arg}`);
    else {
      if (paneId !== null) fail(`unexpected argument: ${arg}`);
      paneId = arg;
      i += 1;
    }
  }
  if (paneId === null) fail(READ_USAGE);
  return { pane_id: paneId, source, lines, format, strip_ansi: stripAnsi };
}

function parseRightClick(value: string): string {
  if (value === "handler" || value === "pane") return value;
  if (value === HERDR_RIGHT_CLICK) return "handler";
  fail(`invalid right-click target: ${value}`);
}

function parseInput(raw: string[]): Params {
  const args = expandEqualsArgs(raw, ["--pane", "--right-click"]);
  let paneId: string | null = null;
  let rightClick: string | null = null;
  for (let i = 0; i < args.length; ) {
    const arg = args[i]!;
    if (arg === "--pane") {
      if (paneId !== null) fail("provide only one pane selector");
      paneId = valueAt(args, i, arg);
      i += 2;
    } else if (arg === "--current") {
      if (paneId !== null) fail("provide only one pane selector");
      paneId = currentPaneId() ?? fail("--current requires HANDLER_PANE_ID");
      i += 1;
    } else if (arg === "--right-click") {
      rightClick = parseRightClick(valueAt(args, i, arg));
      i += 2;
    } else if (arg.startsWith("-")) fail(`unknown option: ${arg}`);
    else {
      if (paneId !== null) fail(`unexpected argument: ${arg}`);
      paneId = arg;
      i += 1;
    }
  }
  if (paneId === null || rightClick === null) fail(INPUT_USAGE);
  return { pane_id: paneId, right_click: rightClick };
}

function parseSplit(raw: string[]): Params {
  const args = expandEqualsArgs(raw, ["--right-click"]);
  const env: Record<string, string> = {};
  let paneId = currentPaneId();
  let direction: string | null = null;
  let ratio: number | null = null;
  let cwd: string | null = null;
  let focus = false;
  let rightClick = "handler";
  let i = 0;
  if (args[0] !== undefined && !args[0].startsWith("--")) {
    paneId = args[0];
    i = 1;
  }
  while (i < args.length) {
    const arg = args[i]!;
    switch (arg) {
      case "--pane":
        paneId = valueAt(args, i, arg);
        i += 2;
        break;
      case "--current":
        paneId = currentPaneId() ?? fail("--current requires HANDLER_PANE_ID");
        i += 1;
        break;
      case "--direction":
        direction = soft(() => parseSplitDirection(valueAt(args, i, arg)));
        i += 2;
        break;
      case "--ratio":
        ratio = parseFloatArg(valueAt(args, i, arg), "ratio");
        i += 2;
        break;
      case "--cwd":
        cwd = valueAt(args, i, arg);
        i += 2;
        break;
      case "--right-click":
        rightClick = parseRightClick(valueAt(args, i, arg));
        i += 2;
        break;
      case "--focus":
      case "--no-focus":
        focus = arg === "--focus";
        i += 1;
        break;
      case "--env": {
        const [key, value] = soft(() => parseEnvAssignment(valueAt(args, i, arg)));
        env[key] = value;
        i += 2;
        break;
      }
      default:
        fail(`unknown option: ${arg}`);
    }
  }
  if (direction === null) fail(SPLIT_USAGE);
  return { workspace_id: null, target_pane_id: paneId, direction, ratio, cwd, focus, right_click: rightClick, env };
}

function parseMoveSplit(value: string): string {
  if (value === "right" || value === "down") return value;
  fail(`invalid split direction: ${value} (expected right or down)`);
}

function parseMove(args: string[]): Params {
  const paneId = args[0];
  if (paneId === undefined || paneId.startsWith("-")) fail(MOVE_USAGE);
  let tabId: string | null = null;
  let newTab = false;
  let newWorkspace = false;
  let workspaceId: string | null = null;
  let targetPaneId: string | null = null;
  let split: string | null = null;
  let ratio: number | null = null;
  let label: string | null = null;
  let tabLabel: string | null = null;
  let focus = true;
  for (let i = 1; i < args.length; ) {
    const arg = args[i]!;
    switch (arg) {
      case "--tab":
        tabId = valueAt(args, i, arg);
        i += 2;
        break;
      case "--new-tab":
        newTab = true;
        i += 1;
        break;
      case "--new-workspace":
        newWorkspace = true;
        i += 1;
        break;
      case "--workspace":
        workspaceId = valueAt(args, i, arg);
        i += 2;
        break;
      case "--target-pane":
        targetPaneId = valueAt(args, i, arg);
        i += 2;
        break;
      case "--split":
        split = parseMoveSplit(valueAt(args, i, arg));
        i += 2;
        break;
      case "--ratio":
        ratio = parseFloatArg(valueAt(args, i, arg), "ratio");
        i += 2;
        break;
      case "--label":
        label = valueAt(args, i, arg);
        i += 2;
        break;
      case "--tab-label":
        tabLabel = valueAt(args, i, arg);
        i += 2;
        break;
      case "--focus":
      case "--no-focus":
        focus = arg === "--focus";
        i += 1;
        break;
      default:
        fail(`unknown option: ${arg}`);
    }
  }
  if (Number(tabId !== null) + Number(newTab) + Number(newWorkspace) !== 1) fail(MOVE_USAGE);
  let destination: Params;
  if (tabId !== null) {
    if (split === null || workspaceId !== null || label !== null || tabLabel !== null) fail(MOVE_USAGE);
    destination = { type: "tab", tab_id: tabId, target_pane_id: targetPaneId, split, ratio };
  } else if (newTab) {
    if (split !== null || targetPaneId !== null || tabLabel !== null) fail(MOVE_USAGE);
    destination = { type: "new_tab", workspace_id: workspaceId, label };
  } else {
    if (split !== null || targetPaneId !== null || workspaceId !== null) fail(MOVE_USAGE);
    destination = { type: "new_workspace", label, tab_label: tabLabel };
  }
  return { pane_id: paneId, destination, focus };
}

function parseSwap(args: string[]): Params {
  let paneId: string | null = null;
  let direction: string | null = null;
  let source: string | null = null;
  let target: string | null = null;
  for (let i = 0; i < args.length; ) {
    const arg = args[i]!;
    if (arg === "--pane") {
      paneId = valueAt(args, i, arg);
      i += 2;
    } else if (arg === "--current") {
      paneId = null;
      i += 1;
    } else if (arg === "--direction") {
      direction = parsePaneDirection(valueAt(args, i, arg));
      i += 2;
    } else if (arg === "--source-pane") {
      source = valueAt(args, i, arg);
      i += 2;
    } else if (arg === "--target-pane") {
      target = valueAt(args, i, arg);
      i += 2;
    } else fail(`unknown option: ${arg}`);
  }
  const directional = direction !== null;
  const explicit = source !== null || target !== null;
  if (directional && !explicit) return { pane_id: paneId, direction };
  if (!directional && explicit && paneId === null && source !== null && target !== null) return { source_pane_id: source, target_pane_id: target };
  fail(SWAP_USAGE);
}

function parseWaitOutput(raw: string[]): Params {
  const args = expandEqualsArgs(raw, ["--match", "--regex", "--source", "--lines", "--timeout"]);
  let paneId: string | null = null;
  let source = "recent";
  let lines: number | null = null;
  let timeout: number | null = null;
  let stripAnsi = true;
  let matcher: Params | null = null;
  for (let i = 0; i < args.length; ) {
    const arg = args[i]!;
    if (arg === "--match" || arg === "--regex") {
      const value = valueAt(args, i, arg);
      if (matcher !== null) fail("--match and --regex are mutually exclusive");
      matcher = { type: arg === "--regex" ? "regex" : "substring", value };
      i += 2;
    } else if (arg === "--source") {
      source = soft(() => parseReadSource(valueAt(args, i, arg)));
      i += 2;
    } else if (arg === "--lines") {
      lines = soft(() => parseU32Flag("--lines", valueAt(args, i, arg)));
      i += 2;
    } else if (arg === "--timeout") {
      timeout = soft(() => parseU64Flag("--timeout", valueAt(args, i, arg)));
      i += 2;
    } else if (arg === "--raw") {
      stripAnsi = false;
      i += 1;
    } else if (arg.startsWith("-")) fail(`unknown option: ${arg}`);
    else {
      if (paneId !== null) fail(`unexpected argument: ${arg}`);
      paneId = arg;
      i += 1;
    }
  }
  if (paneId === null) fail(WAIT_USAGE);
  if (matcher === null) fail("missing required --match or --regex");
  return { pane_id: paneId, source, lines, match: matcher, timeout_ms: timeout, strip_ansi: stripAnsi };
}

function splitResumeArgv(args: string[]): [string[], string[] | null] {
  const separator = args.indexOf("--");
  return separator < 0 ? [args, null] : [args.slice(0, separator), args.slice(separator + 1)];
}

interface FlagSpec {
  values: string[];
  u64: string[];
  states?: string[];
}

function collect(args: string[], spec: FlagSpec, startIndex: number, allowPositional: boolean): { values: Record<string, string | number>; paneId: string | null } | number {
  const values: Record<string, string | number> = {};
  let paneId: string | null = null;
  for (let i = startIndex; i < args.length; ) {
    const arg = args[i]!;
    if (spec.values.includes(arg) || spec.u64.includes(arg) || spec.states?.includes(arg)) {
      const value = args[i + 1];
      if (value === undefined) {
        err(`missing value for ${arg}`);
        return 2;
      }
      if (spec.u64.includes(arg)) values[arg] = parseU64Flag(arg, value);
      else if (spec.states?.includes(arg)) values[arg] = parsePaneAgentState(value);
      else values[arg] = value;
      i += 2;
    } else if (arg.startsWith("-") || !allowPositional) {
      err(`unknown option: ${arg}`);
      return 2;
    } else {
      if (paneId !== null) {
        err(`unexpected argument: ${arg}`);
        return 2;
      }
      paneId = arg;
      i += 1;
    }
  }
  return { values, paneId };
}

function requiredSource(values: Record<string, string | number>): string | null {
  const source = typeof values["--source"] === "string" ? (values["--source"] as string).trim() : "";
  if (source.length === 0) {
    err("missing required --source");
    return null;
  }
  return source;
}

async function paneReportAgent(raw: string[]): Promise<number> {
  const [head, resume] = splitResumeArgv(raw);
  const args = expandEqualsArgs(head, ["--source", "--agent", "--state", "--message", "--seq", "--agent-session-id", "--agent-session-path"]);
  const parsed = collect(args, { values: ["--source", "--agent", "--message", "--agent-session-id", "--agent-session-path"], u64: ["--seq"], states: ["--state"] }, 0, true);
  if (typeof parsed === "number") return parsed;
  const { values, paneId } = parsed;
  if (paneId === null) {
    err(REPORT_AGENT_USAGE);
    return 2;
  }
  const source = requiredSource(values);
  if (source === null) return 2;
  if (values["--agent"] === undefined) {
    err("missing required --agent");
    return 2;
  }
  if (values["--state"] === undefined) {
    err("missing required --state");
    return 2;
  }
  return sendOkRequest("pane.report_agent", {
    pane_id: paneId,
    source,
    agent: values["--agent"],
    state: values["--state"],
    message: values["--message"] ?? null,
    seq: values["--seq"] ?? null,
    agent_session_id: values["--agent-session-id"] ?? null,
    agent_session_path: values["--agent-session-path"] ?? null,
    resume_argv: resume,
  });
}

async function paneReportAgentSession(raw: string[]): Promise<number> {
  const [head, resume] = splitResumeArgv(raw);
  const args = expandEqualsArgs(head, ["--source", "--agent", "--seq", "--agent-session-id", "--agent-session-path", "--session-start-source"]);
  const parsed = collect(args, { values: ["--source", "--agent", "--agent-session-id", "--agent-session-path", "--session-start-source"], u64: ["--seq"] }, 0, true);
  if (typeof parsed === "number") return parsed;
  const { values, paneId } = parsed;
  if (paneId === null) {
    err(REPORT_SESSION_USAGE);
    return 2;
  }
  const source = requiredSource(values);
  if (source === null) return 2;
  if (values["--agent"] === undefined) {
    err("missing required --agent");
    return 2;
  }
  return sendOkRequest("pane.report_agent_session", {
    pane_id: paneId,
    source,
    agent: values["--agent"],
    seq: values["--seq"] ?? null,
    agent_session_id: values["--agent-session-id"] ?? null,
    agent_session_path: values["--agent-session-path"] ?? null,
    session_start_source: values["--session-start-source"] ?? null,
    resume_argv: resume,
  });
}

async function paneReleaseAgent(args: string[]): Promise<number> {
  if (args[0] === undefined) {
    err(RELEASE_USAGE);
    return 2;
  }
  const parsed = collect(args, { values: ["--source", "--agent"], u64: ["--seq"] }, 1, false);
  if (typeof parsed === "number") return parsed;
  const source = requiredSource(parsed.values);
  if (source === null) return 2;
  if (parsed.values["--agent"] === undefined) {
    err("missing required --agent");
    return 2;
  }
  return sendOkRequest("pane.release_agent", { pane_id: args[0], source, agent: parsed.values["--agent"], seq: parsed.values["--seq"] ?? null });
}

async function paneReportMetadata(args: string[]): Promise<number> {
  if (args[0] === undefined) {
    err(METADATA_USAGE);
    return 2;
  }
  const values: Record<string, string> = {};
  const stateLabels: Record<string, string> = {};
  const tokens: Record<string, string | null> = {};
  let clearTitle = false;
  let clearDisplayAgent = false;
  let clearStateLabels = false;
  let seq: number | null = null;
  let ttl: number | null = null;
  for (let i = 1; i < args.length; ) {
    const arg = args[i]!;
    const value = args[i + 1];
    const needsValue = ["--source", "--agent", "--applies-to-source", "--title", "--display-agent", "--state-label", "--token", "--clear-token", "--seq", "--ttl-ms"];
    if (needsValue.includes(arg) && value === undefined) {
      err(`missing value for ${arg}`);
      return 2;
    }
    switch (arg) {
      case "--source":
      case "--agent":
      case "--applies-to-source":
      case "--title":
      case "--display-agent":
        values[arg] = value!;
        i += 2;
        break;
      case "--clear-title":
        clearTitle = true;
        i += 1;
        break;
      case "--clear-display-agent":
        clearDisplayAgent = true;
        i += 1;
        break;
      case "--clear-state-labels":
        clearStateLabels = true;
        i += 1;
        break;
      case "--state-label": {
        const eq = value!.indexOf("=");
        if (eq < 0) {
          err("expected --state-label STATUS=TEXT");
          return 2;
        }
        const status = value!.slice(0, eq).trim().toLowerCase();
        if (!["idle", "working", "blocked", "done", "unknown"].includes(status)) {
          err(`unknown state label: ${status}`);
          return 2;
        }
        stateLabels[status] = value!.slice(eq + 1);
        i += 2;
        break;
      }
      case "--token":
        try {
          const [key, val] = parseTokenAssignment(value!);
          tokens[key] = val;
        } catch (e) {
          if (e instanceof UsageMessage) {
            err(e.message);
            return 2;
          }
          throw e;
        }
        i += 2;
        break;
      case "--clear-token":
        tokens[value!] = null;
        i += 2;
        break;
      case "--seq":
        seq = parseU64Flag(arg, value!);
        i += 2;
        break;
      case "--ttl-ms":
        ttl = parseU64Flag(arg, value!);
        i += 2;
        break;
      default:
        err(`unknown option: ${arg}`);
        return 2;
    }
  }
  const source = (values["--source"] ?? "").trim();
  if (source.length === 0) {
    err("missing required --source");
    return 2;
  }
  if (values["--applies-to-source"] !== undefined && values["--applies-to-source"].trim().length === 0) {
    err("missing value for --applies-to-source");
    return 2;
  }
  const hasLabels = Object.keys(stateLabels).length > 0;
  if ((values["--title"] !== undefined && clearTitle) || (values["--display-agent"] !== undefined && clearDisplayAgent) || (hasLabels && clearStateLabels)) {
    err("cannot set and clear the same metadata field");
    return 2;
  }
  if (values["--title"] === undefined && values["--display-agent"] === undefined && !hasLabels && Object.keys(tokens).length === 0 && !clearTitle && !clearDisplayAgent && !clearStateLabels) {
    err("missing metadata field to set or clear");
    return 2;
  }
  return sendOkRequest("pane.report_metadata", {
    pane_id: args[0],
    source,
    agent: values["--agent"] ?? null,
    applies_to_source: values["--applies-to-source"] ?? null,
    title: values["--title"] ?? null,
    display_agent: values["--display-agent"] ?? null,
    state_labels: stateLabels,
    tokens,
    clear_title: clearTitle,
    clear_display_agent: clearDisplayAgent,
    clear_state_labels: clearStateLabels,
    seq,
    ttl_ms: ttl,
  });
}

function printPaneHelp(): void {
  for (const line of [
    "handler pane commands:",
    "  handler pane list [--workspace <workspace_id>]",
    "  handler pane current [--pane ID|--current]",
    "  handler pane get <pane_id>",
    "  handler pane layout [--pane ID|--current]",
    "  handler pane process-info [--pane ID|--current]",
    "  handler pane neighbor --direction left|right|up|down [--pane ID|--current]",
    "  handler pane edges [--pane ID|--current]",
    "  handler pane focus --direction left|right|up|down [--pane ID|--current]",
    "  handler pane resize --direction left|right|up|down [--amount FLOAT] [--pane ID|--current]",
    "  handler pane zoom [<pane_id>|--pane ID|--current] [--toggle|--on|--off]",
    "  handler pane rename <pane_id> <label>|--clear",
    "  handler pane read <pane_id> [--source visible|recent|recent-unwrapped] [--lines N] [--format text|ansi] [--ansi]",
    "  handler pane input [<pane_id>|--pane ID|--current] --right-click handler|pane",
    "  handler pane split [<pane_id>|--pane ID|--current] --direction right|down [--ratio FLOAT] [--cwd PATH] [--env KEY=VALUE] [--right-click handler|pane] [--focus] [--no-focus]",
    "  handler pane swap --direction left|right|up|down [--pane ID|--current]",
    "  handler pane swap --source-pane ID --target-pane ID",
    "  handler pane move <pane_id> --tab <tab_id> --split right|down [--target-pane ID] [--ratio FLOAT] [--focus|--no-focus]",
    "  handler pane move <pane_id> --new-tab [--workspace ID] [--label TEXT] [--focus|--no-focus]",
    "  handler pane move <pane_id> --new-workspace [--label TEXT] [--tab-label TEXT] [--focus|--no-focus]",
    "  handler pane close <pane_id>",
    "  handler pane send-text <pane_id> <text>",
    "  handler pane send-keys <pane_id> <key> [key ...]",
    "  handler pane wait-output <pane_id> (--match TEXT | --regex PATTERN) [--source visible|recent|recent-unwrapped] [--lines N] [--timeout MS] [--raw]",
    "  handler pane report-agent <pane_id> --source ID --agent LABEL --state idle|working|blocked|unknown [--message TEXT] [--seq N] [--agent-session-id ID] [--agent-session-path PATH]",
    "  handler pane report-agent-session <pane_id> --source ID --agent LABEL [--seq N] [--agent-session-id ID] [--agent-session-path PATH]",
    "  handler pane release-agent <pane_id> --source ID --agent LABEL [--seq N]",
    `  ${METADATA_USAGE.slice("usage: ".length)}`,
    "  handler pane run <pane_id> <command>",
  ])
    err(line);
}

async function printPaneTable(params: Params): Promise<number> {
  const response = await sendRequest("cli:pane:list", "pane.list", params);
  if (response.error !== undefined) return printResponse(response);
  const panes = ((response.result as { panes?: Record<string, unknown>[] } | undefined)?.panes ?? []) as Record<string, unknown>[];
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const rows = panes.map((pane) => [
    `${pane.focused === true ? "*" : ""}${text(pane.pane_id)}`,
    text(pane.kind),
    text(pane.label) || text(pane.terminal_title_stripped) || text(pane.title),
    text(pane.display_agent) || text(pane.agent),
    text(pane.agent_status),
    text(pane.parent_pane_id),
    shortenHome(text(pane.foreground_cwd) || text(pane.cwd)),
  ]);
  out(renderTable(["PANE", "KIND", "NAME", "AGENT", "STATUS", "PARENT", "CWD"], rows));
  return 0;
}
