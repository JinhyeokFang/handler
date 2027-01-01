# Handler

English · [한국어](README.ko.md)

[![CI](https://github.com/jinhyeokfang/handler/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/jinhyeokfang/handler/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/jinhyeokfang/handler)](https://github.com/jinhyeokfang/handler/releases/latest)
[![License](https://img.shields.io/github/license/jinhyeokfang/handler)](LICENSE)

Handler is an app for macOS, Windows, and Linux for running many terminals and Claude Code sessions in one window. Split the window into workspaces, tabs, and panes, and see at a glance which conversations are working and which are waiting for you.

## Make it yours

**Handler is made to be taken apart.** Plugins can add to any part of it, replace almost any part of it, or turn the whole window into something else. Everything below is a plugin from this repository. None of them needed a change to Handler. The adventure, the 3D world, the desk, and the themes need Handler 0.2.0 or newer.

<table>
<tr>
<td width="50%" valign="top"><a href="examples/plugins/pixel-quest"><img src="examples/images/en/pixel-quest.png" alt="Another app entirely"></a><br><b>Another app entirely</b><br>A theme that turns Handler into a pixel-art adventure, with its own pictures, letters, and sounds.</td>
<td width="50%" valign="top"><a href="examples/plugins/block-world"><img src="examples/images/en/block-world.png" alt="A 3D world in a pane"></a><br><b>A 3D world in a pane</b><br>Walk, dig, and build with blocks. A live terminal stands in the world, and you can type in it.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="examples/plugins/desk-layout"><img src="examples/images/en/desk-layout.png" alt="A different window"></a><br><b>A different window</b><br>No sidebar, no tabs: one pane in the middle of a desk, and the others around it as live miniatures.</td>
<td width="50%" valign="top"><a href="examples/plugins/color-lab"><img src="examples/images/en/color-lab.png" alt="A screen of its own"></a><br><b>A screen of its own</b><br>Ten shades from one color, with contrast checked and CSS ready to copy.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="examples/plugins/slides"><img src="examples/images/en/slides.png" alt="A new kind of tab"></a><br><b>A new kind of tab</b><br>Present a Markdown file with <code>handler slides talk.md</code>.</td>
<td width="50%" valign="top"><a href="examples/plugins/test-on-save"><img src="examples/images/en/test-on-save.png" alt="Work in the background"></a><br><b>Work in the background</b><br>Runs your tests on every save, even with no window open. The window shows when they break.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="examples/plugins/todo-comments"><img src="examples/images/en/todo-comments.png" alt="Next to your terminal"></a><br><b>Next to your terminal</b><br>Every TODO and FIXME in the repository. One click opens the line.</td>
<td width="50%" valign="top"><a href="examples/plugins/branch-sweeper"><img src="examples/images/en/branch-sweeper.png" alt="A shortcut and a popup"></a><br><b>A shortcut and a popup</b><br>Finds merged git branches, deletes them together, and can bring them back.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="examples/plugins/paper"><img src="examples/images/en/paper.png" alt="Ink on paper"></a><br><b>Ink on paper</b><br>A light theme: one file, one picture, no code.</td>
<td width="50%" valign="top"><a href="examples/plugins/deep-sea"><img src="examples/images/en/deep-sea.png" alt="Your own colors"></a><br><b>Your own colors</b><br>A theme: one small file, and a picture of waves that roll under the sidebar. No code.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="examples/plugins/focus-timer"><img src="examples/images/en/focus-timer.png" alt="The tab bar"></a><br><b>The tab bar</b><br>A focus timer in about 50 lines.</td>
<td width="50%" valign="top"><a href="examples/plugins/snake"><img src="examples/images/en/snake.png" alt="A terminal game"></a><br><b>A terminal game</b><br>Snake in a popup. It also works over ssh.</td>
</tr>
</table>

What a plugin can change:

- **The interface.** Add screens, dashboard sections, side panels, tabs, popups, search groups, menu items, and settings. Wrap or replace any named piece, from a workspace in the sidebar to a single message. The one exception is the approval window: you can add to it, but not change it.
- **The whole window.** Rearrange it, recolor it, reword it, and put terminals wherever you like, even on a 3D surface.
- **What happens.** Step in when someone sends a message, presses a key, opens a pane, or gets a notification, and change it or stop it.
- **What runs.** Add `handler` commands, react to events, and keep working in the background with no window open.

You write plain JavaScript and CSS, and commands in any language. There’s nothing to compile: save the file, and Handler reloads the plugin in about half a second. If a plugin breaks the window, one shortcut turns all of them off. That shortcut, replacing and rearranging parts, stepping in, and `--kind` are new in 0.2.0.

```sh
handler plugin new my.idea ~/my-idea --kind screen
handler plugin link ~/my-idea
```

**[Build your first plugin in 5 min →](docs/plugin-guide.md#your-first-plugin)** · [Full guide](docs/plugin-guide.md) · [All examples](examples/README.md) · [Reference](docs/plugins.md)

## What Handler does

![A Claude conversation with its changed files next to it](docs/images/window.png)

- **Keeps running when you close the window.** A background daemon owns the programs in your panes. Quit the app, reopen it, or update it, and your work carries on.
- **Shows Claude conversations in a real interface.** Read answers, approve requests, and go through to-dos and changed files by clicking.
- **Collects the conversations that need you.** They appear in the dashboard, the sidebar, notifications, and a badge on the Dock or taskbar.
- **Gives other agents the same interface.** Choose from 23 more agents, including Codex, Gemini, Cursor, Copilot, and OpenCode. Install and sign in to each one yourself. Only Claude has been tested with the real program; the others were tested against fake servers that follow their published protocols.
- **Works from the command line.** Anything you do in the app is also available through the `handler` command and a socket API, so scripts and Claude itself can create panes and send messages.
- **Grows with plugins.** Plugins add screens, commands, shortcuts, and settings. herdr plugins work too.

## Contents

- [Make it yours](#make-it-yours)
- [What Handler does](#what-handler-does)
- [How it relates to herdr](#how-it-relates-to-herdr)
- [Requirements](#requirements)
- [Install](#install)
- [Build from source](#build-from-source)
- [First launch](#first-launch)
- [Using other agents](#using-other-agents)
- [The Claude Agent SDK](#the-claude-agent-sdk)
- [Running on a server](#running-on-a-server)
- [Language](#language)
- [Commands](#commands)
- [Settings](#settings)
- [Permissions](#permissions)
- [Plugins](#plugins)
- [Documentation](#documentation)
- [Getting help](#getting-help)
- [Contributing](#contributing)
- [License](#license)

## How it relates to herdr

[herdr](https://github.com/herdrdev/herdr) is an agent manager that runs inside a terminal. Handler is a separate project based on herdr 0.9.5: its daemon, commands, key bindings, and plugin system were written by following herdr’s source. The herdr team doesn’t make or endorse it.

Workspaces, tabs, panes, commands, the socket API, the config file format, and shortcuts follow herdr. The interface is an app window instead of terminal text. The two programs use separate config folders and daemons, so you can keep both installed.

If you used herdr on this computer, Handler offers to bring over your settings, shortcuts, workspaces, agent conversations, and plugins the first time it opens. You can also do this later from General in Settings, or with `handler import herdr`. Your herdr files are only read.

## Requirements

| What | Why |
|---|---|
| macOS, Windows 10 or later, or Linux | Runs on x64 and arm64. Linux needs glibc 2.28 or newer. On a server without a screen, Handler runs without a window ([Running on a server](#running-on-a-server)) |
| Node.js 24 or later, with npm | Only needed to build from source. The installed app runs without Node |
| The `claude` command from [Claude Code](https://code.claude.com/docs), 2.1.327 or later | Claude panes use it to open conversations. Set up an API key or a cloud provider first ([Signing in to Claude](#signing-in-to-claude)) |
| git | Used to get the source, show changed files, and manage worktrees. On macOS install it with `xcode-select --install`, on Windows with [Git for Windows](https://git-scm.com/downloads/win), and on Linux from your distribution |

The `showside` command and the side panel’s list of shown files use `python3`, which comes with git on macOS. `gh` is used to show pull requests. The app runs without either of them.

## Install

Get a file from the [releases page](https://github.com/jinhyeokfang/handler/releases). Everything except the deb installs for your account only, without administrator rights.

| System | File | How |
|---|---|---|
| macOS | `Handler-<version>-mac-arm64.dmg`, or `-x64.dmg` for Intel | Open it and drag Handler to Applications |
| Windows | `Handler-<version>-windows-x64.exe`, or `-arm64.exe` for Arm | Run it. To use Handler without installing, unpack the zip into any folder. The zip has no `handler` command, no Start menu entry, and no updates from inside the app |
| Linux | `Handler-<version>-linux-x64.AppImage`, or `-arm64.AppImage` for Arm | Run `chmod +x` on it, then run it. The first run copies Handler to `~/.local/share/handler-app` and adds it to your app menu |
| Debian, Ubuntu | `Handler-<version>-linux-x64.deb`, or `-arm64.deb` for Arm | `sudo apt install ./Handler-<version>-linux-x64.deb` |

The files aren’t signed with an Apple or Microsoft certificate, so your system warns you the first time. Check that the file matches `SHA256SUMS` in the release first.

- macOS: close the message, open System Settings → Privacy & Security, and choose Open Anyway.
- Windows: in “Windows protected your PC,” choose More info, then Run anyway.

On Windows and with the deb, the `handler` command works in terminals you open after installing. The AppImage links it in `~/.local/bin`, which also works in terminals you open afterwards. If that folder isn’t in `PATH`, it adds one line to your shell’s startup files, such as `~/.bashrc`, and `--remove` takes the line out. On macOS it is inside the app, so link it once; `~/.local/bin` has to be in `PATH` here too: `mkdir -p ~/.local/bin && ln -s /Applications/Handler.app/Contents/Resources/bin/handler ~/.local/bin/handler`

On distributions that block user namespaces, such as Ubuntu 24.04, an app installed from the AppImage runs without the Chromium sandbox. Install the deb to keep the sandbox on.

### Updating

Handler doesn’t look for new versions until you give it an address. To get them from this repository, add this to `~/.config/handler/config.toml`, run `handler server reload-config`, and choose “Check for Updates” in the menu. If the file already has an `[update]` section, add only the `releases` line to it. After that it also checks by itself every six hours.

```toml
[update]
releases = "https://api.github.com/repos/jinhyeokfang/handler/releases"
```

You can also download a new version and install it over the old one, then open it. To update the deb, install the new one with the same command. Open windows and panes carry on in the new version.

### Uninstalling

Move the app to the Trash on macOS, or remove it from Installed apps in Settings on Windows. Run the AppImage with `--remove`, or run `sudo apt remove handler` for the deb, which also ends Handler and the programs in its panes. Your settings and conversations stay in `~/.config/handler` and `~/.claude`.

## Build from source

```sh
git clone https://github.com/jinhyeokfang/handler.git
cd handler
npm ci
npm run signing
npm run install:app
```

- `npm run signing` creates a signing certificate for this Mac only. You need it once. The app runs without it, but macOS asks for permissions again each time you install a new version.
- `npm run install:app` packages the app, checks its screens in a test window, puts it in `~/Applications/Handler.app`, and opens it. To skip the test window, run `bash scripts/install-app.sh --no-smoke`.
- To update, run `git pull` and `npm ci`, then `npm run install:app` again. Open windows stay open and move to the new version.

`npm run signing` and `npm run install:app` are for macOS only. On Windows and Linux, run `npm ci` and then `node scripts/package-desktop.mjs`, which puts the installers in `dist`. On Linux this needs `dpkg-deb` and `mksquashfs`.

## First launch

1. Choose a language, the agent to use, a theme, and agent integrations on the welcome screen, then click “Get Started.” You can change all of them later in Settings.
2. Handler opens with a shell. To start a workspace in a folder, click + (New workspace) next to “Workspaces” in the sidebar on the left, choose “Give Claude a task…,” and select the folder. To change the folder of an existing workspace, right-click its name and choose “Change workspace folder….”
3. Press `Cmd+T` (`Ctrl+B`, then `C` on Windows and Linux) to open a tab, and choose a terminal, Claude, or another agent. Typing `claude` in a terminal pane also turns that pane into a Claude conversation.
4. The first time you open a Claude conversation, click “Download the Agent SDK” in the pane. See [The Claude Agent SDK](#the-claude-agent-sdk).
5. The first time you open a folder, Claude asks whether you trust it.
6. Press `Cmd+,` (`Ctrl+,` on Windows and Linux) to open Settings, where you can edit Claude settings, instructions, MCP servers, shortcuts, and plugins.

Shortcuts you’ll use often:

| macOS | Windows, Linux | Action |
|---|---|---|
| `Cmd+T` | `Ctrl+B`, then `C` | New tab |
| `Cmd+Shift+T` | `Ctrl+Shift+T` | Reopen a closed tab |
| `Cmd+1`–`9` | `Alt+1`–`9` | Go to the workspace at that position |
| `Cmd+0` | `Alt+0` | Dashboard |
| `Shift` twice | `Shift` twice | Search |
| `Cmd+Shift+J` | `Ctrl+Shift+J` | Go to the next pane waiting for an answer |
| `Cmd+C`, `Cmd+V` | `Ctrl+Shift+C`, `Ctrl+Shift+V` in a terminal | Copy, paste |
| `Ctrl+B`, then `V` or `-` | Same | Split the pane right or down |
| `Ctrl+B`, then `Y` | Same | Show or hide the side panel |
| `Ctrl+B`, then `?` | Same | Show all shortcuts |

In a terminal on Windows, `Ctrl+V` also pastes, and `Ctrl+C` copies while text is selected. Conversations and editors use `Ctrl+C`, `Ctrl+V`, `Ctrl+Z`, `Ctrl+F`, and `Ctrl+Enter`.

## Using other agents

Choose the agent that new panes and tasks open with on the welcome screen or in Settings. A workspace can use a different one. Every agent opens in the same conversation view, and Handler hides the buttons for features an agent doesn’t have.

| Feature | Claude | Codex | Gemini | OpenCode | Cursor | Copilot |
|---|---|---|---|---|---|---|
| Deny and say why | Yes | Yes | Yes | Yes | Yes | Yes |
| Plan mode | Yes | Yes | Yes | Yes | — | — |
| Questions | Yes | Yes | No | Yes | — | — |
| Choose a model | Yes | Yes | Yes | Yes | — | — |
| Choose effort | Yes | Yes | No | Yes | — | — |
| Attach images | Yes | Yes | Yes | Yes | — | — |
| See and turn MCP servers on or off | Yes | Yes | No | No | No | No |
| Subagents | Yes | Yes | No | Yes | — | — |
| Background tasks | Yes | Yes | No | No | — | — |
| Reopen a conversation | Yes | Yes | Yes | Yes | — | — |
| Duplicate a conversation | Yes | Yes | No | Yes | — | — |
| Rewind, or edit and resend | Yes | Yes | No | No | No | No |
| Compact | Yes | Yes | No | Yes | — | — |
| Usage limits | Yes | Yes | No | No | No | No |
| Edit instruction files | Yes | Yes | Yes | Yes | Yes | Yes |

“—” means public material doesn’t say; the button appears if the agent reports the feature when it connects. **Only Claude has been tested with the real program.** The others were tested with fake servers that follow their published protocols. [What each agent can do](docs/agents.md) has the full table for all 23 agents and its sources.

## The Claude Agent SDK

Claude conversations use Anthropic’s [Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk), which isn’t open source. Handler doesn’t include it. The first time you need it, Handler downloads one fixed version from npm into `~/.local/share/handler/claude-agent-sdk`, checks it against a hash written in Handler’s source, and doesn’t use it if the two differ. When a later Handler needs a newer version, it downloads that one by itself.

- Without the SDK, terminals and other agents work. Claude panes show the reason and a button to try again.
- From a terminal, or on a server without a window, run `handler claude-sdk install`.
- To download it from a mirror of npm, set `HANDLER_NPM_REGISTRY` to its address.
- If you build Handler yourself, `npm ci` also installs the SDK for type checking, and an app you run straight from the source uses that copy.

### Signing in to Claude

Handler has no Claude sign-in screen, and it doesn’t read, store, or copy your Claude credentials. You sign in with Anthropic’s own `claude` command in a terminal, and Handler runs that command as you installed it.

**For Claude conversations, use an API key from the [Claude Console](https://platform.claude.com/) or a cloud provider** such as Amazon Bedrock, Google Cloud’s Agent Platform, or Microsoft Foundry. Anthropic asks for this in products built on the Agent SDK, and Claude conversations in Handler run on it. One way is to put the key in `~/.claude/settings.json`. For the others, see [Claude Code’s authentication page](https://code.claude.com/docs/en/authentication).

```json
{ "env": { "ANTHROPIC_API_KEY": "your key" } }
```

If you want to use a Claude subscription (Pro, Max, and so on) in these conversations, first read [Authentication and credential use](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use) and check that your use is allowed. Anthropic decides that, not Handler.

Typing `claude` in a terminal pane runs Claude Code itself, the same as in any other terminal.

## Running on a server

Handler also runs without a window on a Linux or macOS computer that stays on. You connect to it over ssh from your phone or another computer, and it opens no network ports. [docs/server.md](docs/server.md) covers installing, connecting, backup, and uninstalling.

## Language

Handler speaks English and Korean and follows your macOS language. To choose one yourself, change “App language” in Settings under “General.” To add a language, see [CONTRIBUTING.md](CONTRIBUTING.md#translations).

## Commands

`handler` works right away inside a pane. On Windows and Linux it also works in other terminals. On macOS, add this line to your shell profile to use it there. If you installed the app from a download, use `/Applications` instead of `$HOME/Applications`.

```sh
export PATH="$HOME/Applications/Handler.app/Contents/Resources/bin:$PATH"
```

```sh
handler workspace list
handler tab create --help
handler agent list
handler agent prompt --help
handler --help
```

[docs/cli.md](docs/cli.md) lists every command. Commands that list or create things print one line of JSON. To teach Claude how to use them, give it the output of `handler --skill`.

## Settings

Settings are in `~/.config/handler/config.toml`. Handler uses the defaults if the file doesn’t exist. [docs/configuration.md](docs/configuration.md) lists every setting, `handler --default-config` prints the same list for the version you have, and `handler config check` finds mistakes in your file.

To turn ticket numbers in conversations and documents into links, add the following. No links are made if you leave it out.

```toml
[links]
ticket_pattern = "[A-Z]{2,}-[0-9]+"
ticket_url = "https://example.com/issue/{id}"
```

| File | Contents |
|---|---|
| `~/.config/handler/config.toml` | Settings |
| `~/.config/handler/session.json` | Layout of workspaces, tabs, and panes |
| `~/.config/handler/plugins/`, `plugins.json` | Installed plugins and their list |
| `~/.config/handler/daemon.log` | Daemon log |

## Permissions

- New Claude panes open in the permission mode from your Claude Code settings. To use a different one in Handler only, set `new_agent_permission_mode` under `[session]` in `config.toml`.
- Plugins can also set the permission mode of new Claude panes. Your value in `config.toml` comes first, and a plugin can’t choose `bypassPermissions` or `dontAsk`. Handler shows the values a plugin sets before you install it.
- Codex opens in a mode that asks before every command and edit. Other agents decide for themselves when to ask for approval. Pi runs commands and edits files without asking. If an agent has no run mode to choose, its pane says so in the status line.
- The app includes the microphone entitlement for plugins that record sound. macOS grants the microphone to apps, so a plugin can’t hold that permission itself. Handler itself never uses the microphone. macOS asks for your permission the first time you start a recording.

## Plugins

Handler comes with no plugins. The ones you install appear under “Plugins” in Settings, where you can turn them on or off. To write your own, follow the [plugin guide](docs/plugin-guide.md). [docs/plugins.md](docs/plugins.md) lists every key and function.

herdr plugins work without changes. Before installing one, Handler shows every command it will run and asks you to confirm.

```sh
handler plugin install <owner>/<repository>
handler plugin link <folder>
handler plugin list
```

Plugins with a `min_herdr_version` above 0.9.5 can’t be installed. Differences from herdr are listed in [docs/plugins.md](docs/plugins.md#herdr-plugins).

Plugins run with your account’s permissions. Install only the ones you trust.

## Documentation

| Document | Contents |
|---|---|
| [Troubleshooting](docs/troubleshooting.md) | Things that go wrong, and where the logs are |
| [Running on a server](docs/server.md) | Handler without a window, over ssh |
| [Command reference](docs/cli.md) | Every `handler` command |
| [Configuration reference](docs/configuration.md) | Every setting |
| [Plugin guide](docs/plugin-guide.md) | Building plugins step by step, with an example for every place |
| [Plugin examples](examples/README.md) | Complete plugins to use, read, and change |
| [Plugins](docs/plugins.md) | Reference for writing, installing, and sharing plugins |
| [Overview of the code](docs/overview.md) | For people who want to change Handler |

[docs/README.md](docs/README.md) has the full list. Changes between versions are in [CHANGELOG.md](CHANGELOG.md).

## Getting help

Look in [Troubleshooting](docs/troubleshooting.md) first. [SUPPORT.md](SUPPORT.md) says where to ask a question, report a bug, or suggest something. For a security problem, follow [SECURITY.md](SECURITY.md) instead of opening an issue.

## Contributing

Bug reports, translations, documentation, and code are all welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers setup, tests, repository rules, and pull requests, and has a section for your first contribution. Please follow the [code of conduct](CODE_OF_CONDUCT.md).

## License

Handler is released under the [Apache License 2.0](LICENSE). Material from herdr and other projects is listed in [NOTICE](NOTICE), with license texts in `licenses`.

| What | From | License | Version |
|---|---|---|---|
| Detection rules and integration scripts in `packages/daemon/src/agent`, `hooks/handler-agent-state.sh`, `packages/app/assets/sounds`, `packages/cli/assets` | [herdrdev/herdr](https://github.com/herdrdev/herdr) | Apache-2.0 | 0.9.5, `2ecf19a` |

The comments sent from the review screen follow the format of [plannotator/herdr-annotate](https://github.com/plannotator/herdr-annotate) (MIT). The app lists the licenses of its npm packages in `THIRD-PARTY-LICENSES.txt`, which `node scripts/licenses.mjs <file>` writes.
