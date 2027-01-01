# Security

## Reporting a problem

Don’t open a public issue for a security problem. Open a [private report](https://github.com/jinhyeokfang/handler/security/advisories/new) on GitHub instead. Only the maintainers can read it.

Please include:

- What someone could do with the problem
- Steps to reproduce it, and the Handler version (`handler --version`) and operating system
- Anything you’ve found that limits or fixes it

Remove tokens, passwords, and conversation text from logs before you attach them.

Maintainers will reply in the report, agree on a fix and a publication date with you, and credit you if you’d like.

## Supported versions

Fixes go into the latest version. Older versions aren’t updated.

## What Handler protects, and what it doesn’t

- The daemon listens only on sockets in your config folder. They accept your own user account, and Handler opens no network port.
- Programs in panes, agents, and plugins run with your account’s permissions. A plugin you install can read and change your files. That isn’t a vulnerability, but a plugin that gets past the install confirmation or the limits described in [docs/plugins.md](docs/plugins.md#permissions) is.
- Some plugin methods answer only requests from the app window. On Windows and Linux, the daemon starts the window and gives it a one-time pass, and every connection has to prove it holds the pass. On macOS, the daemon checks the program and its signature. A program that gets past this by talking to the socket is a vulnerability. Programs that run as you can still read the app’s memory, replace its files, or click in its window. Handler can’t stop those.
- Claude’s own permission prompts are decided by Claude Code. A way to make Handler approve something the user didn’t approve is a vulnerability.
- Report problems in Claude Code, the Agent SDK, or herdr to those projects.
