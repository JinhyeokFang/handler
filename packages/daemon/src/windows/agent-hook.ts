import { win32 } from "node:path";

interface HookRule {
  version: number;
  agent?: string;
  ids?: string[];
  session?: string[];
  startEvent?: "required" | "if given";
  startSource?: string;
  states?: boolean;
  transcript?: string;
  skip?: string[];
  says?: string;
}

const GIVEN_SOURCE = "$payload.source";
const DEVIN_LIST = [
  "  if (-not $session -and $event -ne 'userpromptsubmit' -and -not ($event -eq 'sessionstart' -and $payload.source -eq 'startup')) {",
  "    $folder = if ($env:DEVIN_PROJECT_DIR) { $env:DEVIN_PROJECT_DIR } else { (Get-Location).ProviderPath }",
  "    $wanted = [IO.Path]::GetFullPath($folder).TrimEnd('\\')",
  "    Push-Location -LiteralPath $folder",
  "    $listed = & devin list --format json 2>$null | Out-String",
  "    Pop-Location",
  "    if ($LASTEXITCODE -eq 0 -and $listed.Trim()) {",
  "      foreach ($each in ($listed | ConvertFrom-Json)) {",
  "        if ($each.id -is [string] -and $each.id -and $each.working_directory -and [IO.Path]::GetFullPath($each.working_directory).TrimEnd('\\') -eq $wanted) { $session = $each.id; break }",
  "      }",
  "    }",
  "  }",
];
const LETTA_DEFAULT = ["  if ($session -ceq 'default') { $session = if ($payload.agent_id -is [string] -and $payload.agent_id) { \"default:$($payload.agent_id)\" } else { $null } }"];

const RULES: Record<string, HookRule> = {
  claude: { version: 11, startEvent: "required", startSource: GIVEN_SOURCE, transcript: "$payload.transcript_path", skip: ["$env:CURSOR_VERSION", "$payload.cursor_version", "$payload.agent_id"] },
  codex: { version: 10, startEvent: "if given", startSource: GIVEN_SOURCE, skip: ["-not $payload.transcript_path", "$env:CODEX_THREAD_ID -and $env:CODEX_THREAD_ID -ne $session"] },
  copilot: {
    version: 4,
    ids: ["$payload.session_id", "$payload.sessionId"],
    startEvent: "if given",
    skip: ["-not $event -and (@('prompt', 'tool_name', 'toolName', 'notification_type', 'notificationType', 'stop_reason', 'stopReason', 'reason') | Where-Object { $payload.PSObject.Properties.Name -contains $_ })"],
  },
  devin: { version: 3, ids: ["$payload.session_id", "$payload.sessionId"], session: DEVIN_LIST },
  droid: { version: 4 },
  kimi: { version: 8, startSource: "'startup'", states: true },
  qodercli: { version: 4 },
  qwen: { version: 2, startSource: "$(if (@('startup', 'resume', 'clear', 'compact', 'branch') -ccontains $payload.source) { $payload.source })" },
  cursor: { version: 2, ids: ["$payload.session_id", "$payload.sessionId", "$payload.conversation_id", "$payload.conversationId"], startEvent: "if given" },
  mastracode: { version: 3, startSource: "'startup'", states: true },
  antigravity_cli: { version: 4, agent: "agy", ids: ["$payload.conversationId"], transcript: "$payload.transcriptPath", says: "{}" },
  grok: { version: 3, ids: ["$env:GROK_SESSION_ID", "$payload.session_id", "$payload.sessionId"], startEvent: "if given", startSource: GIVEN_SOURCE },
  letta: { version: 2, ids: ["$payload.conversation_id"], session: LETTA_DEFAULT, startSource: "$(if ($payload.is_new_session) { 'new' } else { 'resume' })" },
};

export function windowsHookName(name: string): string {
  return name.replace(/\.sh$/, ".ps1");
}

export function windowsHookCommand(path: string, action: string | null): string {
  return `powershell -NoProfile -ExecutionPolicy Bypass -File "${path.split(win32.sep).join("/")}" ${action ?? "session"}`;
}

export function windowsHook(target: string): string {
  const { version, agent = target, ids = ["$payload.session_id"], session = [], startEvent, startSource, states, transcript, skip = [], says } = RULES[target]!;
  const source = `herdr:${target}`;
  const actions = [...(states ? ["working", "blocked", "idle"] : []), "session"];
  return [
    "# installed by handler",
    "# reinstalling or updating the integration overwrites this file",
    `# HANDLER_INTEGRATION_ID=${target}`,
    `# HANDLER_INTEGRATION_VERSION=${version}`,
    "param([string]$Action = '')",
    ...(says ? [`[Console]::Out.WriteLine('${says}')`] : []),
    `if (@(${actions.map((name) => `'${name}'`).join(", ")}) -notcontains $Action) { exit 0 }`,
    "$name = $(if ($env:HANDLER_PIPE) { $env:HANDLER_PIPE } else { $env:HANDLER_SOCKET_PATH }) -replace '^\\\\\\\\\\.\\\\pipe\\\\', ''",
    "if ($env:HANDLER_ENV -ne '1' -or -not $name -or -not $env:HANDLER_PANE_ID) { exit 0 }",
    "try {",
    "  $text = (New-Object IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)).ReadToEnd()",
    "  $payload = if ($text.Trim()) { $text | ConvertFrom-Json } else { New-Object PSObject }",
    "  $event = [string](@($payload.hook_event_name, $payload.hookEventName) | Where-Object { $_ } | Select-Object -First 1)",
    "  $event = ($event -replace '[_-]', '').ToLowerInvariant()",
    `  $session = @(${ids.join(", ")}) | Where-Object { $_ -is [string] -and $_ } | Select-Object -First 1`,
    ...session,
    ...(startEvent === "required" ? ["  if ($event -ne 'sessionstart') { exit 0 }"] : []),
    ...(startEvent === "if given" ? ["  if ($event -and $event -ne 'sessionstart') { exit 0 }"] : []),
    ...skip.map((test) => `  if (${test}) { exit 0 }`),
    "  if ($Action -eq 'session' -and -not $session) { exit 0 }",
    "  $now = [DateTime]::UtcNow.Subtract([DateTime]::new(1970, 1, 1)).Ticks * 100",
    `  $params = @{ pane_id = $env:HANDLER_PANE_ID; source = '${source}'; agent = '${agent}'; seq = $now }`,
    "  if ($session) { $params.agent_session_id = $session }",
    ...(transcript ? [`  if (${transcript} -is [string] -and ${transcript}) { $params.agent_session_path = ${transcript} }`] : []),
    ...(startSource ? [`  $from = ${startSource}`, "  if ($Action -eq 'session' -and $from -is [string] -and $from) { $params.session_start_source = $from }"] : []),
    "  $method = 'pane.report_agent_session'",
    ...(states ? ["  if ($Action -ne 'session') { $method = 'pane.report_agent'; $params.state = $Action }"] : []),
    `  $request = @{ id = "${source}:$now"; method = $method; params = $params } | ConvertTo-Json -Compress -Depth 5`,
    "  $pipe = New-Object IO.Pipes.NamedPipeClientStream('.', $name, [IO.Pipes.PipeDirection]::InOut)",
    "  $pipe.Connect(500)",
    "  $bytes = [Text.Encoding]::UTF8.GetBytes($request + [char]10)",
    "  $pipe.Write($bytes, 0, $bytes.Length)",
    "  $pipe.Flush()",
    "  [void]$pipe.ReadByte()",
    "  $pipe.Dispose()",
    "} catch {",
    "}",
    "exit 0",
    "",
  ].join("\r\n");
}

export function withPipeName(script: string): string {
  return script.replaceAll("`\\\\\\\\.\\\\pipe\\\\${socketPath}`", "(process.env.HANDLER_PIPE || `\\\\\\\\.\\\\pipe\\\\${socketPath}`)");
}
