import { opensPane, runRealClaude } from "./windows-claude.js";
import { tr } from "@handler/shared/i18n";
import { readFileSync } from "node:fs";
import {
  CliIoError,
  currentPaneId,
  err,
  out,
  parseAgentStatus,
  parseFormatFlag,
  parseReadFormat,
  parseReadSource,
  parseU32Flag,
  parseU64Flag,
  printReadResponse,
  printResponse,
  rawRequest,
  renderTable,
  shortenHome,
  ReportedError,
  rustDebugString,
  sendRequest,
  toJsonLine,
  type Json,
  osError,
} from "./common.js";
import { readEnv } from "@handler/shared";
import { terminalAttach } from "./terminal.js";

const POLL_MS = 100;
const SHELL_RETRY_MS = 2_000;
const AGENT_START_SETTLE_DELAY_MS = 500;
const MAX_AGENT_START_TIMEOUT_MS = 300_000;
const START_USAGE = "usage: handler agent start <name> --kind KIND --pane ID [--timeout MS] [--view chat|terminal] [-- <agent-args...>]";
const SHELL_NAMES = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "tcsh", "csh", "nu", "elvish", "xonsh", "-sh", "-bash", "-zsh", "-fish"]);

async function agentKinds(): Promise<string[]> {
  const agents = (await import("@handler/daemon/agent/agents")) as { ALL_AGENTS: string[] };
  return agents.ALL_AGENTS;
}

function parseTimeout(value: string): number | null {
  try {
    return parseU64Flag("--timeout", value);
  } catch (e) {
    if (e instanceof CliIoError) {
      err(e.message);
      return null;
    }
    throw e;
  }
}

function cliAgentError(id: string, code: string, message: string): Json {
  return { id, error: { code, message } };
}

export async function runAgentCommand(args: string[]): Promise<number> {
  const rest = args.slice(1);
  switch (args[0]) {
    case undefined:
      await printAgentHelp();
      return 2;
    case "list": {
      const parsed = parseFormatFlag(rest, "usage: handler agent list [--format json|table]");
      if (!parsed || parsed.rest.length > 0) {
        if (parsed) err("usage: handler agent list [--format json|table]");
        return 2;
      }
      const response = await sendRequest("cli:agent:list", "agent.list");
      if (parsed.format === "json" || response.error !== undefined) return printResponse(response);
      const agents = ((response.result as { agents?: Json[] } | undefined)?.agents ?? []) as Json[];
      const text = (value: unknown) => (typeof value === "string" ? value : "");
      out(
        renderTable(
          ["NAME", "PANE", "AGENT", "STATUS", "CWD"],
          agents.map((agent) => [text(agent.name), text(agent.pane_id), text(agent.display_agent) || text(agent.agent), `${text(agent.agent_status)}${agent.agent_limit ? ` (${tr("agent.limit")})` : ""}`, shortenHome(text(agent.cwd))]),
        ),
      );
      return 0;
    }
    case "get":
    case "focus":
      if (rest.length !== 1) {
        err(`usage: handler agent ${args[0]} <target>`);
        return 2;
      }
      return printResponse(await sendRequest(`cli:agent:${args[0]}`, `agent.${args[0]}`, { target: rest[0] }));
    case "read":
      return agentRead(rest);
    case "send-keys":
      if (rest.length < 2) {
        err("usage: handler agent send-keys <target> <key> [key ...]");
        return 2;
      }
      return printResponse(await sendRequest("cli:agent:send-keys", "agent.send_keys", { target: rest[0], keys: rest.slice(1) }));
    case "prompt":
      return agentPrompt(rest);
    case "rename": {
      if (rest.length !== 2) {
        err("usage: handler agent rename <target> <name>|--clear");
        return 2;
      }
      return printResponse(await sendRequest("cli:agent:rename", "agent.rename", { target: rest[0], name: rest[1] === "--clear" ? null : rest[1] }));
    }
    case "wait":
      return agentWait(rest);
    case "attach":
      return agentAttach(rest);
    case "start":
      return agentStart(rest);
    case "explain":
      return agentExplain(rest);
    case "ui-open":
      return agentUiOpen(rest);
    case "ui-claude":
      return opensPane(rest, process.stdin.isTTY && process.stdout.isTTY, readEnv("PANE_ID")) ? agentUiOpen(["--", ...rest]) : runRealClaude(rest);
    case "help":
    case "--help":
    case "-h":
      await printAgentHelp();
      return 0;
    default:
      await printAgentHelp();
      return 2;
  }
}

async function agentRead(args: string[]): Promise<number> {
  const target = args[0];
  if (target === undefined) {
    err("usage: handler agent read <target> [--source visible|recent|recent-unwrapped] [--lines N] [--format text|ansi] [--ansi]");
    return 2;
  }
  let source = "recent";
  let lines: number | null = null;
  let format = "text";
  let stripAnsi = true;
  for (let i = 1; i < args.length; ) {
    const arg = args[i]!;
    const value = args[i + 1];
    if (arg === "--source" || arg === "--lines" || arg === "--format") {
      if (value === undefined) {
        err(`missing value for ${arg}`);
        return 2;
      }
      if (arg === "--source") source = parseReadSource(value);
      else if (arg === "--lines") lines = parseU32Flag("--lines", value);
      else {
        format = parseReadFormat(value);
        stripAnsi = format !== "ansi";
      }
      i += 2;
    } else if (arg === "--ansi") {
      format = "ansi";
      stripAnsi = false;
      i += 1;
    } else {
      err(`unknown option: ${arg}`);
      return 2;
    }
  }
  return printReadResponse(await sendRequest("cli:agent:read", "agent.read", { target, source, lines, format, strip_ansi: stripAnsi }));
}

async function agentPrompt(args: string[]): Promise<number> {
  const target = args[0];
  if (target === undefined) {
    err("usage: handler agent prompt <target> <text> [--wait] [--until STATUS]... [--timeout MS]");
    return 2;
  }
  const text = args[1];
  if (text === undefined) {
    err("agent prompt requires text");
    return 2;
  }
  let wait = false;
  const until: string[] = [];
  let timeout: number | null = null;
  for (let i = 2; i < args.length; ) {
    const arg = args[i]!;
    const value = args[i + 1];
    if (arg === "--wait") {
      wait = true;
      i += 1;
    } else if (arg === "--until") {
      if (value === undefined) {
        err("--until requires at least one status");
        return 2;
      }
      try {
        until.push(parseAgentStatus(value));
      } catch (e) {
        err((e as Error).message);
        return 2;
      }
      i += 2;
    } else if (arg === "--timeout") {
      if (value === undefined) {
        err("missing value for --timeout");
        return 2;
      }
      timeout = parseTimeout(value);
      if (timeout === null) return 2;
      i += 2;
    } else {
      err(`unknown option: ${arg}`);
      return 2;
    }
  }
  if (until.length > 0 && !wait) {
    err("--until requires --wait");
    return 2;
  }
  if (timeout !== null && !wait) {
    err("--timeout requires --wait");
    return 2;
  }
  return printResponse(
    await sendRequest("cli:agent:prompt", "agent.prompt", { target, text, wait: wait ? { until, timeout_ms: timeout, submission_deadline: null } : null }),
  );
}

async function agentWaitChildren(args: string[]): Promise<number> {
  const usage = "usage: handler agent wait --children all|any [--parent PANE] [--timeout MS]";
  let mode: string | null = null;
  let parent = readEnv("PANE_ID") ?? null;
  let timeout: number | null = null;
  for (let i = 0; i < args.length; ) {
    const arg = args[i]!;
    const value = args[i + 1];
    if (arg === "--children" || arg === "--parent" || arg === "--timeout") {
      if (value === undefined) {
        err(`missing value for ${arg}`);
        return 2;
      }
      if (arg === "--children") {
        if (value !== "all" && value !== "any") {
          err(usage);
          return 2;
        }
        mode = value;
      } else if (arg === "--parent") parent = value;
      else {
        timeout = parseTimeout(value);
        if (timeout === null) return 2;
      }
      i += 2;
    } else {
      err(`unknown option: ${arg}`);
      return 2;
    }
  }
  if (mode === null || parent === null) {
    err(parent === null ? "--parent is required outside a Handler pane" : usage);
    return 2;
  }
  return printResponse(await sendRequest("cli:agent:wait-children", "agent.wait_children", { parent_pane_id: parent, mode, timeout_ms: timeout }));
}

async function agentWait(args: string[]): Promise<number> {
  if (args.includes("--children")) return agentWaitChildren(args);
  const target = args[0];
  if (target === undefined) {
    err("usage: handler agent wait <target> [--until STATUS]... [--timeout MS]");
    return 2;
  }
  const until: string[] = [];
  let timeout: number | null = null;
  for (let i = 1; i < args.length; ) {
    const arg = args[i]!;
    const value = args[i + 1];
    if (arg === "--until") {
      if (value === undefined) {
        err("--until requires at least one status");
        return 2;
      }
      try {
        until.push(parseAgentStatus(value));
      } catch (e) {
        err((e as Error).message);
        return 2;
      }
      i += 2;
    } else if (arg === "--timeout") {
      if (value === undefined) {
        err("missing value for --timeout");
        return 2;
      }
      timeout = parseTimeout(value);
      if (timeout === null) return 2;
      i += 2;
    } else if (["help", "--help", "-h"].includes(arg)) {
      err("usage: handler agent wait <target> [--until STATUS]... [--timeout MS]");
      return 0;
    } else {
      err(`unknown option: ${arg}`);
      return 2;
    }
  }
  return printResponse(await sendRequest("cli:agent:wait", "agent.wait", { target, until, timeout_ms: timeout }));
}

async function agentAttach(args: string[]): Promise<number> {
  const usage = "usage: handler agent attach <target> [--takeover]";
  const target = args[0];
  if (target === undefined) {
    err(usage);
    return 2;
  }
  let takeover = false;
  for (const arg of args.slice(1)) {
    if (arg === "--takeover") takeover = true;
    else if (["help", "--help", "-h"].includes(arg)) {
      err(usage);
      return 0;
    } else {
      err(`unknown option: ${arg}`);
      return 2;
    }
  }
  const response = await sendRequest("cli:agent:attach:resolve", "agent.get", { target });
  if (response.error !== undefined) {
    err(toJsonLine(response));
    return 1;
  }
  const terminalId = ((response.result as Json).agent as Json).terminal_id;
  if (typeof terminalId !== "string") {
    err("agent attach failed: response did not include terminal_id");
    return 1;
  }
  return terminalAttach(terminalId, takeover);
}

async function paneTerminalId(paneId: string): Promise<string | null> {
  const response = await sendRequest("cli:agent:start:pane", "pane.get", { pane_id: paneId });
  const id = ((response.result as Json | undefined)?.pane as Json | undefined)?.terminal_id;
  return typeof id === "string" ? id : null;
}

async function paneShellIsInitializing(paneId: string): Promise<boolean> {
  const response = await sendRequest("cli:agent:start:process_info", "pane.process_info", { pane_id: paneId });
  const info = (response.result as Json | undefined)?.process_info as Json | undefined;
  const shellPid = info?.shell_pid;
  if (typeof shellPid !== "number" || info?.foreground_process_group_id !== shellPid) return false;
  const processes = (info.foreground_processes as Json[] | undefined) ?? [];
  return processes.some((p) => {
    if (p.pid !== shellPid) return false;
    const argv0 = Array.isArray(p.argv) && typeof p.argv[0] === "string" ? (p.argv[0] as string).split(/[\\/]/).pop()! : null;
    return SHELL_NAMES.has(String(p.name)) || (argv0 !== null && SHELL_NAMES.has(argv0));
  });
}

async function agentStart(args: string[]): Promise<number> {
  const name = args[0];
  if (name === undefined) {
    err(START_USAGE);
    return 2;
  }
  const separatorIndex = args.indexOf("--");
  const separator = separatorIndex < 0 ? args.length : separatorIndex;
  let kind: string | null = null;
  let paneId: string | null = null;
  let timeout: number | null = null;
  let view: string | null = null;
  for (let i = 1; i < separator; ) {
    const arg = args[i]!;
    const value = i + 1 < separator ? args[i + 1] : undefined;
    if (arg === "--kind" || arg === "--pane" || arg === "--timeout" || arg === "--view") {
      if (value === undefined) {
        err(`missing value for ${arg}`);
        return 2;
      }
      if (arg === "--view" && value !== "chat" && value !== "terminal") {
        err(`invalid view: ${value} (expected chat or terminal)`);
        return 2;
      }
      if (arg === "--kind") kind = value;
      else if (arg === "--view") view = value;
      else if (arg === "--pane") paneId = value;
      else {
        timeout = parseTimeout(value);
        if (timeout === null) return 2;
      }
      i += 2;
    } else {
      err(`unknown option: ${arg}`);
      return 2;
    }
  }
  if (kind === null) {
    err("missing required --kind");
    return 2;
  }
  if (paneId === null) {
    err("missing required --pane");
    return 2;
  }
  const agents = (await import("@handler/daemon/agent/agents")) as { parseAgentLabel: (label: string) => string | null };
  const expectedKind = agents.parseAgentLabel(kind);
  if (expectedKind === null) {
    err(`unsupported interactive agent kind: ${kind}`);
    return 2;
  }
  const agentArgs = separator < args.length ? args.slice(separator + 1) : [];
  const timeoutMs = timeout ?? 30_000;
  const retryable = timeoutMs > AGENT_START_SETTLE_DELAY_MS && timeoutMs <= MAX_AGENT_START_TIMEOUT_MS;
  const pinned = await paneTerminalId(paneId);
  let retryDeadline: number | null = null;
  let previousBusy: Json | null = null;
  let response: Json;
  for (;;) {
    if (previousBusy) {
      const expired = retryDeadline !== null && Date.now() >= retryDeadline;
      if (expired || (await paneTerminalId(paneId)) !== pinned || !(await paneShellIsInitializing(paneId))) return printResponse(previousBusy);
    }
    response = await sendRequest("cli:agent:start", "agent.start", { name, kind, pane_id: paneId, args: agentArgs, timeout_ms: timeout, parent_pane_id: readEnv("PANE_ID") ?? null, ...(view ? { view } : {}) });
    if (response.error === undefined) break;
    const code = (response.error as Json).code;
    if (code !== "agent_pane_busy" || !retryable || pinned === null || (await paneTerminalId(paneId)) !== pinned || !(await paneShellIsInitializing(paneId))) {
      return printResponse(response);
    }
    retryDeadline ??= Date.now() + SHELL_RETRY_MS;
    previousBusy = response;
    const remaining = retryDeadline - Date.now();
    if (remaining <= 0) return printResponse(previousBusy);
    await new Promise((resolve) => setTimeout(resolve, Math.min(POLL_MS, remaining)));
  }
  const result = response.result as Json;
  const expectedTerminal = (result.agent as Json | undefined)?.terminal_id;
  if (typeof expectedTerminal !== "string") return printResponse(cliAgentError("cli:agent:start", "agent_start_failed", "agent start response did not include terminal_id"));
  if (pinned !== null && pinned !== expectedTerminal) return printResponse(agentNameLost(name));
  try {
    const waited = await waitForNamedAgent(name, paneId, timeoutMs, expectedKind, expectedTerminal);
    if (waited.error !== undefined) return printResponse(waited);
    result.agent = waited.agent;
    return printResponse(response);
  } catch (e) {
    if (e instanceof ReportedError) throw e;
    return printResponse(cliAgentError("cli:agent:start", "agent_start_transport_failed", (e as Error).message));
  }
}

function agentNameLost(name: string): Json {
  return cliAgentError("cli:agent:start", "agent_name_not_found", `named agent ${name} no longer owns the target terminal`);
}

async function waitForNamedAgent(name: string, fallbackPaneId: string, timeoutMs: number, expectedKind: string, expectedTerminal: string): Promise<Json> {
  const deadline = Date.now() + timeoutMs;
  let first = true;
  for (;;) {
    if (Date.now() >= deadline) {
      await rawRequest({ id: "cli:agent:start:timeout", method: "agent.get", params: { target: name } }).catch(() => undefined);
      return cliAgentError("cli:agent:start", "timeout", "timed out waiting for agent startup");
    }
    let response = first ? await sendRequest("cli:agent:start", "agent.get", { target: name }) : await rawRequest({ id: "cli:agent:start", method: "agent.get", params: { target: name } });
    first = false;
    if (response.error !== undefined) {
      response = await rawRequest({ id: "cli:agent:start", method: "agent.get", params: { target: fallbackPaneId } });
      if (response.error !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        continue;
      }
    }
    const agent = (response.result as Json).agent as Json;
    if (agent.terminal_id !== expectedTerminal) return agentNameLost(name);
    if (typeof agent.agent === "string" && agent.agent !== expectedKind) {
      return cliAgentError("cli:agent:start", "agent_kind_mismatch", `expected ${expectedKind}, detected ${agent.agent}`);
    }
    if (agent.name !== name) return agentNameLost(name);
    const status = agent.agent_status;
    if (status === "blocked") return cliAgentError("cli:agent:start", "agent_not_ready", `agent ${name} is blocked during startup and is not ready for prompts`);
    if (status === "unknown" && expectedKind === "codex" && agent.interactive_ready === true) return { agent };
    if ((status === "idle" || status === "done" || status === "working") && agent.interactive_ready === true) return { agent };
    if ((status === "idle" || status === "done") && agent.launch_pending !== true) {
      return cliAgentError("cli:agent:start", "agent_start_failed", "agent process exited before becoming interactive");
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

function valueDebug(value: unknown): string {
  if (value === null || value === undefined) return "Null";
  if (typeof value === "boolean") return `Bool(${value})`;
  if (typeof value === "number") return `Number(${value})`;
  if (typeof value === "string") return `String(${rustDebugString(value)})`;
  if (Array.isArray(value)) return `Array [${value.map(valueDebug).join(", ")}]`;
  return `Object {${Object.keys(value as Json)
    .sort()
    .map((key) => `${rustDebugString(key)}: ${valueDebug((value as Json)[key])}`)
    .join(", ")}}`;
}

async function agentExplain(args: string[]): Promise<number> {
  let file: string | null = null;
  let agentLabel: string | null = null;
  let json = false;
  let verbose = false;
  let target: string | null = null;
  for (let i = 0; i < args.length; ) {
    const arg = args[i]!;
    const value = args[i + 1];
    if (arg === "--file" || arg === "--agent" || arg === "--format") {
      if (value === undefined) {
        err(`missing value for ${arg}`);
        return 2;
      }
      if (arg === "--file") file = value;
      else if (arg === "--agent") agentLabel = value;
      else if (value === "json") json = true;
      else if (value === "text") json = false;
      else {
        err(`invalid --format: ${value} (expected text or json)`);
        return 2;
      }
      i += 2;
    } else if (arg === "--json") {
      json = true;
      i += 1;
    } else if (arg === "--verbose" || arg === "-v") {
      verbose = true;
      i += 1;
    } else if (["help", "--help", "-h"].includes(arg)) {
      err("usage: handler agent explain <target> [--json|--verbose]");
      err("usage: handler agent explain --file PATH --agent LABEL [--json|--verbose]");
      return 0;
    } else if (arg.startsWith("-")) {
      err(`unknown option: ${arg}`);
      return 2;
    } else {
      if (target !== null) {
        err("usage: handler agent explain <target> [--json]");
        return 2;
      }
      target = arg;
      i += 1;
    }
  }
  let explain: Json;
  if (file !== null) {
    if (target !== null) {
      err("usage: handler agent explain --file PATH --agent LABEL [--json]");
      return 2;
    }
    if (agentLabel === null) {
      err("handler agent explain --file requires --agent LABEL");
      return 2;
    }
    let content: string;
    try {
      content = readFileSync(file, "utf8");
    } catch (e) {
      err(JSON.stringify({ id: "cli:agent:explain", error: { code: "agent_explain_file_read_failed", message: `failed to read agent explain file ${file}: ${osError(e as NodeJS.ErrnoException)}` } }));
      return 1;
    }
    const manifest = (await import("@handler/daemon/agent/manifest")) as {
      explainWithInput: (agent: string, input: { screen: string; oscTitle: string; oscProgress: string }) => unknown;
      explainToJson: (explain: unknown) => Json;
    };
    const agents = (await import("@handler/daemon/agent/agents")) as { parseAgentLabel: (label: string) => string | null };
    const agent = agents.parseAgentLabel(agentLabel);
    explain = agent
      ? manifest.explainToJson(manifest.explainWithInput(agent, { screen: content, oscTitle: "", oscProgress: "" }))
      : {
          agent: agentLabel,
          state: "unknown",
          manifest_source: null,
          manifest_version: null,
          cached_remote_version: null,
          local_override_shadowing_remote: false,
          remote_update_status: null,
          remote_update_error: null,
          matched_rule: null,
          visible_idle: false,
          visible_blocker: false,
          visible_working: false,
          screen_detection_skipped: false,
          skip_state_update: false,
          fallback_reason: "unknown_agent",
          evaluated_rules: [],
        };
  } else {
    if (target === null) {
      err("usage: handler agent explain <target> [--json]");
      err("usage: handler agent explain --file PATH --agent LABEL [--json]");
      return 2;
    }
    if (agentLabel !== null) {
      err("--agent is only valid with --file");
      return 2;
    }
    const response = await sendRequest("cli:agent:explain", "agent.explain", { target });
    if (response.error !== undefined) {
      err(toJsonLine(response));
      return 1;
    }
    explain = (response.result as Json).explain as Json;
  }
  if (json) out(toJsonLine(explain));
  else printExplainText(explain, verbose);
  return 0;
}

function str(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function printExplainText(explain: Json, verbose: boolean): void {
  out(`agent: ${str(explain.agent, "unknown")}`);
  out(`state: ${str(explain.state, "unknown")}`);
  out(`manifest: ${str(explain.manifest_source, "none")} ${str(explain.manifest_version, "unknown")}`);
  const rule = explain.matched_rule as Json | null | undefined;
  if (rule && typeof rule === "object") {
    const ruleId = str(rule.id, "-");
    out(`rule: ${ruleId} (region=${str(rule.region, "-")} priority=${typeof rule.priority === "number" ? rule.priority : 0})`);
    const evaluated = (explain.evaluated_rules as Json[] | undefined) ?? [];
    const preview = ((evaluated.find((r) => r.id === ruleId)?.evidence as Json | undefined)?.region_preview as string | undefined) ?? "";
    if (preview.length > 0) out(`evidence: ${rustDebugString(preview)}`);
  } else out("rule: none");
  for (const key of ["fallback_reason", "screen_detection_skip_reason", "skipped_update_reason", "warning"]) {
    if (typeof explain[key] === "string") out(`${key}: ${explain[key]}`);
  }
  if (!verbose) return;
  out(`visible: idle=${explain.visible_idle === true} blocker=${explain.visible_blocker === true} working=${explain.visible_working === true}`);
  out(`cached_remote_version: ${str(explain.cached_remote_version, "none")}`);
  out(`local_override_shadowing_remote: ${explain.local_override_shadowing_remote === true}`);
  if (typeof explain.remote_update_status === "string") out(`remote_update_status: ${explain.remote_update_status}`);
  if (typeof explain.remote_update_error === "string") out(`remote_update_error: ${explain.remote_update_error}`);
  const rules = (explain.evaluated_rules as Json[] | undefined) ?? [];
  if (rules.length === 0) return;
  out("evaluated_rules:");
  for (const r of rules) {
    out(`  ${r.matched === true ? "✓" : "✗"} ${str(r.id, "-")} priority=${typeof r.priority === "number" ? r.priority : 0} region=${str(r.region, "-")} state=${str(r.state, "unknown")}`);
    const e = (r.evidence as Json | undefined) ?? {};
    const count = (v: unknown) => (typeof v === "number" ? v : 0);
    out(`    matchers: contains=${valueDebug(e.contains)} regex=${valueDebug(e.regex)} line_regex=${valueDebug(e.line_regex)} all=${count(e.all_count)} any=${count(e.any_count)} not=${count(e.not_count)}`);
    out(`    region: bytes=${count(e.region_bytes)} preview=${rustDebugString(str(e.region_preview, ""))}`);
  }
}

async function agentUiOpen(args: string[]): Promise<number> {
  const separatorIndex = args.indexOf("--");
  const head = separatorIndex < 0 ? args : args.slice(0, separatorIndex);
  const argv = separatorIndex < 0 ? [] : args.slice(separatorIndex + 1);
  let paneId = currentPaneId();
  for (let i = 0; i < head.length; ) {
    const arg = head[i]!;
    if (arg === "--pane") {
      const value = head[i + 1];
      if (value === undefined) {
        err("missing value for --pane");
        return 2;
      }
      paneId = value;
      i += 2;
    } else {
      err(`unknown option: ${arg}`);
      return 2;
    }
  }
  if (paneId === null) {
    err("usage: handler agent ui-open [--pane ID] [-- <claude-args...>]");
    return 2;
  }
  return printResponse(await sendRequest("cli:agent:ui-open", "agent.ui.convert", { pane_id: paneId, argv }));
}

async function printAgentHelp(): Promise<void> {
  for (const line of [
    "handler agent commands:",
    "  handler agent list",
    "  handler agent get <target>",
    "  handler agent read <target> [--source visible|recent|recent-unwrapped|detection] [--lines N] [--format text|ansi] [--ansi]",
    "  handler agent send-keys <target> <key> [key ...]",
    "  handler agent prompt <target> <text> [--wait] [--until STATUS]... [--timeout MS]",
    "  handler agent rename <target> <name>|--clear",
    "  handler agent focus <target>",
    "  handler agent wait <target> [--until STATUS]... [--timeout MS]",
    "  handler agent attach <target> [--takeover]",
    "  handler agent start <name> --kind KIND --pane ID [--timeout MS] [--view chat|terminal] [-- <agent-args...>]",
    "  handler agent explain <target> [--json|--format text|json] [--verbose]",
    "  handler agent explain --file PATH --agent LABEL [--json|--format text|json] [--verbose]",
    "  targets accept unique agent names and pane ids that currently host agents",
    `  kinds: ${(await agentKinds()).join("|")}`,
  ])
    err(line);
}
