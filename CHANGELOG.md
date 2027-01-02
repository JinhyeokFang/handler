# Changelog

Changes that matter to people who use Handler or write plugins for it. The newest version comes first.

## 0.2.0 - Unreleased

- Other agents use the conversation view the way Claude does: plan mode, denying with a reason, subagents, duplicating, asking without adding to the conversation, reports, instruction files, and more where the agent has the feature. Codex also gets rewinding, MCP servers, background tasks, and continuing after a limit resets. [What each agent can do](docs/agents.md) has the full table. None of it has been tested with the real programs
- Choose the agent that new panes and tasks open with, for everything or for one workspace
- Plugins: `registerAgent` takes a connection of your own, and `registerAgentProfiles` adds accounts for any agent
- Search also finds conversations of 13 agents besides Claude, and shows a live preview of the selected pane
- The full-screen view inside a terminal shows workspaces of other computers and, in terminals with kitty graphics, pictures
- `handler machine add` also works from Windows. It hasn’t been tried there yet
- `handler phone on`, which lets the herdr phone app use Handler over ssh. It hasn’t been tried with the real app yet
- Plugins: a screen with `group: "dashboard"` becomes a tab of the dashboard
- Plugins: a step-by-step [guide](docs/plugin-guide.md) and [examples](examples/README.md) you can turn on with `handler plugin link`
- Themes: one `theme.toml` changes the colors, fonts, backgrounds, borders, icons, cursor, sounds, and motion of the whole window. Choose, mix, and make them under Settings › Themes, by workspace or by time of day
- Themes: two examples, [pixel-quest](examples/plugins/pixel-quest) and [paper](examples/plugins/paper)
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
