# Using the herdr phone app

[herdr’s phone app](https://herdr.dev/mobile) for iPhone, iPad and Android can show Handler’s workspaces, tabs, terminals, and Claude conversations. The app connects to a computer over ssh and talks to a command named `herdr-core`. Handler can answer in its place, using the same API.

This hasn’t been tried with the real app yet. The command line and the first requests the app sends come from herdr’s public issues, and a test that sends them in the same order passes. It was written for version 1.0.9 of the app. Without the app, you can connect with any ssh app and type `handler`.

## Connecting

1. Let the computer accept ssh. On macOS, turn on System Settings → General → Sharing → Remote Login. On Linux, run an OpenSSH server.
2. Run `handler phone on` on the computer. It adds `~/.local/bin/herdr-core`, which the app looks for. If herdr’s own `herdr-core` is already there, Handler leaves it alone and tells you where it is.
3. Make sure the phone can reach the computer. Away from home you need a route that ssh can use, such as a VPN. Handler opens no network ports.
4. Add the computer in the herdr app with the address and user name you use for ssh. Add the key the app made to `~/.ssh/authorized_keys` on the computer.

`handler phone status` tells you whether it is on, and `handler phone off` removes what was added.

It doesn’t work on Windows yet.

## What you see

- **Spaces** lists your workspaces and tabs under the same names. Renaming or reordering them in the app changes them in Handler.
- **Inbox** lists Claude and other agents, and tells working, done, and waiting for an answer apart. An agent stopped by a usage limit shows as idle.
- **Terminal panes** show as they are, and you can type in them.
- **Claude panes** show the same conversation view as `handler --tui`. You can send messages and answer approvals.

A pane you open on the phone shrinks to the phone’s size. It goes back to the window’s size when you close it or the connection drops.

A new terminal started in the app opens as a new tab in that workspace. If its command is `claude`, it becomes a conversation. Closing a terminal in the app closes the pane in Handler.

## What the app can do

The app can’t do more than the user who connected over ssh already can. Handler answers only the methods below. Plugin features that only accept calls from a window can’t be called this way.

## Methods

Handler answers 21 of the 49 methods in the API of `herdr-core` 0.1.23 ([hc.openrpc.json](../packages/tui/src/phone/hc.openrpc.json)). The others get the API’s `unknown_method` error (-32601).

| Method | Answer |
|---|---|
| `hello` | The version, the computer’s name, and the methods Handler answers |
| `server.status` | How long the connection has been open, and how many panes there are |
| `network.status` | Not in a network |
| `machine.list` | An empty list. Only this computer’s panes show |
| `templates.list` | An empty list |
| `terminal.list`, `terminal.get` | The panes and their status |
| `terminal.attach` | A pane’s screen: a terminal pane’s own output, or the conversation view for other panes |
| `terminal.run` | Starts in a new tab or workspace. `wait` isn’t accepted |
| `terminal.kill` | Closes the pane |
| `terminal.rm` | Says a pane that closed during this connection is removed, or answers `live` if it is still running |
| `terminal.label` | Marks an answer as read in Handler too. Marking it unread again is accepted but changes nothing. Other labels, such as pins, are saved and shown to every connection |
| `terminal.read` | The screen and earlier text |
| `terminal.send` | Sends a message, or answers `blocked` when the pane is waiting for an answer. `wait` isn’t accepted |
| `terminal.keys`, `terminal.interrupt` | Presses keys, and stops what is running |
| `terminal.put` | Puts a file, such as a photo, in Handler’s settings folder, and removes it when the pane closes |
| `machine.exec` | Runs one command. The app uses it to choose a folder for a new workspace |
| `doc.get`, `doc.set` | Turns the `herdr-app` document into workspaces and tabs. Other documents are kept as written |
| `events.subscribe` | Tells when panes appear, change, and close. `children_of` isn’t accepted |

These aren’t answered:

| Method | Reason |
|---|---|
| `server.stop`, `server.restart` | They would stop all of Handler from the phone |
| `network.leave`, `network.login.start`, `network.login.wait`, `network.login.cancel`, `network.invite.create`, `network.invite.list`, `network.invite.cancel`, `network.relays` | They belong to herdr’s network, which Handler doesn’t have |
| `machine.add`, `machine.connect`, `machine.rename`, `machine.rm`, `machine.access`, `machine.block`, `stream.check`, `stream.open` | They go through to other computers. Handler connects to those with `handler machine` |
| `terminal.put_begin`, `terminal.put_chunk`, `terminal.put_finish`, `terminal.put_abort` | One `herdr-core` uses them to send a large file to another in pieces |
| `terminal.keep` | Handler’s panes always stay, so there is nothing to switch |
| `terminal.wait` | Scripts use it to wait for an agent. `handler agent wait` does the same |
| `file.read`, `file.write`, `file.edit` | We couldn’t confirm that the app uses them, and Handler doesn’t open a way to change files without a need |
| `rpc.discover` | It returns the whole API, including methods Handler doesn’t answer |
