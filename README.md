# Handler

English · [한국어](README.ko.md)

Handler is an app for macOS, Windows, and Linux for running many terminals and Claude Code sessions in one window. Split the window into workspaces, tabs, and panes, and see at a glance which conversations are working and which are waiting for you.

![A Claude conversation with its changed files next to it](docs/images/window.png)

- **Keeps running when you close the window.** A background daemon owns the programs in your panes. Quit the app, reopen it, or update it, and your work carries on.
- **Shows Claude conversations in a real interface.** Read answers, approve requests, and go through to-dos and changed files by clicking.
- **Collects the conversations that need you.** They appear in the dashboard, the sidebar, notifications, and a badge on the Dock or taskbar.
- **Gives other agents the same interface.** Choose from 23 more agents, including Codex, Gemini, Cursor, Copilot, and OpenCode. Install and sign in to each one yourself. Only Claude has been tested with the real program; the others were tested against fake servers that follow their published protocols.
- **Works from the command line.** Anything you do in the app is also available through the `handler` command and a socket API, so scripts and Claude itself can create panes and send messages.
- **Grows with plugins.** Plugins add screens, commands, shortcuts, and settings. herdr plugins work too.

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

To update the deb, install the new one with the same command. Open windows and panes carry on in the new version. Removing the deb also ends Handler and the programs in its panes.

To uninstall, move the app to the Trash on macOS, or remove it from Installed apps in Settings on Windows. Run the AppImage with `--remove`, or run `sudo apt remove handler` for the deb. Your settings and conversations stay in `~/.config/handler` and `~/.claude`.

On distributions that block user namespaces, such as Ubuntu 24.04, an app installed from the AppImage runs without the Chromium sandbox. Install the deb to keep the sandbox on.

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

1. Choose a language, a theme, and agent integrations on the welcome screen, then click “Get Started.” You can change all of them later in Settings.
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

You can run Handler without a window on a computer that stays on, and connect to it over ssh from your phone or another computer. Handler opens no network ports. Only people who can ssh into the server can use it.

It runs on Linux (x64 or arm64, glibc 2.28 or newer) and macOS. It doesn’t run on Linux systems that use musl, such as Alpine. It’s tested on Ubuntu (x64) and Amazon Linux 2023 (arm64). Handler uses about 200 MB of memory. Claude Code itself asks for 4 GB or more.

### Install

On a Linux server, download `handler-server-<version>-linux-x64.tar.gz`, or `-linux-arm64.tar.gz` for Arm, from the [releases page](https://github.com/jinhyeokfang/handler/releases). In the folder with the file, this installs it without administrator rights. The bundle includes Node, so the server doesn’t need it installed.

```sh
rm -rf handler-server && tar xzf handler-server-<version>-linux-x64.tar.gz && ./handler-server/install.sh
```

For a macOS server, or to use your own build, make the bundle on a computer that has the source and copy it over. The build downloads Node for the server from nodejs.org.

```sh
npm run package:server -- --target linux-x64
scp dist-server/handler-server-0.1.0-linux-x64.tar.gz server:handler-server.tar.gz
```

The build prints the name of the file it made. `--target` takes `linux-x64`, `linux-arm64`, `darwin-x64`, or `darwin-arm64`. On the server, install it with the same line.

```sh
rm -rf handler-server && tar xzf handler-server.tar.gz && ./handler-server/install.sh
```

Handler goes into `~/.local/share/handler/server`, and you run it as `~/.local/bin/handler`. It starts right away, and you can delete the unpacked folder.

- **Linux**: Handler is registered as a systemd user service and starts with the computer, even if no one logs in. Without systemd it can’t start by itself, so add `handler server start` to your startup script.
- **macOS**: Handler starts when you log in. To start it before anyone logs in, install with `install.sh --at-boot` and run the two `sudo` commands it prints. macOS only lets an administrator register programs that run before login. Until you run them, Handler starts when you log in.

To update, put a new bundle on the server and run the same line. If you publish server bundles at the `releases` address under `[update]` in `config.toml`, `handler update` downloads and installs the new one. This address is empty at first. Either way, running commands and conversations aren’t interrupted.

### Setting up Claude

Install [Claude Code](https://code.claude.com/docs) on the server and set up an API key or a cloud provider there, as described in [Signing in to Claude](#signing-in-to-claude). To sign in with `claude auth login` on a server without a browser, open the address it prints in a browser on your phone or another computer, and paste the code into the server’s terminal. Other agents have their own login commands.

### Connecting from your phone

Connect with an ssh app and type `handler`. A full-screen view opens inside the terminal, showing one pane at a time on a narrow screen. Work on the server continues when you close the app or lose the connection.

### Connecting from a window on another computer

On your Mac, `handler machine add <ssh address>` adds the server, and its workspaces appear in your window. To open only the server, use `handler --remote <ssh address>`. Neither has been tried over a real ssh connection since the way they connect was last changed.

The server refuses plugin features that only accept calls from a window (`windowOnly`), because it can’t tell whether a person is looking at the window that sent the call.

### Backup

Copy three folders.

- `~/.config/handler`: settings, workspaces, tabs, and plugins
- `~/.local/state/handler`: data your plugins keep, such as notes
- `~/.claude/projects`: Claude conversations

Leave your logins out of the backup. Don’t copy `~/.claude/.credentials.json`, and check whether your plugins keep logins in `~/.config/handler` or `~/.local/state/handler/plugins`.

### Uninstall

```sh
handler server uninstall
```

This removes the program and its startup entry and ends running sessions. Settings and conversations stay. To remove the settings too, delete `~/.config/handler` and `~/.local/state/handler`. Both can hold logins, so delete them before you hand the server to someone else.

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

Commands that list or create things print one line of JSON. To teach Claude how to use them, give it the output of `handler --skill`.

## Settings

Settings are in `~/.config/handler/config.toml`. Handler uses the defaults if the file doesn’t exist. Run `handler --default-config` to see every setting, and `handler config check` to find mistakes in your file.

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
- Other agents decide for themselves when to ask for approval. Pi runs commands and edits files without asking. If an agent has no run mode to choose, its pane says so in the status line.
- The app includes the microphone entitlement for plugins that record sound. macOS grants the microphone to apps, so a plugin can’t hold that permission itself. Handler itself never uses the microphone. macOS asks for your permission the first time you start a recording.

## Plugins

Handler comes with no plugins. The ones you install appear under “Plugins” in Settings, where you can turn them on or off. To write your own, run `handler plugin new` and see [docs/plugins.md](docs/plugins.md).

herdr plugins work without changes. Before installing one, Handler shows every command it will run and asks you to confirm.

```sh
handler plugin install <owner>/<repository>
handler plugin link <folder>
handler plugin list
```

Plugins with a `min_herdr_version` above 0.9.5 can’t be installed. Differences from herdr are listed in [docs/plugins.md](docs/plugins.md#herdr-plugins).

Plugins run with your account’s permissions. Install only the ones you trust.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers building, testing, repository rules, and pull requests. The structure is described in [docs/architecture.md](docs/architecture.md), and how each feature works inside in [docs/internals.md](docs/internals.md). Both are in Korean for now. Changes between versions are in [CHANGELOG.md](CHANGELOG.md). Please follow the [code of conduct](CODE_OF_CONDUCT.md), and report security problems privately as described in [SECURITY.md](SECURITY.md).

## License

Handler is released under the [Apache License 2.0](LICENSE). Material from herdr and other projects is listed in [NOTICE](NOTICE), with license texts in `licenses`.

| What | From | License | Version |
|---|---|---|---|
| Detection rules and integration scripts in `packages/daemon/src/agent`, `hooks/handler-agent-state.sh`, `packages/app/assets/sounds`, `packages/cli/assets` | [herdrdev/herdr](https://github.com/herdrdev/herdr) | Apache-2.0 | 0.9.5, `2ecf19a` |

The comments sent from the review screen follow the format of [plannotator/herdr-annotate](https://github.com/plannotator/herdr-annotate) (MIT). The app lists the licenses of its npm packages in `THIRD-PARTY-LICENSES.txt`, which `node scripts/licenses.mjs <file>` writes.
