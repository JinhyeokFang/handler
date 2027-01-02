# Running on a server

English · [한국어](server.ko.md)

You can run Handler without a window on a computer that stays on, and connect to it over ssh from your phone or another computer. Handler opens no network ports. Only people who can ssh into the server can use it.

It runs on Linux (x64 or arm64, glibc 2.28 or newer) and macOS. It doesn’t run on Linux systems that use musl, such as Alpine. It’s tested on Ubuntu (x64) and Amazon Linux 2023 (arm64). Handler uses about 200 MB of memory. Claude Code itself asks for 4 GB or more.

## Install

On a Linux server, download `handler-server-<version>-linux-x64.tar.gz`, or `-linux-arm64.tar.gz` for Arm, from the [releases page](https://github.com/jinhyeokfang/handler/releases). In the folder with the file, this installs it without administrator rights. The bundle includes Node, so the server doesn’t need it installed.

```sh
rm -rf handler-server && tar xzf handler-server-<version>-linux-x64.tar.gz && ./handler-server/install.sh
```

For a macOS server, or to use your own build, make the bundle on a computer that has the source and copy it over. The build downloads Node for the server from nodejs.org.

```sh
npm run package:server -- --target linux-x64
scp dist-server/handler-server-0.2.0-linux-x64.tar.gz server:handler-server.tar.gz
```

The build prints the name of the file it made. `--target` takes `linux-x64`, `linux-arm64`, `darwin-x64`, or `darwin-arm64`. On the server, install it with the same line.

```sh
rm -rf handler-server && tar xzf handler-server.tar.gz && ./handler-server/install.sh
```

Handler goes into `~/.local/share/handler/server`, and you run it as `~/.local/bin/handler`. It starts right away, and you can delete the unpacked folder.

- **Linux**: Handler is registered as a systemd user service and starts with the computer, even if no one logs in. Without systemd it can’t start by itself, so add `handler server start` to your startup script.
- **macOS**: Handler starts when you log in. To start it before anyone logs in, install with `install.sh --at-boot` and run the two `sudo` commands it prints. macOS only lets an administrator register programs that run before login. Until you run them, Handler starts when you log in.

To update, put a new bundle on the server and run the same line. On Linux you can also set `releases` under `[update]` in `config.toml` to `https://api.github.com/repos/jinhyeokfang/handler/releases`, and `handler update` then downloads and installs the new one. This address is empty at first. The releases have no macOS server bundle. Either way, running commands and conversations aren’t interrupted.

## Setting up Claude

Install [Claude Code](https://code.claude.com/docs) on the server and set up an API key or a cloud provider there, as described in [Signing in to Claude](../README.md#signing-in-to-claude). To sign in with `claude auth login` on a server without a browser, open the address it prints in a browser on your phone or another computer, and paste the code into the server’s terminal. Other agents have their own login commands.

## Connecting from your phone

Connect with an ssh app and type `handler`. A full-screen view opens inside the terminal, showing one pane at a time on a narrow screen. Work on the server continues when you close the app or lose the connection.

Handler can also answer herdr’s phone app. Run `handler phone on` on the computer, then add that computer in the app. This hasn’t been tried with the real app yet. The steps are in [phone.md](phone.md).

## Connecting from a window on another computer

`handler machine add <ssh address>` adds the server, and its workspaces appear in your window. To open only the server, use `handler --remote <ssh address>`. Neither has been tried over a real ssh connection since the way they connect was last changed. From Windows, the other computer must be a Mac or run Linux, and needs `perl`. A computer added with `handler machine add` needs an ssh key. Windows can’t reuse a password sign-in. The first time, sign in once with `ssh <ssh address>` in a terminal to check its key. This hasn’t been tried on Windows yet.

The server refuses plugin features that only accept calls from a window (`windowOnly`), because it can’t tell whether a person is looking at the window that sent the call.

## Backup

Copy three folders.

- `~/.config/handler`: settings, workspaces, tabs, and plugins
- `~/.local/state/handler`: data your plugins keep, such as notes
- `~/.claude/projects`: Claude conversations

Leave your logins out of the backup. Don’t copy `~/.claude/.credentials.json`, and check whether your plugins keep logins in `~/.config/handler` or `~/.local/state/handler/plugins`.

## Uninstall

```sh
handler server uninstall
```

This removes the program and its startup entry and ends running sessions. Settings and conversations stay. To remove the settings too, delete `~/.config/handler` and `~/.local/state/handler`. Both can hold logins, so delete them before you hand the server to someone else.
