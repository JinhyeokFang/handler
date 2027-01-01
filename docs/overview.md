# Overview of the code

This page is a short tour for people who want to change Handler. [architecture.md](architecture.md) and [internals.md](internals.md) go into detail, in Korean.

## Processes

Handler is one daemon and the clients that connect to it.

| Process | Code | What it does |
|---|---|---|
| Daemon | `packages/daemon` | Holds the workspaces, tabs, and panes, keeps a copy of every terminal screen, and answers requests on two sockets |
| Holder | `packages/daemon/src/holder` | Starts the shells and `claude` processes of the panes and keeps them. They survive when the daemon is replaced by a new version |
| Window | `packages/app` | The Electron app. It draws what the daemon reports and sends back what you type |
| Command | `packages/cli` | The `handler` command. It sends one request to the daemon and prints the answer |
| Terminal screen | `packages/tui` | The full-screen view inside a terminal, used over ssh and with `handler --tui` |

The window starts the daemon if it isn’t running. Closing the window leaves the daemon, the holder, and everything in the panes running.

A window that connects gets the current screen of each pane instead of a replay of old output. The daemon draws every terminal in a headless xterm, and that same copy is used by `handler pane read` and by the code that detects what an agent is doing.

## Sockets

Both sockets are in the config folder, `~/.config/handler` unless `HANDLER_CONFIG_DIR` says otherwise. A named session (`HANDLER_SESSION`) has its own pair in `sessions/<name>`, and `HANDLER_SOCKET_PATH` moves the first one. `packages/shared/src/paths.ts` has the exact rules. Only your account can open them. On Windows they are named pipes.

| Socket | Connection | Used by |
|---|---|---|
| `handler.sock` | One request and one answer, then it closes. `events.subscribe` keeps it open | The `handler` command, scripts, hooks, plugins |
| `handler-client.sock` | Stays open for many requests, and carries all events and pane output | The window and the terminal screen |

Every message is one line of JSON.

```text
request  {"id":"1","method":"session.snapshot","params":{}}
answer   {"id":"1","result":{"type":"session_snapshot","snapshot":{...}}}
error    {"id":"2","error":{"code":"pane_not_found","message":"pane w9:p9 not found"}}
event    {"event":"pane_created","data":{"type":"pane_created","pane":{...}}}
```

Methods are registered in `packages/daemon/src/methods`, with `index.ts` collecting them. `handler api schema` prints the schema.

Some methods, marked `windowOnly`, answer only the app window. [SECURITY.md](../SECURITY.md#what-handler-protects-and-what-it-doesnt) explains what that protects.

## IDs

A workspace is `w1`, a tab in it is `w1:t1`, and a pane is `w1:p1`. Numbers are never used again after something is closed. They are written in a 32-character alphabet, so the tenth is `A`.

## Panes

A pane is one of three kinds.

- **Terminal**: a shell in a pty. `packages/daemon/src/terminal.ts` runs it, and `packages/app/src/renderer/panes/terminal.ts` draws it with xterm.js.
- **Agent**: a conversation. Claude runs through the Claude Agent SDK in `packages/daemon/src/agent/runtime`. Other agents are in `packages/daemon/src/agent/providers`. The window draws both with `packages/app/src/renderer/panes/agent`.
- **Plugin**: a screen that a plugin draws.

## Folders

```text
packages/
  shared/            protocol types, settings, paths, socket client, translations
  daemon/
    src/state.ts     the model of workspaces, tabs, and panes, without any process
    src/daemon.ts    changes the model, starts panes, sends events
    src/server.ts    the two sockets
    src/methods/     the methods clients call
    src/agent/       detection of agents, Claude panes, other agents
    src/holder/      the process that keeps pane programs
    src/plugins/     installing and running plugins
    src/ext/         files, git, and conversation records for the window
    src/search/      the search index
    src/windows/, src/linux/
    shell/           shell setup and commands available inside panes
  tui/               the screen inside a terminal
  cli/               the handler command, its help text, and the default settings
  app/
    src/main/        the Electron main process
    src/preload/     the bridge between the main process and the screens
    src/renderer/    the screens
scripts/             packaging, installing, checks, and screen tests
.github/checks/      what the release workflow runs on Windows and Linux
```

## Where to start for a change

| You want to change | Look at |
|---|---|
| A `handler` command | `packages/cli/src`, and `packages/cli/assets/help.json` for its help |
| A setting | `packages/shared/src/config.ts` and `packages/cli/assets/default-config.toml` |
| A shortcut | `packages/app/src/renderer/keys.ts` and `actions.ts` |
| Text on the screen | `packages/shared/src/locales` |
| The settings screen | `packages/app/src/renderer/settings` |
| The side panel | `packages/app/src/renderer/side` |
| The dashboard | `packages/app/src/renderer/dashboard-*.ts` |
| How a Claude conversation runs | `packages/daemon/src/agent/runtime/session.ts` |
| What plugins can do | `packages/daemon/src/plugins`, `packages/app/src/renderer/plugin-host.ts`, and [plugins.md](plugins.md) |
| Installing and updating the app | `packages/app/src/main/setup.ts`, `updates.ts`, and `handoff.ts` |
