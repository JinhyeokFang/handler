# Changelog

Changes that matter to people who use Handler or write plugins for it. The newest version comes first.

## Unreleased

- Search also finds conversations of 13 agents besides Claude, and shows a live preview of the selected pane
- The full-screen view inside a terminal shows workspaces of other computers and, in terminals with kitty graphics, pictures
- `handler machine add` also works from Windows. It hasn’t been tried there yet
- `handler phone on`, which lets the herdr phone app use Handler over ssh. It hasn’t been tried with the real app yet
- Documentation: pages for troubleshooting, running on a server, every command, and every setting

## [0.1.0](https://github.com/jinhyeokfang/handler/releases/tag/v0.1.0) - 2027-01-01

The first public version.

- Apps and installers for macOS, Windows, and Linux, on x64 and arm64
- Workspaces, tabs, and panes for terminals and agents, kept running by a daemon when the window closes
- Claude conversations in a window, with approvals, to-dos, and changed files
- Panes for other agents, including Codex, Gemini, Cursor, Copilot, and OpenCode
- Side panel for files, folders, changes, a console, and tasks, each of which can also be a tab
- Search for workspaces, tabs, conversations, files, and commands
- A full-screen view inside a terminal, and a server without a window
- Plugins for Handler and for herdr
- Settings, shortcuts, conversations, and plugins brought over from herdr
- English and Korean
