# Documentation

Start with the [README](../README.md) ([한국어](../README.ko.md)) to install Handler and open your first conversation.

## Using Handler

| Document | Contents | Languages |
|---|---|---|
| [What each agent can do](agents.md) | Features of the 23 other agents, and the sources | English, [한국어](agents.ko.md) |
| [Troubleshooting](troubleshooting.md) | Things that go wrong and what to do, and where the logs are | English, [한국어](troubleshooting.ko.md) |
| [Running on a server](server.md) | Handler without a window, reached over ssh | English, [한국어](server.ko.md) |
| [The herdr phone app](phone.md) | Using Handler from herdr’s app for iPhone, iPad, and Android | English, [한국어](phone.ko.md) |
| [Command reference](cli.md) | Every `handler` command with its options | English |
| [Configuration reference](configuration.md) | Every setting in `config.toml` with its default | English |

## Extending Handler

| Document | Contents | Languages |
|---|---|---|
| [Plugin guide](plugin-guide.md) | Building plugins step by step, with an example for every place | English, [한국어](plugin-guide.ko.md) |
| [Plugin examples](../examples/README.md) | Complete plugins to use, read, and change | English, [한국어](../examples/README.ko.md) |
| [Plugins](plugins.md) | Writing, installing, and sharing plugins, and using herdr plugins | English, [한국어](plugins.ko.md) |

## Working on Handler

| Document | Contents | Languages |
|---|---|---|
| [Contributing](../CONTRIBUTING.md) | Setup, tests, repository rules, and pull requests | English, [한국어](../CONTRIBUTING.ko.md) |
| [Overview of the code](overview.md) | The processes, how they talk, and which folder holds what | English |
| [Architecture](architecture.md) | The structure, protocol, and data model in detail | 한국어 |
| [Internals](internals.md) | What each feature runs and where it stores things | 한국어 |
| [Releasing](releasing.md) | How a version is built, checked, and published | English |

`cli.md` and `configuration.md` are written by `node scripts/docs-reference.mjs` from the files in `packages/cli/assets`. Change those files instead of the pages.
