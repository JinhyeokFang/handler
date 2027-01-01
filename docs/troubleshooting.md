# Troubleshooting

English · [한국어](troubleshooting.ko.md)

## Look here first

```sh
handler --version
handler status
handler config check
```

`handler status` shows whether the daemon is running, and `handler config check` finds mistakes in `config.toml`.

| Record | Where |
|---|---|
| Daemon log | `~/.config/handler/daemon.log` |
| Errors | `~/.config/handler/errors.jsonl` |
| The same errors, and past notifications | “Logs” in Settings |

Logs can contain paths and text from your work. Read them before you share them.

## Installing and opening

### macOS says it can’t verify Handler, or Windows shows “Windows protected your PC”

The files aren’t signed with an Apple or Microsoft certificate. Check the file against `SHA256SUMS` in the release, then follow [Install](../README.md#install).

### macOS asks for the same permissions after every update

macOS ties permissions to the signature, and a downloaded app is signed anew for each version. If you build from source, run `npm run signing` once. Later builds use the same certificate, and macOS remembers your answers.

### `handler: command not found`

- **Windows, Linux**: open a new terminal. Terminals that were open during the installation don’t know the command yet.
- **Windows zip**: it has no `handler` command outside Handler’s own panes. Use the exe.
- **macOS**: link the command once, as described in [Install](../README.md#install).
- `~/.local/bin` has to be in `PATH` on macOS and with the AppImage.

### The app doesn’t start on Linux

Handler needs glibc 2.28 or newer and doesn’t run on musl systems such as Alpine. `ldd --version` shows which one you have.

### The AppImage runs without the Chromium sandbox

The distribution blocks user namespaces, as Ubuntu 24.04 does. Install the deb to keep the sandbox on.

## Claude conversations

### “The claude command wasn’t found”

Install [Claude Code](https://code.claude.com/docs) 2.1.327 or later, then open the pane again. Handler looks in `PATH`, then `~/.local/bin/claude`, then `~/.claude/local/claude`.

### The pane asks for the Agent SDK, or can’t download it

Click “Download the Agent SDK,” or run `handler claude-sdk install`. It comes from npm. If your network blocks npm, set `HANDLER_NPM_REGISTRY` to a mirror. If the file doesn’t match the hash in Handler’s source, Handler discards it. A mirror or proxy that changes packages can cause that.

### Claude says you aren’t signed in

Handler has no sign-in of its own. Run `claude` in a terminal and check that it answers there. [Signing in to Claude](../README.md#signing-in-to-claude) explains which kinds of sign-in to use.

### Another agent doesn’t open or behaves oddly

Install and sign in to the agent in a terminal first. Only Claude has been tested with the real program, so please [report](https://github.com/jinhyeokfang/handler/issues/new?template=bug.yml) what you see, with the name and version of the agent.

## Panes and the daemon

### A pane stopped and shows “Reopen”

The program that keeps the panes quit, or the shell couldn’t start. The pane shows the reason. Click “Reopen” to start the shell again or to continue the same conversation. If it keeps happening, look at the end of `daemon.log`.

### The window can’t connect, or something is stuck

`handler server stop` stops the daemon **and ends every program in your panes**. Open Handler again afterwards. Workspaces, tabs, and Claude conversations come back.

### A separate copy for development can’t open its socket

macOS can’t open a socket whose path is longer than 104 bytes. Point `HANDLER_CONFIG_DIR` at a short path such as `/tmp/handler-dev`.

## Updates

### “There is no address to look for new versions”

Handler doesn’t contact any address until you choose one. To get new versions from this repository, add this to `~/.config/handler/config.toml`. If the file already has an `[update]` section, add only the `releases` line to it.

```toml
[update]
releases = "https://api.github.com/repos/jinhyeokfang/handler/releases"
```

Then run `handler server reload-config` and choose “Check for Updates” in the menu. You can also download a new version and install it over the old one, then open it. The deb and the Windows zip are always updated that way.

## Still stuck

See [Getting help](../SUPPORT.md).
