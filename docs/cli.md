# Command reference

<!-- Written by `node scripts/docs-reference.mjs`. Edit packages/cli/assets instead. -->

Every command of `handler`, with the text that `--help` prints. Commands that list or create things print one line of JSON, so you can pass the output to a program such as `jq`. `handler api schema` describes the socket API behind them.

[completion](#completion) · [update](#update) · [status](#status) · [config](#config) · [channel](#channel) · [machine](#machine) · [server](#server) · [api](#api) · [workspace](#workspace) · [worktree](#worktree) · [tab](#tab) · [notification](#notification) · [agent](#agent) · [pane](#pane) · [terminal](#terminal) · [session](#session) · [integration](#integration) · [plugin](#plugin) · [app](#app) · [browser](#browser) · [import](#import) · [phone](#phone)

## completion

### `handler completion`

```text
Generate shell completion scripts

Usage: handler completion <SHELL>

Arguments:
  <SHELL>
          Shell to generate completions for

          [possible values: bash, elvish, fish, powershell, zsh]
```

## update

### `handler update`

```text
Download and install the latest version

Usage: handler update [OPTIONS]

Options:
      --handoff
          Try live handoff after installing

  --handoff  hand the open windows and the running daemon over to this app without closing them
```

## status

### `handler status`

```text
Show local client and running server status

Usage: handler status [OPTIONS] [COMMAND]

Commands:
  server  Show running server status
  client  Show local client status

Options:
      --json
```

### `handler status server`

```text
Show running server status

Usage: handler status server [OPTIONS]

Options:
      --json
```

### `handler status client`

```text
Show local client status

Usage: handler status client [OPTIONS]

Options:
      --json
```

## config

### `handler config`

```text
Manage local configuration

Usage: handler config [COMMAND]

Commands:
  check       Validate config.toml and print diagnostics
  reset-keys  Reset custom keybindings
```

### `handler config check`

```text
Validate config.toml and print diagnostics

Usage: handler config check
```

### `handler config reset-keys`

```text
Reset custom keybindings

Usage: handler config reset-keys
```

## channel

### `handler channel`

```text
Manage stable and preview update channels

Usage: handler channel [COMMAND]

Commands:
  show  Print the configured update channel
  set   Choose the update channel
```

### `handler channel show`

```text
Print the configured update channel

Usage: handler channel show
```

### `handler channel set`

```text
Choose the update channel

Usage: handler channel set <CHANNEL>

Arguments:
  <CHANNEL>
          [possible values: stable, preview]
```

## machine

### `handler machine`

```text
Manage saved SSH machines

Usage: handler machine [COMMAND]

Commands:
  list       List saved SSH machines
  status     Check saved machines without prompting for authentication
  reconnect  Authenticate a saved machine in this terminal and verify connectivity
  add        Prepare the remote Handler server and save an SSH machine
  rename     Rename a saved SSH machine
  remove     Remove a saved SSH machine
  enable     Enable a saved SSH machine
  disable    Disable a saved SSH machine
```

### `handler machine list`

```text
List saved SSH machines

Usage: handler machine list [OPTIONS]

Options:
      --json
```

### `handler machine status`

```text
Check saved machines without prompting for authentication

Usage: handler machine status [OPTIONS] [LABEL_OR_ID]

Arguments:
  [LABEL_OR_ID]

Options:
      --json
```

### `handler machine reconnect`

```text
Authenticate a saved machine in this terminal and verify connectivity

Usage: handler machine reconnect <LABEL_OR_ID>

Arguments:
  <LABEL_OR_ID>
```

### `handler machine add`

```text
Prepare the remote Handler server and save an SSH machine

Usage: handler machine add [OPTIONS] <SSH_TARGET>

Arguments:
  <SSH_TARGET>

Options:
      --label <LABEL>
          Set the machine label shown in the sidebar (defaults to the SSH host, or host/session)

      --remote-session <NAME>
          Select a session explicitly (default without an interactive terminal)
```

### `handler machine rename`

```text
Rename a saved SSH machine

Usage: handler machine rename --label <LABEL> <PROFILE_ID>

Arguments:
  <PROFILE_ID>

Options:
      --label <LABEL>
          Set the machine label shown in the sidebar
```

### `handler machine remove`

```text
Remove a saved SSH machine

Usage: handler machine remove <PROFILE_ID>

Arguments:
  <PROFILE_ID>
```

### `handler machine enable`

```text
Enable a saved SSH machine

Usage: handler machine enable <PROFILE_ID>

Arguments:
  <PROFILE_ID>
```

### `handler machine disable`

```text
Disable a saved SSH machine

Usage: handler machine disable <PROFILE_ID>

Arguments:
  <PROFILE_ID>
```

## server

### `handler server`

```text
Run or control the headless server

Usage: handler server [COMMAND]

Commands:
  start                   Start the server in the background and return
  stop                    Stop the running server
  uninstall               Remove a server installed with install.sh
  reload-config           Reload config in the running server
  agent-manifests         Show active agent detection manifests
  update-agent-manifests  Fetch and reload agent detection manifests
  reload-agent-manifests  Reload local agent detection manifest overrides
```

### `handler server start`

```text
Start the server in the background and return

Usage: handler server start
```

### `handler server uninstall`

```text
Remove a server installed with install.sh; settings and sessions stay

Usage: handler server uninstall
```

### `handler server stop`

```text
Stop the running server

Usage: handler server stop
```

### `handler server reload-config`

```text
Reload config in the running server

Usage: handler server reload-config
```

### `handler server agent-manifests`

```text
Show active agent detection manifests

Usage: handler server agent-manifests [OPTIONS]

Options:
      --json
```

### `handler server update-agent-manifests`

```text
Fetch and reload agent detection manifests

Usage: handler server update-agent-manifests [OPTIONS]

Options:
      --json
```

### `handler server reload-agent-manifests`

```text
Reload local agent detection manifest overrides

Usage: handler server reload-agent-manifests
```

## api

### `handler api`

```text
Inspect socket API metadata and live runtime state

Usage: handler api [COMMAND]

Commands:
  snapshot  Print the live session snapshot
  schema    Print or write the bundled API schema
```

### `handler api snapshot`

```text
Print the live session snapshot

Usage: handler api snapshot
```

### `handler api schema`

```text
Print or write the bundled API schema

Usage: handler api schema [OPTIONS]

Options:
      --json

      --output <PATH>
```

## workspace

### `handler workspace`

```text
Manage workspaces over the socket API

Usage: handler workspace [COMMAND]

Commands:
  list             List workspaces
  create           Create a workspace
  get              Show a workspace
  focus            Focus a workspace
  rename           Rename a workspace
  settings         Show or change the team settings of a workspace
  report-metadata  Report display-only workspace metadata
  close            Close a workspace
```

### `handler workspace list`

```text
List workspaces

Usage: handler workspace list
```

### `handler workspace create`

```text
Create a workspace

Usage: handler workspace create [OPTIONS]

Options:
      --cwd <PATH>

      --label <TEXT>

      --env <KEY=VALUE>
          Set an environment variable for the launched process

      --focus

      --no-focus
```

### `handler workspace get`

```text
Show a workspace

Usage: handler workspace get <workspace_id>

Arguments:
  <workspace_id>
```

### `handler workspace focus`

```text
Focus a workspace

Usage: handler workspace focus <workspace_id>

Arguments:
  <workspace_id>
```

### `handler workspace rename`

```text
Rename a workspace

Usage: handler workspace rename <WORKSPACE_ID> <LABEL>...

Arguments:
  <WORKSPACE_ID>

  <LABEL>...
```

### `handler workspace settings`

```text
Show or change the team settings of a workspace

Usage: handler workspace settings <WORKSPACE_ID> [KEY=VALUE]...

Arguments:
  <WORKSPACE_ID>

  [KEY=VALUE]...
          color            tab and sidebar color (see `handler workspace get`)
          icon             one emoji or character shown in front of the name
          cwd              folder where new panes of this team open
          model            model of new Claude panes
          effort           effort of new Claude panes
          permission_mode  permission mode of new Claude panes
          instructions     text added to the system prompt of new Claude panes
          workflow         job workflow whose rules new Claude panes of this team follow
          muted            true turns off notifications of this team

          An empty value clears the key. Without KEY=VALUE the current settings are printed.
```

### `handler workspace report-metadata`

```text
Report display-only workspace metadata

Usage: handler workspace report-metadata [OPTIONS] --source <ID> <WORKSPACE_ID>

Arguments:
  <WORKSPACE_ID>

Options:
      --source <ID>

      --token <NAME=VALUE>

      --clear-token <NAME>

      --seq <N>

      --ttl-ms <N>
```

### `handler workspace close`

```text
Close a workspace

Usage: handler workspace close <workspace_id>

Arguments:
  <workspace_id>
```

## worktree

### `handler worktree`

```text
Manage Git worktree-backed workspaces

Usage: handler worktree [COMMAND]

Commands:
  list    List worktree workspaces
  create  Create and open a Git worktree
  open    Open an existing Git worktree
  remove  Remove a worktree checkout
```

### `handler worktree list`

```text
List worktree workspaces

Usage: handler worktree list [OPTIONS]

Options:
      --workspace <ID>

      --cwd <PATH>

      --trust-repository
```

### `handler worktree create`

```text
Create and open a Git worktree

Usage: handler worktree create [OPTIONS]

Options:
      --workspace <ID>

      --cwd <PATH>

      --branch <NAME>

      --base <REF>

      --path <PATH>

      --label <TEXT>

      --focus

      --no-focus

      --trust-repository
```

### `handler worktree open`

```text
Open an existing Git worktree

Usage: handler worktree open [OPTIONS]

Options:
      --workspace <ID>

      --cwd <PATH>

      --path <PATH>

      --branch <NAME>

      --label <TEXT>

      --focus

      --no-focus

      --trust-repository
```

### `handler worktree remove`

```text
Remove a worktree checkout

Usage: handler worktree remove [OPTIONS]

Options:
      --workspace <ID>

      --force

      --trust-repository
```

## tab

### `handler tab`

```text
Manage tabs over the socket API

Usage: handler tab [COMMAND]

Commands:
  list    List tabs
  create  Create a tab
  get     Show a tab
  focus   Focus a tab
  rename  Rename a tab
  close   Close a tab
```

### `handler tab list`

```text
List tabs

Usage: handler tab list [OPTIONS]

Options:
      --workspace <WORKSPACE_ID>
```

### `handler tab create`

```text
Create a tab

Usage: handler tab create [OPTIONS]

Options:
      --workspace <WORKSPACE_ID>

      --cwd <PATH>

      --label <TEXT>

      --env <KEY=VALUE>
          Set an environment variable for the launched process

      --focus

      --no-focus
```

### `handler tab get`

```text
Show a tab

Usage: handler tab get <tab_id>

Arguments:
  <tab_id>
```

### `handler tab focus`

```text
Focus a tab

Usage: handler tab focus <tab_id>

Arguments:
  <tab_id>
```

### `handler tab rename`

```text
Rename a tab

Usage: handler tab rename <TAB_ID> <LABEL>...

Arguments:
  <TAB_ID>

  <LABEL>...
```

### `handler tab close`

```text
Close a tab

Usage: handler tab close <tab_id>

Arguments:
  <tab_id>
```

### `handler tab closed`

```text
List recently closed tabs

Usage: handler tab closed
```

### `handler tab reopen`

```text
Reopen a closed tab

Usage: handler tab reopen [closed_id]

Arguments:
  [closed_id]
```

## notification

### `handler notification`

```text
Show Handler notifications

Usage: handler notification [COMMAND]

Commands:
  show  Show a notification
```

### `handler notification show`

```text
Show a notification

Usage: handler notification show [OPTIONS] <TITLE>

Arguments:
  <TITLE>

Options:
      --body <TEXT>

      --position <POSITION>
          [possible values: top-left, top-right, bottom-left, bottom-right]

      --sound <SOUND>
          [possible values: none, done, request]
```

## agent

### `handler agent`

```text
Control and inspect agent panes

Usage: handler agent [COMMAND]

Commands:
  list       List agents
  get        Show an agent
  read       Read agent terminal output
  send-keys  Send key presses to an agent
  prompt     Submit a prompt to an agent
  rename     Rename an agent
  focus      Focus an agent
  wait       Wait until an agent reaches one of the requested states
  attach     Attach directly to an agent terminal
  start      Start a supported interactive agent in an existing pane
  explain    Explain agent detection state
```

### `handler agent list`

```text
List agents

Usage: handler agent list [--format json|table]

Options:
      --format <FORMAT>  json (default) or table
```

### `handler agent get`

```text
Show an agent

Usage: handler agent get <target>

Arguments:
  <target>
```

### `handler agent read`

```text
Read agent terminal output

Usage: handler agent read <TARGET> [OPTIONS]

Arguments:
  <TARGET>

Options:
      --source <SOURCE>
          Terminal snapshot source (default: recent)

          [possible values: visible, recent, recent-unwrapped, detection]

      --lines <N>

      --format <FORMAT>
          [possible values: text, ansi]

      --ansi
```

### `handler agent send-keys`

```text
Send key presses to an agent

Usage: handler agent send-keys <TARGET> <KEY>...

Arguments:
  <TARGET>

  <KEY>...

Use esc as the canonical Escape key name; escape is also accepted.
```

### `handler agent prompt`

```text
Submit a prompt to an agent

Usage: handler agent prompt <TARGET> <TEXT> [OPTIONS]

Arguments:
  <TARGET>

  <TEXT>

Options:
      --wait
          Wait for the first matching state observed after submission

      --until <STATUS>
          State to match after --wait; repeat for more than one state

          [possible values: idle, working, blocked, done, unknown]

      --timeout <MS>
          Fail after this many milliseconds

If the agent is already blocked, submission is rejected with agent_blocked before any input is sent. When an accepted submission starts from another non-working state, --wait requires an observed working or blocked state within 5000ms; otherwise it returns agent_prompt_stalled. A caller timeout that expires first returns timeout. It then matches idle, done, or blocked by default, or any exact --until state. It does not track turns: if the agent is already working, that active turn's completion may match.
```

### `handler agent rename`

```text
Rename an agent

Usage: handler agent rename <TARGET> <NAME>|--clear

Arguments:
  <TARGET>

  [NAME]

Options:
      --clear
```

### `handler agent focus`

```text
Focus an agent

Usage: handler agent focus <target>

Arguments:
  <target>
```

### `handler agent wait`

```text
Wait until an agent reaches one of the requested states

Usage: handler agent wait <TARGET> [OPTIONS]

Arguments:
  <TARGET>

Options:
      --until <STATUS>
          State to match; repeat for more than one state

          [possible values: idle, working, blocked, done, unknown]

      --timeout <MS>
          Fail after this many milliseconds

Without --until, matches idle, done, or blocked. Use --until unknown explicitly when needed. Without --timeout, waits indefinitely.

       handler agent wait --children all|any [--parent <PANE_ID>] [--timeout <MS>]

  --children all  wait until no agent started from this pane with `agent start` is working
  --children any  wait until the next such agent stops working (returns at once if none is working)
  An agent started with a task counts as working until it starts and finishes that task.
```

### `handler agent attach`

```text
Attach directly to an agent terminal

Usage: handler agent attach <TARGET> [OPTIONS]

Arguments:
  <TARGET>

Options:
      --takeover
```

### `handler agent start`

```text
Start a supported interactive agent in an existing pane

Usage: handler agent start <NAME> --kind <KIND> --pane <ID> [OPTIONS] [-- [AGENT_ARG]...]

Arguments:
  <NAME>

  [AGENT_ARG]...

Options:
      --kind <KIND>
          Supported agent kind and canonical executable

          [possible values: pi, claude, codex, gemini, cursor, devin, agy, cline, omp, mastracode, opencode, copilot, kimi, kiro, droid, amp, grok, hermes, kilo, qodercli, qwen, letta, maki, muse]

      --pane <ID>
          Existing pane at an interactive shell prompt

      --timeout <MS>
          Wait for interactive readiness (default: 30000; max: 300000)

      --view <VIEW>
          Open as a Handler chat pane or run in the terminal (default: terminal; claude is always a chat)

          [possible values: chat, terminal]

The pane must be at its interactive shell prompt. Success means the expected agent was detected in the same terminal and is ready for input.

next: handler agent prompt <TARGET> <TEXT> --wait
```

### `handler agent explain`

```text
Explain agent detection state

Usage: handler agent explain [OPTIONS] [TARGET]

Arguments:
  [TARGET]

Options:
      --file <PATH>

      --agent <LABEL>

      --json

      --format <FORMAT>
          [possible values: text, json]

  -v, --verbose
```

## pane

### `handler pane`

```text
Control terminal panes

Usage: handler pane [COMMAND]

Commands:
  list                  List panes
  current               Show the current pane
  get                   Show a pane
  layout                Show pane layout information
  process-info          Show pane process information
  neighbor              Find a pane neighbor
  edges                 Show pane edge information
  focus                 Focus a neighboring pane
  resize                Resize a pane split
  zoom                  Toggle or set pane zoom
  read                  Read pane terminal output
  rename                Rename a pane
  input                 Set pane input routing
  split                 Split a pane
  swap                  Swap panes
  move                  Move a pane
  close                 Close a pane
  send-text             Send literal text to a pane
  send-keys             Send key presses to a pane
  wait-output           Wait for matching pane output
  run                   Run a command in a pane
  report-agent          Report pane agent lifecycle state
  report-agent-session  Report pane agent session identity
  release-agent         Release pane agent lifecycle authority
  report-metadata       Report display-only pane metadata
```

### `handler pane list`

```text
List panes

Usage: handler pane list [OPTIONS]

Options:
      --workspace <WORKSPACE_ID>
      --format <FORMAT>  json (default) or table
```

### `handler pane current`

```text
Show the current pane

Usage: handler pane current [OPTIONS]

Options:
      --pane <ID>

      --current
```

### `handler pane get`

```text
Show a pane

Usage: handler pane get <pane_id>

Arguments:
  <pane_id>
```

### `handler pane layout`

```text
Show pane layout information

Usage: handler pane layout [OPTIONS]

Options:
      --pane <ID>

      --current
```

### `handler pane process-info`

```text
Show pane process information

Usage: handler pane process-info [OPTIONS]

Options:
      --pane <ID>

      --current
```

### `handler pane neighbor`

```text
Find a pane neighbor

Usage: handler pane neighbor [OPTIONS] --direction <DIRECTION>

Options:
      --direction <DIRECTION>
          [possible values: left, right, up, down]

      --pane <ID>

      --current
```

### `handler pane edges`

```text
Show pane edge information

Usage: handler pane edges [OPTIONS]

Options:
      --pane <ID>

      --current
```

### `handler pane focus`

```text
Focus a neighboring pane

Usage: handler pane focus [OPTIONS] --direction <DIRECTION>

Options:
      --direction <DIRECTION>
          [possible values: left, right, up, down]

      --pane <ID>

      --current
```

### `handler pane resize`

```text
Resize a pane split

Usage: handler pane resize [OPTIONS] --direction <DIRECTION>

Options:
      --direction <DIRECTION>
          [possible values: left, right, up, down]

      --amount <FLOAT>

      --pane <ID>

      --current
```

### `handler pane zoom`

```text
Toggle or set pane zoom

Usage: handler pane zoom [OPTIONS] [PANE_ID]

Arguments:
  [PANE_ID]

Options:
      --pane <ID>

      --current

      --toggle

      --on

      --off
```

### `handler pane read`

```text
Read pane terminal output

Usage: handler pane read [OPTIONS] <PANE_ID>

Arguments:
  <PANE_ID>

Options:
      --source <SOURCE>
          Terminal snapshot source (default: recent)

          [possible values: visible, recent, recent-unwrapped, detection]

      --lines <N>

      --format <FORMAT>
          [possible values: text, ansi]

      --ansi

      --raw
```

### `handler pane rename`

```text
Rename a pane

Usage: handler pane rename [OPTIONS] <PANE_ID> [LABEL]...

Arguments:
  <PANE_ID>

  [LABEL]...

Options:
      --clear
```

### `handler pane input`

```text
Set pane input routing

Usage: handler pane input [OPTIONS] --right-click <TARGET> [PANE_ID]

Arguments:
  [PANE_ID]

Options:
      --pane <ID>

      --current

      --right-click <TARGET>
          [possible values: handler, pane]
```

### `handler pane split`

```text
Split a pane

Usage: handler pane split [OPTIONS] [PANE_ID]

Arguments:
  [PANE_ID]

Options:
      --pane <ID>

      --current

      --direction <DIRECTION>
          [possible values: right, down]

      --ratio <FLOAT>

      --cwd <PATH>

      --env <KEY=VALUE>
          Set an environment variable for the launched process

      --right-click <TARGET>
          [possible values: handler, pane]

      --focus

      --no-focus
```

### `handler pane swap`

```text
Swap panes

Usage: handler pane swap [OPTIONS]

Options:
      --direction <DIRECTION>
          [possible values: left, right, up, down]

      --pane <ID>

      --current

      --source-pane <ID>

      --target-pane <ID>
```

### `handler pane move`

```text
Move a pane

Usage: handler pane move [OPTIONS] <PANE_ID>

Arguments:
  <PANE_ID>

Options:
      --tab <TAB_ID>

      --split <DIRECTION>
          [possible values: right, down]

      --target-pane <ID>

      --ratio <FLOAT>

      --new-tab

      --workspace <ID>

      --new-workspace

      --label <TEXT>

      --tab-label <TEXT>

      --focus

      --no-focus
```

### `handler pane close`

```text
Close a pane

Usage: handler pane close <pane_id>

Arguments:
  <pane_id>
```

### `handler pane send-text`

```text
Send literal text to a pane

Usage: handler pane send-text <PANE_ID> <TEXT>

Arguments:
  <PANE_ID>

  <TEXT>

next: handler pane run <PANE_ID> <COMMAND> sends text and Enter in one call
```

### `handler pane send-keys`

```text
Send key presses to a pane

Usage: handler pane send-keys <PANE_ID> <KEY>...

Arguments:
  <PANE_ID>

  <KEY>...

Use esc as the canonical Escape key name; escape is also accepted.
```

### `handler pane wait-output`

```text
Wait for matching pane output

Usage: handler pane wait-output [OPTIONS] <--match <TEXT>|--regex <PATTERN>> <PANE_ID>

Arguments:
  <PANE_ID>

Options:
      --match <TEXT>
          Match a literal substring

      --regex <PATTERN>
          Match a Rust regular expression

      --source <SOURCE>
          Terminal snapshot source (default: recent)

          [possible values: visible, recent, recent-unwrapped]

      --lines <N>
          Restrict the searched snapshot to N lines

      --timeout <MS>
          Fail after this many milliseconds

      --raw
          Keep ANSI escape sequences while matching

The selected snapshot is searched immediately, including existing output, then polled. Without --timeout, this waits indefinitely.
```

### `handler pane run`

```text
Run a command in a pane

Usage: handler pane run <PANE_ID> <COMMAND>...

Arguments:
  <PANE_ID>

  <COMMAND>...
```

### `handler pane report-agent`

```text
Report pane agent lifecycle state

Usage: handler pane report-agent [OPTIONS] --source <ID> --agent <LABEL> --state <STATUS> <PANE_ID> [-- [RESUME_ARG]...]

Arguments:
  <PANE_ID>

  [RESUME_ARG]...
          Command that resumes this session after a Handler restart; starts with a plain command name

Options:
      --source <ID>

      --agent <LABEL>

      --state <STATUS>
          [possible values: idle, working, blocked, unknown]

      --message <TEXT>

      --seq <N>

      --agent-session-id <ID>

      --agent-session-path <PATH>
```

### `handler pane report-agent-session`

```text
Report pane agent session identity

Usage: handler pane report-agent-session [OPTIONS] --source <ID> --agent <LABEL> <PANE_ID> [-- [RESUME_ARG]...]

Arguments:
  <PANE_ID>

  [RESUME_ARG]...
          Command that resumes this session after a Handler restart; starts with a plain command name

Options:
      --source <ID>

      --agent <LABEL>

      --seq <N>

      --agent-session-id <ID>

      --agent-session-path <PATH>

      --session-start-source <SOURCE>
```

### `handler pane release-agent`

```text
Release pane agent lifecycle authority

Usage: handler pane release-agent [OPTIONS] --source <ID> --agent <LABEL> <PANE_ID>

Arguments:
  <PANE_ID>

Options:
      --source <ID>

      --agent <LABEL>

      --seq <N>
```

### `handler pane report-metadata`

```text
Report display-only pane metadata

Usage: handler pane report-metadata [OPTIONS] --source <ID> <PANE_ID>

Arguments:
  <PANE_ID>

Options:
      --source <ID>

      --agent <LABEL>

      --applies-to-source <ID>

      --title <TEXT>

      --clear-title

      --display-agent <TEXT>

      --clear-display-agent

      --state-label <STATUS=TEXT>

      --clear-state-labels

      --token <NAME=VALUE>

      --clear-token <NAME>

      --seq <N>

      --ttl-ms <N>
```

## terminal

### `handler terminal`

```text
Attach to or observe raw terminal streams

Usage: handler terminal [COMMAND]

Commands:
  attach   Attach directly to a terminal stream
  session  Work with terminal sessions
  title    Manage the outer terminal title
```

### `handler terminal attach`

```text
Attach directly to a terminal stream

Usage: handler terminal attach [OPTIONS] <TERMINAL_ID>

Arguments:
  <TERMINAL_ID>

Options:
      --takeover
```

### `handler terminal session`

```text
Work with terminal sessions

Usage: handler terminal session [COMMAND]

Commands:
  control  Control a terminal stream
  observe  Observe a terminal stream
```

### `handler terminal session control`

```text
Control a terminal stream

Usage: handler terminal session control [OPTIONS] <TARGET>

Arguments:
  <TARGET>

Options:
      --takeover

      --cols <N>

      --rows <N>
```

### `handler terminal session observe`

```text
Observe a terminal stream

Usage: handler terminal session observe [OPTIONS] <TARGET>

Arguments:
  <TARGET>

Options:
      --cols <N>

      --rows <N>
```

### `handler terminal title`

```text
Manage the outer terminal title

Usage: handler terminal title [COMMAND]

Commands:
  set    Set the outer terminal title
  clear  Clear the outer terminal title
```

### `handler terminal title set`

```text
Set the outer terminal title

Usage: handler terminal title set <TITLE>

Arguments:
  <TITLE>
```

### `handler terminal title clear`

```text
Clear the outer terminal title

Usage: handler terminal title clear
```

## session

### `handler session`

```text
Manage named persistent sessions

Usage: handler session [COMMAND]

Commands:
  list    List sessions
  attach  Attach to a session
  stop    Stop a session
  delete  Delete a stopped session
```

### `handler session list`

```text
List sessions

Usage: handler session list [OPTIONS]

Options:
      --json
```

### `handler session attach`

```text
Attach to a session

Usage: handler session attach <NAME>

Arguments:
  <NAME>
```

### `handler session stop`

```text
Stop a session

Usage: handler session stop [OPTIONS] <NAME>

Arguments:
  <NAME>

Options:
      --json
```

### `handler session delete`

```text
Delete a stopped session

Usage: handler session delete [OPTIONS] <NAME>

Arguments:
  <NAME>

Options:
      --json
```

## integration

### `handler integration`

```text
Manage built-in agent integrations

Usage: handler integration [COMMAND]

Commands:
  install    Install an integration
  uninstall  Uninstall an integration
  status     Show integration status
```

### `handler integration install`

```text
Install an integration

Usage: handler integration install <TARGET>

Arguments:
  <TARGET>
          [possible values: pi, omp, claude, codex, copilot, devin, droid, kimi, opencode, kilo, hermes, qodercli, qwen, cursor, mastracode, antigravity-cli, grok, letta]
```

### `handler integration uninstall`

```text
Uninstall an integration

Usage: handler integration uninstall <TARGET>

Arguments:
  <TARGET>
          [possible values: pi, omp, claude, codex, copilot, devin, droid, kimi, opencode, kilo, hermes, qodercli, qwen, cursor, mastracode, antigravity-cli, grok, letta]
```

### `handler integration status`

```text
Show integration status

Usage: handler integration status [OPTIONS]

Options:
      --outdated-only
```

## plugin

### `handler plugin`

```text
Install and run workflow plugins

Usage: handler plugin [COMMAND]

Commands:
  install     Install a plugin from GitHub
  uninstall   Uninstall a plugin
  update      Update GitHub-installed plugins
  new         Create a plugin folder with a working example
  check       Check a plugin folder before linking it
  link        Link a local plugin
  unlink      Unlink a local plugin
  enable      Enable a plugin
  disable     Disable a plugin
  list        List installed plugins
  config-dir  Print a plugin config directory
  settings    Print a plugin's setting values
  action      List or invoke plugin actions
  log         Inspect plugin command logs [alias: logs]
  pane        Manage plugin-owned panes
```

### `handler plugin install`

```text
Install a plugin from GitHub

Usage: handler plugin install [OPTIONS] <OWNER/REPO[/SUBDIR]>

Arguments:
  <OWNER/REPO[/SUBDIR]>

Options:
      --ref <REF>

  -y, --yes
```

### `handler plugin uninstall`

```text
Uninstall a plugin

Usage: handler plugin uninstall <PLUGIN>

Arguments:
  <PLUGIN>
```

### `handler plugin update`

```text
Update GitHub-installed plugins

Usage: handler plugin update [OPTIONS] [PLUGIN]...

Arguments:
  [PLUGIN]...

Options:
  -y, --yes
```

### `handler plugin new`

```text
Create a plugin folder with a working example

Usage: handler plugin new [OPTIONS] <PLUGIN_ID> [FOLDER]

Arguments:
  <PLUGIN_ID>
  [FOLDER]     Defaults to a folder named after the plugin id

Options:
      --kind <KIND>  [default: screen] [possible values: screen, theme, game, command, wrap]
```

### `handler plugin check`

```text
Check a plugin folder before linking it

Usage: handler plugin check <FOLDER>

Arguments:
  <FOLDER>
```

### `handler plugin settings`

```text
Print a plugin's setting values

Usage: handler plugin settings <PLUGIN_ID>

Arguments:
  <PLUGIN_ID>
```

### `handler plugin link`

```text
Link a local plugin

Usage: handler plugin link [OPTIONS] <PATH>

Arguments:
  <PATH>

Options:
      --disabled

      --enabled
```

### `handler plugin unlink`

```text
Unlink a local plugin

Usage: handler plugin unlink <PLUGIN_ID>

Arguments:
  <PLUGIN_ID>
```

### `handler plugin enable`

```text
Enable a plugin

Usage: handler plugin enable <PLUGIN_ID>

Arguments:
  <PLUGIN_ID>
```

### `handler plugin disable`

```text
Disable a plugin

Usage: handler plugin disable <PLUGIN_ID>

Arguments:
  <PLUGIN_ID>
```

### `handler plugin list`

```text
List installed plugins

Usage: handler plugin list [OPTIONS]

Options:
      --plugin <ID>

      --json
```

### `handler plugin config-dir`

```text
Print a plugin config directory

Usage: handler plugin config-dir <PLUGIN_ID>

Arguments:
  <PLUGIN_ID>
```

### `handler plugin action`

```text
List or invoke plugin actions

Usage: handler plugin action [COMMAND]

Commands:
  list    List plugin actions
  invoke  Invoke a plugin action
```

### `handler plugin action list`

```text
List plugin actions

Usage: handler plugin action list [OPTIONS]

Options:
      --plugin <ID>
```

### `handler plugin action invoke`

```text
Invoke a plugin action

Usage: handler plugin action invoke [OPTIONS] <ACTION_ID>

Arguments:
  <ACTION_ID>

Options:
      --plugin <ID>
```

### `handler plugin log`

```text
Inspect plugin command logs

Usage: handler plugin log [COMMAND]

Commands:
  list  List plugin command logs
```

### `handler plugin log list`

```text
List plugin command logs

Usage: handler plugin log list [OPTIONS]

Options:
      --plugin <ID>

      --limit <N>
```

### `handler plugin pane`

```text
Manage plugin-owned panes

Usage: handler plugin pane [COMMAND]

Commands:
  open   Open a plugin pane
  focus  Focus a plugin pane
  close  Close a plugin pane
```

### `handler plugin pane open`

```text
Open a plugin pane

Usage: handler plugin pane open [OPTIONS]

Options:
      --plugin <ID>

      --entrypoint <ID>

      --placement <PLACEMENT>
          [possible values: overlay, split, tab, zoomed]

      --workspace <ID>

      --target-pane <PANE>

      --direction <DIRECTION>
          [possible values: right, down]

      --cwd <PATH>

      --env <KEY=VALUE>
          Set an environment variable for the launched process

      --focus

      --no-focus
```

### `handler plugin pane focus`

```text
Focus a plugin pane

Usage: handler plugin pane focus <PANE_ID>

Arguments:
  <PANE_ID>
```

### `handler plugin pane close`

```text
Close a plugin pane

Usage: handler plugin pane close <PANE_ID>

Arguments:
  <PANE_ID>
```

## app

### `handler app shot`

```text
Save the current handler window as a PNG

Usage: handler app shot [FILE.png]

Arguments:
  [FILE.png]  where to save (default: handler-shot.png in the current folder)
```

## browser

### `handler browser`

```text
Open a web page for a tool inside Handler

Usage: handler browser [COMMAND]

Commands:
  open  Open a page and wait until it is finished or closed
```

### `handler browser open`

```text
Open a page and wait until it is finished or closed

Usage: handler browser open [OPTIONS] --tool <NAME> --reason <TEXT> <URL>

Arguments:
  <URL>

Options:
      --tool <NAME>
          Tool that opens the page; each tool keeps its own login

      --reason <TEXT>
          Shown as the title

      --until-url <PREFIX>
          Finish when the address starts with PREFIX

      --until-visible <SELECTOR>
          Finish when a matching element is visible

      --until-cookie <NAME>
          Finish when a cookie with this name exists in --domain

      --domain <DOMAIN>
          Cookies of this domain may be read (repeatable)

      --origin <ORIGIN>
          localStorage of this origin may be read (repeatable, inside --domain)

      --save <FILE>
          Save cookies and localStorage as a Playwright storage state file (mode 0600)

      --timeout <SECONDS>
          [default: 300]

Exit codes:
  0  finished (or closed, when no --until option was given)
  3  closed before it finished
  4  continue in the default browser
  5  timed out
  6  Handler is not running or has no window
```

## import

### `handler import`

```text
Bring over what you used in another app

Usage: handler import [COMMAND]

Commands:
  herdr  Choose settings, shortcuts, workspaces and plugins to bring over from herdr
```

### `handler import herdr`

```text
Choose settings, shortcuts, workspaces and plugins to bring over from herdr

Usage: handler import herdr [OPTIONS]

Options:
      --from <DIR>      Read this herdr config folder instead of the default one
      --pick <NUMBERS>  Import only these numbers of the list, such as 1,3
      --all             Import everything in the list
      --no-agents       Open agent panes as plain terminals
      --dry-run         Print the list and import nothing

herdr's files and running sessions are only read.
```

## phone

### `handler phone`

```text
Let the herdr phone app use Handler over ssh

Usage: handler phone <COMMAND>

Commands:
  on       Add the command herdr-core, which the app runs on this computer
  off      Remove it
  status   Show whether it is on
  connect  Answer the app on standard input and output
```
