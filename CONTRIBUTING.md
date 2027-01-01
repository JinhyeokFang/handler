# Contributing

English · [한국어](CONTRIBUTING.ko.md)

## Setup

You need macOS, Node.js 24 or later, git, and `python3`. Install `python3` and git with `xcode-select --install`.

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

GitHub runs the type check, the repository rules, and the unit tests on Linux and Windows for every pull request.

Screen tests need `npm run build` first, and they open windows. They create their own config and home folders in `.tmp`, so they don’t touch the app you use. Tests that need Claude connect to a mock server (`scripts/mock-anthropic.mjs`) and use none of your quota. Tests that need a real sign-in are listed in `scripts/needs-login.txt`, and `test:all` skips them. Running them yourself uses your account’s quota.

Start a new screen test with `testEnv` from `scripts/test-env.mjs`, and add it to the list in `scripts/run-all.mjs`.

## Repository rules

`npm run check:rules` looks for the following.

- Don’t stop programs by name (`pkill`, `killall`, `pgrep`). Stop only the PIDs you started.
- Tests never point at real config folders.
- Text people see goes through the translation files.
- Every npm package that ships in the app has a license on the list in `scripts/licenses.mjs`.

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

## Pull requests

1. For a large change, first open an issue that says what you want to change and why.
2. Fork the repository and create a branch.
3. Make the change and add tests.
4. Run `npm run typecheck`, `npm run check:rules`, `npm test`, and the tests for the screens you changed.
5. Describe the new behavior and the tests you ran in the pull request. If a screen changed, include images from before and after.

Contributions are released under the same Apache License 2.0 as this repository.
