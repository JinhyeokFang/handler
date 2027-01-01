# Contributing

English · [한국어](CONTRIBUTING.ko.md)

Bug reports, translations, documentation, plugins, and code all help. You can write in English or Korean.

- [Your first contribution](#your-first-contribution)
- [Setup](#setup)
- [Run a separate copy](#run-a-separate-copy)
- [Tests](#tests)
- [Repository rules](#repository-rules)
- [Translations](#translations)
- [Core or plugin](#core-or-plugin)
- [Commits and the changelog](#commits-and-the-changelog)
- [Pull requests](#pull-requests)

## Your first contribution

You don’t need to know the code to help.

- **Report a bug.** Steps that make it happen again are worth more than a guess at the cause. Use the [bug form](https://github.com/jinhyeokfang/handler/issues/new?template=bug.yml).
- **Try an agent other than Claude, or a system we couldn’t test.** Only Claude has been tested with the real program, and the Intel Mac app hasn’t been opened on an Intel Mac. Reports of what works are useful too.
- **Improve a translation or add a language.** See [Translations](#translations).
- **Fix a document.** For a small fix, use the pencil button on GitHub.

For code, look through the issues labeled [good first issue](https://github.com/jinhyeokfang/handler/labels/good%20first%20issue), and say in the issue that you’re working on it. [docs/overview.md](docs/overview.md) shows which folder holds what. The longer [architecture](docs/architecture.md) and [internals](docs/internals.md) documents are in Korean, so ask in the issue if you need something from them.

## Setup

You need Node.js 24 or later, git, and `python3`. On macOS, install `python3` and git with `xcode-select --install`. The type check, the repository rules, and the unit tests run on macOS, Linux, and Windows. Run the screen tests on macOS.

```sh
git clone https://github.com/jinhyeokfang/handler.git
cd handler
npm ci
npm run build
```

## Run a separate copy

`npm run dev` builds and opens the app. By default it shares the config folder and daemon of the Handler you have installed, so give it its own folder while you work.

```sh
HANDLER_CONFIG_DIR="$PWD/.tmp/dev" npm run dev
```

git ignores `.tmp`. If the repository is in a deeply nested folder, use a short path such as `/tmp/handler-dev`. macOS can’t open a socket whose path is longer than 104 bytes.

The daemon keeps running after you close the app. Stop it when you’re done.

```sh
HANDLER_CONFIG_DIR="$PWD/.tmp/dev" node packages/cli/dist/main.js server stop
```

## Tests

| Command | What it does |
|---|---|
| `npm run typecheck` | Checks types |
| `npm run check:rules` | Checks the repository rules and translations |
| `npm test` | Builds and runs unit tests |
| `npm run smoke` | Opens each screen and looks for console errors and blank pages |
| `node scripts/e2e-editor.mjs` | Runs one screen test. You can run any `scripts/e2e-*.mjs` or `scripts/smoke-*.mjs` on its own |
| `npm run test:all` | Runs everything above and packages the app. This takes a long time |

GitHub runs the type check, the repository rules, and the unit tests on Linux, Windows, and macOS for every pull request. It also looks for security problems in the code with CodeQL and for known vulnerabilities in new dependencies.

Screen tests need `npm run build` first, and they open windows. They create their own config and home folders in `.tmp`, so they don’t touch the app you use. Tests that need Claude connect to a mock server (`scripts/mock-anthropic.mjs`) and use none of your quota. Tests that need a real sign-in are listed in `scripts/needs-login.txt`, and `test:all` skips them. Running them yourself uses your account’s quota.

Start a new screen test with `testEnv` from `scripts/test-env.mjs`, and add it to the list in `scripts/run-all.mjs`.

## Repository rules

`npm run check:rules` looks for the following.

- Don’t stop programs by name (`pkill`, `killall`, `pgrep`). Stop only the PIDs you started.
- Tests never point at real config folders.
- Text people see goes through the translation files.
- Every npm package that ships in the app has a license on the list in `scripts/licenses.mjs`.
- `docs/cli.md` and `docs/configuration.md` match the files they are written from. Run `node scripts/docs-reference.mjs` after you change `packages/cli/assets/help.json` or `default-config.toml`.

A few more rules aren’t checked automatically.

- Write test names and test output in English. The screens they open are in Korean, so Korean text that a test looks for stays Korean.
- Add a test for behavior you change. Don’t loosen a condition to make a test pass.
- When behavior changes, update that part of `docs/`.
- When you add code from elsewhere, put its license text in `licenses` and list it in `NOTICE` and the tables in `README.md` and `README.ko.md`.
- Don’t use real people, companies, customers, or secrets as sample values in tests.

## Translations

Every piece of text people see is in `packages/shared/src/locales`, one file per language. `ko.json` is the reference.

To add a language, copy `en.json` to a file named after the language code, such as `ja.json`, and translate the values. Handler finds the file on its own, and the language appears in Settings. Then do the same in `packages/daemon/shell/side/locales` and `packages/daemon/shell/clone/locales`, which the scripts there read.

In code, use `tr("window.copied")` or `tr("dashboard.changed_files", { count })`. Write one key per sentence instead of joining fragments, because word order differs between languages.

| In a translation file | Result |
|---|---|
| `{name}` | The value |
| `{count:n}` | A number with separators, such as 1,200 |
| `{count#file\|files}` | The word that fits the number. List one form for each plural category of the language, in the order `Intl.PluralRules` gives |
| `{name:을}` | The value with the Korean particle that fits its ending |
| `{{name}}` | The text `{name}` |

Use `formatDate` and `formatNumber` for dates and numbers. The daemon and the main process keep running when the language changes, so call `tr` when you need the text instead of storing the result.

`node scripts/check-i18n.mjs` finds missing translations, unused text, and text that skips the translation files. Korean that has to stay in code, such as patterns that read Korean sentences, is listed with a reason in `scripts/i18n-exceptions.json`.

When a test changes HOME, use `ownHome` from `scripts/own-home.mjs`. A temporary home has no login keychain, so otherwise macOS shows a keychain window every time Claude Code tries to store a login. Start Electron with `--use-mock-keychain`. `npm run check:rules` looks for both.

`node scripts/check-machines.mjs` finds app code that is handed a `HandlerBridge` and keeps what it learned in a variable the whole window shares. Panes of another computer get their own bridge, so keep such values in `PerBridge` (`renderer/per-bridge.ts`). Values that are safe to share are listed with a reason in `scripts/machine-exceptions.json`.

## Core or plugin

| Core | Plugin |
|---|---|
| Features that exist in herdr | Features made for one company, service, or way of working |
| Things everyone needs to use terminals and agents | Connections to outside services |
| Extension points that several plugins can use | Screens and commands you can do without |

If you’re not sure, start with a plugin. [docs/plugins.md](docs/plugins.md) explains how. If a plugin can’t do what you need, open an issue that describes the extension point you’re missing.

## Commits and the changelog

- Start the commit message with a verb that says what changes, such as “Show the branch in the tab menu,” and keep the first line under about 70 characters. If the reason isn’t obvious, explain it below an empty line.
- Keep unrelated changes in separate pull requests. Pull requests are squashed into one commit, so the title of the pull request becomes the commit message.
- If people who use Handler or write plugins will notice the change, add a line under “Unreleased” in [CHANGELOG.md](CHANGELOG.md). Write what they can do now, or what works now, not which files changed.
- Git records your name and email address in every commit, and this repository is public. If you’d rather not show your address, use the [one GitHub gives you](https://docs.github.com/en/account-and-profile/setting-up-and-managing-your-personal-account-on-github/managing-email-preferences/setting-your-commit-email-address).

## Pull requests

1. For a large change, first open an issue that says what you want to change and why.
2. Fork the repository and create a branch.
3. Make the change and add tests.
4. Run `npm run typecheck`, `npm run check:rules`, `npm test`, and the tests for the screens you changed.
5. Describe the new behavior and the tests you ran in the pull request. If a screen changed, include images from before and after.

Contributions are released under the same Apache License 2.0 as this repository.
