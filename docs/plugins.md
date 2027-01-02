# Plugins

English · [한국어](plugins.ko.md)

A plugin is a folder. Without changing the app, it can add screens, items in the sidebar menu, side panel views, commands and shortcuts, search groups, daemon methods, and settings. Handler itself comes with none.

A plugin has two parts. `app.js` draws screens inside the Handler window, and separate processes started by the daemon do work such as reading files and running commands. A plugin can have both or just one.

This page is for looking things up. To learn by building one, start with the [plugin guide](plugin-guide.md). Complete plugins are in the [examples](../examples/README.md).

> **Install only plugins you trust.** Plugin commands run with your account’s permissions and can read and write your files, and `app.js` can use everything in the Handler window. Nothing prevents this. See [Permissions](#permissions).

## Make your first plugin

You need `python3`, because one method in the example is written in Python.

```sh
handler plugin new my.hello ~/my-hello
handler plugin check ~/my-hello
handler plugin link ~/my-hello
```

`--kind` chooses another start: `screen` (used if you leave it out), `theme`, `game`, `command`, or `wrap`.

After `link`, “Greeting” appears in the menu on the left. Click it to see a greeting and the current hour. You don’t need to reopen the app.

| File | Contents |
|---|---|
| `handler-plugin.toml` | The manifest. Lists what the plugin contains |
| `app.js` | The screen. Exports `activate(api)` |
| `style.css` | How the screen looks |
| `greet.py` | A method the daemon runs |

Now change `"Greeting"` in `app.js` to something else and save. The app reloads the plugin about 0.4 seconds later. Changing the greeting under “Plugins” in Settings changes the text on the screen too.

This is the part of `app.js` that adds the screen, shortened.

```js
export function activate(api) {
  const { h } = api.ui;
  api.registerScreen({
    id: "main",
    title: "Greeting",
    icon: "bolt",
    create() {
      const answer = h("p", {}, "");
      const element = h("div", { class: "plugin-page" }, answer);
      async function load() {
        const { text } = await api.call("greet", { hour: new Date().getHours() });
        answer.textContent = text;
      }
      return { element, opened: load };
    },
  });
}
```

`app.js` is an ES module the browser reads as it is. Load other files in the same folder with `import "./other.js"`. To use npm packages, bundle them into one file first.

Types are in `packages/shared/src/plugin-api.ts` in this repository. Even if you write `app.js` in JavaScript, you can put the type on the first line, add a `tsconfig.json` to the plugin folder, and run `npx tsc -p <plugin folder>` in the repository to find unknown names and wrong values.

```js
/** @param {import("<Handler repository>/packages/shared/src/plugin-api.js").PluginApi} api */
export function activate(api) {}
```

```json
{
  "compilerOptions": { "allowJs": true, "checkJs": true, "noEmit": true, "strict": true, "skipLibCheck": true, "target": "ES2023", "module": "NodeNext", "lib": ["ES2023", "DOM", "DOM.Iterable"], "typeRoots": ["<Handler repository>/node_modules/@types"], "types": ["node"] },
  "include": ["app.js"]
}
```

`api.call` returns a value of unknown type (`unknown`). Write down its shape, as in `const rows = /** @type {{ title: string }[]} */ (await api.call("rows"));`.

### While you work

- `handler plugin check <folder>` reports unknown keys, missing files, commands that can’t be found, and a missing `activate`. The exit code is 1 if there is a problem.
- The app watches the plugin folder and the folders inside it, and loads the plugin again when you save code, pictures, sounds, videos, fonts, `.json`, or `.txt`. It skips `node_modules` and folders that start with a dot. Keep files the plugin writes itself somewhere else, or every write loads it again.
- Method files are started fresh on every call, so changes take effect right away.
- If `activate` fails, the app shows a notification, and “Has a problem” appears under “Plugins” in Settings, with the file and line. Other plugins and the app aren’t affected.
- See the output of actions, events, and startup commands with `handler plugin log list --plugin <ID>`.
- Errors in functions the app calls, such as `create` and `render`, in code that runs when a button is clicked, and in `async` functions show a notification with the file and line, and stay under “Plugins” in Settings. The same error is shown again only after the user clicks again. They also appear in the developer tools console on lines that start with `plugin <ID>:`. Open the developer tools from the View menu.

## Manifest

The file is named `handler-plugin.toml`. If it doesn’t exist, Handler looks for `herdr-plugin.toml`.

### Top level

| Key | Required | Meaning |
|---|---|---|
| `id` | Yes | Plugin ID. Up to 120 letters, digits, `.` `_` `-` `:`. The form `name.feature` avoids clashes |
| `name` | Yes | Name shown in Settings and search |
| `version` | Yes | Version |
| `description` | | One line shown in Settings |
| `platforms` | | Any of `"macos"`, `"linux"`, `"windows"` that work. Leaving it out gives a warning |
| `min_handler_version` | | The plugin can’t be installed in an older Handler. Written like `"0.1.0"` |
| `aliases` | | IDs this plugin used before. Commands, panes, and shortcuts that use an old ID come to this plugin |
| `[plugin_aliases]` | | Old IDs of other plugins. With `"old.side" = "handler.side"`, anything that uses the old ID goes to that plugin while this one is on. An action can be given too, such as `"old.files.open" = "handler.side.toggle-folder"`. A link with the old name is also made in the install folder. If a plugin with the old ID is installed, that plugin gets it |
| `[pane.env]` | | Environment variables for new panes. `"TEAM_PANE" = "${HANDLER_PANE_ID}"` copies one that the pane already has, and a variable is left out if the one it copies is missing. Names starting with `HANDLER_` or `HERDR_`, and `PATH`, `HOME`, `SHELL`, `TERM`, `ZDOTDIR`, and `CLAUDE_CONFIG_DIR`, can’t be set |
| `[pane.claude_flags]` | | Other names for Handler’s own options on Claude panes, such as `"--handler-old" = "--handler-new"` |
| `requires` | | Command names the plugin needs, such as `["python3"]`. If any is missing, the plugin isn’t turned on. Its startup commands and events don’t run, and “Plugins” in Settings shows what is missing |
| `enabled_by_default` | | Only for plugins packaged with the app. `false` installs the plugin turned off |

### `[app]`: screen code

| Key | Required | Meaning |
|---|---|---|
| `script` | Yes | File the app loads. It must be inside the plugin folder |
| `style` | | CSS file to add |

### `[[methods]]`: commands called by a screen or the CLI

| Key | Required | Meaning |
|---|---|---|
| `id` | Yes | Method name. Letters, digits, `_` `-` |
| `command` | Yes | Command and arguments as a list. It doesn’t go through a shell |
| `timeout_ms` | | Time to wait. 100 to 600000, 15000 if left out |

### `[daemon]`: code that runs inside the daemon

| Key | Required | Meaning |
|---|---|---|
| `script` | Yes | File the daemon loads. It must be inside the plugin folder and export `activate(api)` |
| `events` | | Names of events this plugin publishes, in the form `"group.name"`. Other plugins receive them through `on` in `[[events]]` |
| `tables` | | Names of tables this plugin reads from other plugins’ manifests. `handler plugin check` doesn’t treat them as unknown keys |

This code runs in the same process as the Handler daemon, with your permissions. `handler plugin install` points it out on the `code inside the daemon` line before installing. See [Code inside the daemon](#code-inside-the-daemon) for how to write it.

### `[[commands]]`: commands added to `handler`

| Key | Required | Meaning |
|---|---|---|
| `name` | Yes | Becomes `handler <name> …`. Lowercase letters, digits, `-`. If Handler has a command with the same name, Handler’s runs |
| `script` | Yes | File to load. It exports `run(args, cli)` and returns the exit code. It works even when the daemon isn’t running |
| `help` | | One line for `handler --help` |
| `help_file` | | Text for `--help`. A JSON file in the form `{ "name": "text", "name subcommand": "text" }`. Handler reads `--option <value>` lines in the text and also accepts `--option=value` |

`cli` has `config()`, `section(name)`, `paths`, `request(method, params)`, `out(text)`, and `err(text)`. Without `help_file`, `run` also receives `--help`.

### `[[config_keys]]`: entries added to `config.toml`

Adds sections or entries to `config.toml` for this plugin. Handler doesn’t report the listed entries as unknown, even while the plugin is off.

| Key | Required | Meaning |
|---|---|---|
| `section` | Yes | Section name. It can be one Handler already has, such as `folders`, but not `keys` |
| `key` | Yes | Entry name |
| `type` | Yes | `"text"`, `"pattern"` (regular expression), `"texts"` (list of text), `"text_table"` (table of names and text), `"bool"`, `"int"` |
| `default` | | Default value. Empty if left out |
| `pattern` | | Regular expression a `text` value must match |
| `min` | | Smallest `int` value. 0 if left out |
| `title`, `description`, `group` | | Name, description, and group shown in Settings |
| `group_title` | | Name to give the group when this entry is present |
| `after` | | `true` puts it after the entries already in the group. Otherwise it goes before them |
| `folder` | | `true` if the value is a folder path |

Read the value with `api.section("section")` in daemon code, or `api.config().plugins.<section>` in a screen. If a value has the wrong form, Handler keeps the previous or default value and reports it. Other plugins can set defaults for these entries with `[config.<section>]`.

### Tables other plugins read

Tables and lists with names not listed here are kept, not dropped. Another plugin’s daemon code collects them from every plugin that is on with `api.tables("name")`. Use this to share data without plugins calling each other.

### `[[settings]]`: values shown in Settings

| Key | Required | Meaning |
|---|---|---|
| `key` | Yes | Name of the value. Letters, digits, `.` `_` `-` |
| `title` | | Name shown on screen. `key` if left out |
| `description` | | One-line description |
| `type` | | `"string"`, `"number"`, `"boolean"`, `"select"`. `"string"` if left out |
| `default` | | Default value. It must match the type |
| `options` | `select` only | Choices. Text, or `{ value = "a", label = "Name to show" }` |

Changed values are saved in `~/.config/handler/plugins/config/<ID>/settings.json`. Don’t keep passwords or tokens here. They are saved as plain text.

### `[config.*]`: defaults for Handler settings

Write the same sections as in `config.toml` after `config.`. Values you put in `config.toml` always win. Turning the plugin off removes its values.

```toml
[config.links]
ticket_url = "https://linear.app/my-team/issue/{id}"
```

You can use the sections `user`, `links`, `team`, `folders`, `ui`, `theme`, and any that other plugins add with `[[config_keys]]`. Values that run commands or point to sound files aren’t accepted (`command` entries in `ui.tab_bar_right`, and `path`, `done_path`, and `request_path` in `ui.sound`). In `session`, a plugin can only set `new_agent_permission_mode` (the permission mode of new Claude panes, except `bypassPermissions` and `dontAsk`), `continue_team_after_limit`, and `summarize_workspaces`. Handler shows every value before installing.

### `[[actions]]`: actions

Actions appear under “Settings and commands” in search, and you can give them shortcuts.

| Key | Required | Meaning |
|---|---|---|
| `id` | Yes | Action name. Call it as `<plugin ID>.<id>` |
| `title` | Yes | Name to show |
| `description` | | Description |
| `command` | | Command the daemon runs. Leave it out if `app.js` handles the action with `registerAction`. If both exist, the app calls `app.js` |
| `key` | | Suggested shortcut, such as `"prefix+g"`. It is used only if the keys are free and you haven’t set a shortcut for the action. The terminal interface doesn’t use it |
| `config_key` | | Name to read from `[keys]` in `config.toml` as this action’s shortcut. If you set it, it replaces `key` |
| `old_config_keys` | | Earlier names of `config_key`. A shortcut saved under one of them still works until `config_key` is set |
| `contexts` | | `"global"`, `"workspace"`, `"tab"`, `"pane"`, `"selection"` |
| `platforms` | | Operating systems where only this action works |
| `aliases` | | Full names the action used before, such as `["old.plugin.open"]` |

To set a shortcut yourself, add it to `config.toml`.

```toml
[[keys.command]]
key = "prefix+g"
type = "plugin_action"
command = "my.hello.open"
```

### `[[panes]]`: panes and popups

| Key | Required | Meaning |
|---|---|---|
| `id` | Yes | Pane name. It must match the first argument of `registerView` in `app.js` |
| `title` | Yes | Pane title |
| `placement` | | `"overlay"` (covers the current pane until closed), `"popup"` (centered window), `"split"`, `"tab"`, `"zoomed"`. `"overlay"` if left out |
| `width`, `height` | | `popup` only. A number of terminal cells (`64`) or a percentage (`"74%"`) |
| `data` | | Command that `plugin.pane.call` runs. Use `[[methods]]` for new plugins |
| `command` | | Terminal program and arguments to run in the pane. If set, this program opens in a terminal instead of the `registerView` screen. It runs in the plugin folder unless you pass `--cwd`. When it is opened from the new tab list or with `openTab`, the folder of the workspace is `workspace_cwd` in `HANDLER_PLUGIN_CONTEXT_JSON` |
| `description`, `platforms` | | Description, and operating systems that work |

Open a pane with `api.request("plugin.pane.open", { plugin_id: api.id, entrypoint: "board" })` or `handler plugin pane open --plugin <ID> --entrypoint <pane>`. Only one popup can be open at a time.

### `[[link_handlers]]`: Ctrl-click and Cmd-click on terminal links

| Key | Required | Meaning |
|---|---|---|
| `id`, `title` | Yes | Name, and the name to show |
| `pattern` | Yes | Regular expression to match the URL, in Rust regex syntax. `(?i)`, `\A`, `\z`, and `(?P<name>…)` work. Nested character classes (`[[a-c]x]`) and `&&` aren’t accepted |
| `action` | Yes | `id` of this plugin’s action to call on a match. The URL arrives as `context.clicked_url` |
| `platforms` | | Operating systems that work |

### `[[events]]`, `[[startup]]`, `[[build]]`

| Section | Keys | When it runs |
|---|---|---|
| `[[events]]` | `on`, `command`, `platforms` | Each time the event in `on` happens |
| `[[startup]]` | `command`, `platforms` | When the daemon starts |
| `[[build]]` | `command`, `platforms` | When the plugin is downloaded with `handler plugin install` or `update` |

Names for `on`:

- `workspace.` followed by `created` `updated` `closed` `renamed` `moved` `reordered` `focused`
- `worktree.` followed by `created` `opened` `removed`
- `tab.` followed by `created` `closed` `renamed` `moved` `focused`
- `pane.` followed by `created` `closed` `focused` `moved` `exited` `agent_detected` `agent_status_changed`

The command gets the event in the `HANDLER_PLUGIN_EVENT_JSON` environment variable. In its `event` field, the first dot is an underscore, unlike in `on`.

```json
{ "event": "pane_agent_status_changed", "data": { "pane_id": "w1:p2", "workspace_id": "w1", "agent_status": "done", "agent": "claude" } }
```

| Event | Contents of `data` |
|---|---|
| `workspace.created` `workspace.updated` | `workspace` |
| `workspace.focused` `workspace.closed` | `workspace_id` |
| `tab.created` | `tab` |
| `tab.focused` `tab.closed` `tab.renamed` | `tab_id`, `workspace_id`, and `label` when renamed |
| `pane.created` | `pane` |
| `pane.focused` `pane.closed` `pane.exited` | `pane_id`, `workspace_id` |
| `pane.agent_status_changed` | `pane_id`, `workspace_id`, `agent`, `agent_status`. The status is `working`, `blocked` (waiting for approval), `done` (finished but not looked at yet), `idle`, or `unknown` |

Things that aren’t in `data`, such as workspace and tab names, are in `workspace_label` and `tab_label` of `HANDLER_PLUGIN_CONTEXT_JSON`.

To update a screen on an event, receive it in `app.js` instead of running a command. The names and `data` are the same as above.

```js
api.host.bridge.onEvent(({ event, data }) => {
  if (event === "pane_agent_status_changed" && data.agent_status === "done") load();
});
```

If an `[[events]]` command and `app.js` both receive the same event, either one may finish first. Don’t have the screen read a file right after the command writes it.

## `api`

This is the value `activate(api)` receives. Every register function returns a function that undoes it. When the plugin is turned off or reloaded, whatever you registered or attached through `api.host` is removed for you. Clear things you attached yourself, such as `setInterval` or listeners on `document`, with `api.onDispose`. Undo things used by only one screen in that screen’s `dispose`.

| Name | What it does |
|---|---|
| `id` | Plugin ID |
| `t(key, values)`, `language` | Text from this plugin’s translation files, and the current language |
| `registerScreen(screen)` | A full screen and an item in the menu on the left |
| `setScreenBadge(id, { count, title })` | Number on the menu item. `null` clears it |
| `registerSection(slot, section)` | A section inside a screen. `slot` is `"dashboard"` or the name of a place another plugin opened |
| `registerDashboardPage(page)` | Adds a page to the row at the top of the dashboard |
| `registerWorkspaceKind(kind)` | Takes charge of a kind of workspace other than teams |
| `registerTaskSection(section)` | Adds a section to “Tasks” in the side panel |
| `registerWaiting(list)` | Rows waiting for an answer in the dashboard. They also count in notifications and in the number on the menu |
| `registerTeamWork(list)` | A line under the workspace name in the sidebar, and rows in the workspace’s dashboard card |
| `registerNewTaskOption(option)` | Adds a row to the new task window. The chosen value is passed along when the pane opens |
| `registerTeamField(field)` | Adds a choice to the workspace settings. Daemon code must accept the same `key` with `registerTeamSetting` |
| `registerClaudeProfiles(profiles)` | How Claude profiles look: the text in a conversation’s status line, the `list()` of names, `pick(paneId)` when someone clicks it, and `loginCommand(name)` to show when Claude isn’t signed in. Daemon code provides the profiles themselves with its own `registerClaudeProfiles` |
| `registerSettingsPage(page)` | Adds a page to Settings. `create(context, saved)` returns `render()`, which gives the elements. `context.editConfig` changes a setting, which is written when the user saves |
| `registerTeamRecords(records)` | Steps, warnings, files, and a card button for each pane in the workspace’s dashboard card |
| `registerTabMenu(menu)` | Adds items to the top of the menu when you right-click a tab |
| `registerTextMenu(menu)` | Adds items below “Copy” when you select text in a pane and right-click |
| `registerTalkLine(lines)` | A line above the conversation’s input box. Clicking it opens “Tasks” in the side panel |
| `registerTalkPatterns(patterns)` | Regular expressions that recognize messages from other sessions and commands that wait. Pass the same ones to the daemon. See [How conversations are read](#how-conversations-are-read) |
| `refresh()` | Redraws the places above because their values changed |
| `registerPart(name, part)`, `refreshPart(name)` | Replaces, wraps, or adds to a piece of the interface. `refreshPart` asks `when` and calls `update` again. See [Pieces of the interface](#pieces-of-the-interface) |
| `intercept(point, handler, { order })` | Changes or stops something before it happens. See [Interception](#interception) |
| `registerLayout(layout)` | Arranges the whole window. See [Layouts](#layouts) |
| `runAction(id)` | Runs one of Handler’s own actions by its name in `[keys]`, a plugin’s action by its full name, or `"search"` |
| `setMenuBar(items)` | Adds commands to the menu bar. Each item is `{ label, key, run }` |
| `assets.url(file)`, `assets.worker(file)` | The address of a file in the plugin folder, and a web worker started from one. Workers stop when the plugin is turned off. An error in a worker is shown with its file and line |
| `provide(service, version, value)`, `use(service, version)`, `onService(service, version, listener)` | Offers something to other plugins and gets what they offer. See [Services](#services) |
| `setStatus(element)` | Indicator at the bottom of the menu on the left. When the sidebar is hidden, it moves above the tab bar. One per plugin. `null` clears it |
| `registerSideView(side)` | A tab in the side panel |
| `registerSearch(search)` | A group in search |
| `registerAction(id, handler, { title, words, screen, listed })` | Handles an action from `[[actions]]` in the app. An action that isn’t in the manifest also appears under “Settings and commands” in search if you give it a `title`. Pass `screen: true` for actions that open or close a screen. Otherwise the open screen closes before the action runs. Pass `listed: false` to leave the action out of search |
| `registerView(entrypoint, factory, { tab })` | The screen of a pane in `[[panes]]`. With `tab`, it is also in the new tab list. See “Views that open as tabs” below |
| `setTabBarItem({ text, title, onClick })` | Text on the right of the tab bar. One per plugin. `null` clears it |
| `call(method, params)` | Calls one of this plugin’s methods and returns the result |
| `request(method, params)` | Calls a daemon method. Names are listed in [architecture.md](architecture.md) (in Korean) |
| `settings.get(key)`, `settings.all()` | `[[settings]]` values |
| `settings.onChange(fn)` | When a value changes |
| `storage.get(key)`, `storage.set(key, value)` | Short text kept by the window. Only store things you can afford to lose, such as whether something is collapsed |
| `config()`, `onConfig(fn)` | Handler settings, and when they change |
| `onDispose(fn)` | What to do when the plugin is turned off |
| `ui`, `host` | See the tables below |

### `api.ui`

| Name | What it does |
|---|---|
| `h(tag, props, ...children)` | Creates an element. Use names such as `class` and `onclick` as they are |
| `on(element, type, fn)` | An event listener that is attached only once, even when `patch` redraws |
| `patch(target, nodes)` | Redraws only what changed. Focus and scroll position are kept |
| `icon(name)` | An icon element |
| `toast(title, body)` | A notification inside the window |
| `confirm(title, detail, label)` | A confirmation window. Returns `true` or `false` |
| `prompt(title, initial, { placeholder, submitLabel })` | A window with one line of input. `null` if closed |
| `menu(x, y, items)` | A right-click menu. In a tab, also call `event.preventDefault()` so that the pane’s own menu doesn’t open on top |
| `layer({ element, focus, handleKey, closed })` | A popup layer. Esc closes it |
| `openScreen(id, params)`, `toggleScreen(id)`, `closeScreen()` | Opens a screen, opens it or closes it if it is open, and closes the current screen. Write another plugin’s screen as `"plugin ID/screen"` |
| `openDashboard(section)` | Opens the dashboard. Pass the `id` of a section this plugin added to scroll to it |
| `openFile(path, line)` | Opens a file in the side panel |
| `openSideView(id)` | Opens this plugin’s view in the current tab’s side panel |
| `openTab(entrypoint, params, workspaceId)` | Opens one of this plugin’s `[[panes]]` views in a new tab. Without `workspaceId`, it opens in the current workspace. While a workspace of a kind with `replyTab` is in view, it opens in the workspace of that tab |
| `openConversation(sessionId, cwd)` | Opens a Claude conversation |
| `openSettings()` | Opens this plugin’s place in Settings |
| `visible()`, `onVisible(fn)` | Whether the window can be seen. Use it to pause repeated work while it can’t |
| `errorText(error)`, `shortenHome(path)`, `josa(word, "을")` | Text of an error, a path shortened with `~`, and a word with the Korean particle that fits it. The particles are `"을"` `"은"` `"이"` `"으로"` |

### `api.host`

| Name | What it does |
|---|---|
| `snapshot()`, `onSnapshot(fn)` | The current workspaces, tabs, and panes, and when they change |
| `focusPane(paneId)` | Moves focus to that pane |
| `notify(title, body)` | A macOS notification or one inside the window, depending on Settings |
| `readSelection(paneId)` | Text selected in the pane. `null` if there is none |
| `cellSize()` | Size of one terminal cell in px |
| `mountPane(paneId)` | `{ element, focus(), dispose() }` with the real pane in it. Its usual place shows a note until you call `dispose()` |
| `mirrorTerminal(paneId, { scale })` | Draws a terminal on a canvas, even one that isn’t in view: `{ canvas, cols, rows, onPaint(run), focus(), blur(), write(text), resize(cols, rows), dispose() }`. After `focus()`, typing goes to the terminal until `blur()` |
| `bridge` | Daemon events `onEvent`, reconnection `onReconnect`, the clipboard `writeClipboard` and `readClipboard`, `openExternal(url)`, `openPath(path, line, column)` (opens in the default app or an editor), the home folder `home`, `pickFiles()`, `pickFolder(from)` |

### Screens

Values for `registerScreen`:

| Key | Meaning |
|---|---|
| `id`, `title` | Screen name and menu text |
| `icon` | An icon name or `<svg …>` text. Names are in `packages/app/src/renderer/icons.ts`, such as `bolt` `file` `folder` `search` `terminal` `sparkle` |
| `order` | Position in the menu. The dashboard is 10, and the default is 50. Settings always comes last |
| `menu` | `false` leaves it out of the menu |
| `menuBar` | `true` also adds it to the View menu in the menu bar |
| `group` | `id` of another screen in this plugin, or `"plugin ID/screen"` for a screen of another plugin. The screens share one menu item, which opens the one you looked at last. `"dashboard"` makes the screen a tab of the dashboard instead of a menu item |
| `create({ host, saved, close })` | Called once, the first time the screen opens. Returns the values below |

Of the values `create` returns, only `element` is required.

| Key | When it is called |
|---|---|
| `element` | The screen’s element |
| `opened(params)` | Each time it opens, with the `params` from `openScreen` |
| `closed()` | When it closes |
| `render()` | To redraw after workspaces, tabs, or panes change |
| `handleKey(event)` | When a key is pressed. Return `true` if you handled it. `event.key` is the Latin letter on that key even while typing Korean |
| `find()` | Cmd+F |
| `save()` | Before the app is updated or the plugin is reloaded. The value you return arrives as `saved` in the next `create` |
| `dispose()` | When the screen goes away |

There are also `dismiss()`, called when the screen is about to close, and `capture(event)`, which gets keys before anything else does.

### Sections in a screen

`create` in `registerSection(slot, { id, title, order, create })` also returns `element`, `render(query)`, `shown(visible)`, `save()`, and `dispose()`. To put a button next to the title, have `side()` return an element. When your data changes, call `changed()` from the value you received.

Dashboard sections with an `order` below 50 go at the top of the right column, and the rest at the bottom. `bare: true` leaves out the title. Dashboard sections use the following through `dashboard` in the value they receive. It is `null` elsewhere.

| Name | What it does |
|---|---|
| `row(key, className, run, ...children)` | A row you can select with the arrow keys. Pressing Enter on it calls `run` |
| `showPanel(title, path, body)` | Shows an element in the right pane. `path` is the file that “Open” opens |
| `showFile(path)`, `closePanel()` | Shows a file in the right pane, and closes that pane |
| `openPath()` | The file open in the right pane, or `null` |
| `reveal()` | Opens the dashboard and scrolls to this section |
| `showPage(id)` | Opens a page this plugin added with `registerDashboardPage` |

Plugins can open places in their own screens too. Create `new SectionPlace("name", visible)` from `handler-plugin://local/app.js`, put its `element` in your screen, call `setShown(true)` when it is visible, and call `render(query)` to redraw. Other plugins call `registerSection` with that name.

### Dashboard pages

`create` in `registerDashboardPage({ id, title, order, here, create })` is called once, the first time the page opens, and returns `element`, `opened()`, and `dispose()`. `opened()` is called each time the page is shown. If `here()` returns `false`, the page is hidden. Pages with an `order` below 50 go before “Library,” and the rest after it. `create` also receives the `dashboard` value above.

For a screen with its own keys and saved state, pass `group: "dashboard"` to `registerScreen` to make it a tab. Screens grouped with it become tabs too. The screen takes up the whole window when chosen, so put the title and tabs returned by `dashboardHead("plugin ID/screen", again)` from `handler-plugin://local/app.js` in the `class="dash-header"` row at the top of it, and draw them again on each `render()`. `again` is called when the current tab is clicked. Number keys and the left and right arrows switch tabs unless the screen handles them. `order` sets the position of the tab.

### Workspaces that aren’t teams

Terminals that shouldn’t appear among your workspaces, such as servers and logs, go in a workspace of a different kind. Pass a name as `kind` to `workspace.create` to set it, or change it with `workspace.set_kind`. Names use lowercase letters, digits, `-`, and `_`. Ordinary workspaces are `team`.

After `registerWorkspaceKind`, workspaces of that kind no longer appear among the workspaces in the sidebar and dashboard. Without a plugin in charge of the kind, they look like ordinary workspaces, so removing the plugin doesn’t hide the terminals.

| Key | Meaning |
|---|---|
| `kind`, `screen` | Name of the kind, and the `id` of this plugin’s screen that shows it. Leave out `screen` if there is no such screen |
| `title`, `words` | Name of the kind shown in search, and extra words to match |
| `texts` | `rename` (title of the rename window), `close` (title of the close confirmation), `newTab` (new tab text in the menu), and optionally `message` (placeholder of the conversation input) |
| `bar(workspace, tab)` | Elements to put in place of the tab bar while viewing a terminal of this kind |
| `open(workspaceId)` | When it is chosen in search |
| `restored()` | Called if this kind was on screen when the app opened |
| `replyTab()` | Tab to send to when text from a terminal of this kind is sent to a conversation. `null` if there is none. With this, the new tab list of that kind shows only terminals and agents |

### Sections in “Tasks”

`create` in `registerTaskSection({ id, order, create })` is called once for each side panel and receives `tabId`, `root` (the element of the “Tasks” view), and `changed()` (redraws). It returns the values below. Sections with an `order` below 50 go above the to-dos.

| Name | When it is called |
|---|---|
| `follow(paneId)` | When a different conversation is in view. `null` if there is none |
| `nodes()` | On each redraw. Return each section as one `<section class="tk-section">`, or an empty list if there is nothing to show |
| `refresh()` | Every second while visible |
| `covering()`, `back()` | If you put another view over `root`, `covering()` returns `true`. Pressing Esc calls `back()`, which returns `true` if it went back |
| `dispose()` | When the side panel closes or the plugin is turned off |

### Rows waiting for an answer, and the new task window

`list()` in `registerWaiting({ id, list, hides })` returns the rows. Return `null` if you haven’t read them yet. While it is `null`, no notifications are sent, and the record of rows you dismissed is kept. If `hides(ask, paneId)` returns `true`, the question in that conversation counts as the same thing, and only one row is shown.

| Value in a row | Meaning |
|---|---|
| `key` | A unique name. It can’t start with `ask:` or `request:` |
| `paneId`, `workspaceId` | Pane and workspace to go to when clicked. `null` if there is none |
| `title`, `text`, `at` | What it is about, the text to show, and when it was asked (milliseconds) |
| `about`, `options`, `link` | Lines of explanation below, answers to click, and a button that opens something outside |
| `reply`, `answer(text)` | Whether it can be answered with text, and the function that sends the answer |

`create` in `registerNewTaskOption({ id, order, create })` receives `settings` (workspace settings), `agent()` (the chosen agent), and `changed()`. It returns `element` (one row), `field` (where Tab goes), and `values(prompt)` (values to pass along when the pane opens). If `problem(prompt)` returns text, the task doesn’t start and the text is shown. Daemon code receives the values with `api.talks.opener("name", …)`.

### Lines added to cards and conversations

`registerTeamRecords({ id, order, refresh, member, missing, button })` adds records of assigned work to the workspace’s dashboard card. While the dashboard is open, `refresh()` is called every 3 seconds, followed by the others. If `refresh()` throws an error, its text appears at the top of the dashboard.

| Name | Returns |
|---|---|
| `member(tabId)` | Values to add to the first conversation in that tab, or `null` |
| `missing(workspaceId)` | Work that is in the records but has no conversation. Each `{ key, paneId, tab, lead, text, at }` becomes an “Interrupted” row. Rows with `lead` set to `true` go at the top |
| `button(workspaceId)` | A `{ text, click }` button next to the card title, or `null` |

Every value in `member` is optional.

| Name | Meaning |
|---|---|
| `text`, `past` | The current step, and a past step to use when there is nothing else to show |
| `since`, `moved_at` | When the work started, and when it last moved forward (milliseconds) |
| `owes` | Whether work is left. If it is `true` and the pane has been quiet for long, it shows as “Stopped for a while” |
| `warning` | `{ while, label, text, at }`. Shown during work if `while` is `"working"`, or while idle if it is `"resting"`. A warning for working time isn’t shown if the pane moved after `at` |
| `file` | The file “View result” opens |
| `menu` | Items to add to the bottom of the row’s right-click menu |

`items(tabId)` in `registerTabMenu({ id, order, items })` returns menu items or a promise of them. `items(text, paneId)` in `registerTextMenu({ id, order, items })` receives the selected text and returns menu items right away. `line(paneId)` in `registerTalkLine({ id, order, line })` returns `{ text, time, title, working }` or `null`. It is called every 0.5 seconds, so answer right away with values you already have.

### Parts of the app

`import { h, patch, pushLayer } from "handler-plugin://local/app.js"` gives you the same parts the app uses. It has things that need to be shared with the app, such as popup layers, shortcuts, the find bar, viewing and editing documents, and values kept by the window. The names are in `packages/app/src/renderer/plugin-parts.ts` and can change between versions. Use `api` for anything it can do.

### Side panel

Adds a tab next to “File” and “Folder” in the side panel beside the conversation.

```js
api.registerSideView({
  id: "notes",
  title: "Notes",
  icon: "file",
  create({ folder }) {
    const element = api.ui.h("div", { class: "plugin-page-body" });
    return { element, render: () => void (element.textContent = folder()) };
  },
});
api.registerAction("side", () => api.ui.openSideView("notes"));
```

`id` uses letters, digits, `_`, and `-`. `order` sets the order among plugin tabs. If `here(tabId)` returns `false`, the view is hidden in that tab. With `first: true`, this view opens instead of “Files” the first time the side panel opens in a tab. `create` is called once for each tab, the first time the view is shown, and receives these values.

| Name | Value |
|---|---|
| `folder()` | The folder the side panel is showing. It follows the Claude pane, so read it again in `render` |
| `tabId` | The tab this side panel belongs to |
| `saved` | The last value `save()` returned, or `null` |
| `host`, `close()` | The same as `api.host`, and a function that closes the side panel |

Only `element` is required. `render()` is called whenever workspaces, tabs, panes, or the folder change while the view is visible. Add `focus()`, `shown(visible)`, `layout()`, `find()`, `handleKey(event)`, `copySelection()`, `save()`, and `dispose()` as needed. `handleKey` and `find` work as they do in screens.

Side views are in the new tab list without any extra work, and “Move to a tab” in the side panel turns one into a tab. In a tab, `tabId` is the tab it was opened from, so it follows the same conversation as in the side panel. Within one window the element is moved as it is and `create` isn’t called again. Return `save()` to continue after the app restarts.

### Search groups

```js
api.registerSearch({
  id: "notes",
  title: "Notes",
  async search(query, signal) {
    const rows = await api.call("find", { query });
    return rows.map((row) => ({ id: row.path, title: row.title, detail: row.line, where: row.folder }));
  },
  open: (item) => api.ui.openFile(item.id),
});
```

Each row shows `title`, `detail` below it, `where` on the right, and the matching `text`. Search starts at two characters. Typing another character aborts the `signal` of the previous search. To show how many results there are in total, return `{ items, total }` instead of a list.

| You can add | Meaning |
|---|---|
| `order` on the group | Below 50, its filter button goes before “Settings and commands” |
| `opened()`, `delay()`, `empty()` on the group | When the search window opens, how many milliseconds to wait after typing, and the text to show when only this group is chosen and nothing has been typed |
| `note`, `marks` on a row | Short text shown first on the right, and words to highlight instead of what was typed |
| `file: { path, line }` on a row | Previews that file on the right when the row is selected |
| `indexing` in the answer | Percent done while an index is being built. With a number, the search runs again every 2 seconds. Return `null` when it is finished |

### Screens in panes

```js
api.registerView("board", (context) => {
  const element = api.ui.h("div", { tabindex: "-1" }, "Contents");
  return { element, focus: () => element.focus(), dispose: () => element.remove() };
});
```

`context` has `pluginId`, `entrypointId`, `params`, `placement`, `paneId`, `popupId`, `host`, `saved`, `close()`, and `changed()`. Add `layout()`, `update(pane)`, `handleKey(event)`, `copySelection()`, `holdsFocus()`, `find()`, `shown(visible)`, and `save()` as needed. When the app is updated or the plugin is reloaded, the value `save()` returned arrives as `context.saved` in the new screen.

### Views that open as tabs

Add a view to the new tab list next to “Terminal” and “Claude”. Write a `[[panes]]` entry with `placement = "tab"` in the manifest and pass `tab` as the third argument of `registerView`.

```toml
[[panes]]
id = "notes"
title = "Notes"
placement = "tab"
```

```js
api.registerView(
  "notes",
  ({ saved, params, changed }) => {
    const field = api.ui.h("textarea", {}, saved?.text ?? params.text ?? "");
    field.addEventListener("input", changed);
    return {
      element: field,
      focus: () => field.focus(),
      tab: () => ({ title: field.value.split("\n")[0] || "Notes", badge: null, kept: { text: field.value } }),
      dispose: () => field.remove(),
    };
  },
  { tab: { title: "Notes", icon: "file", key: "M", order: 20, detail: "Write a short note" } },
);
api.registerAction("new", () => api.ui.openTab("notes", { text: "To do today" }));
```

`key` is the one letter to press in the list. If the letter is taken, another one is used. People can open several tabs, and `factory` is called for each one. Keep values inside `factory`: values in module variables are shared by every tab.

`tab()` returns the tab’s name, the badge next to it, and what to keep. It is read again within half a second after someone uses the tab or you call `context.changed()`. Return `null` while the view is still loading or couldn’t load, so what was kept before isn’t replaced.

| Value | Meaning |
|---|---|
| `title` | Name of the tab. If someone renames the tab, their name is shown |
| `badge` | `{ text, tone }`. `tone` is `"plain"`, `"warning"`, or `"danger"`. Use it for things people need to see in the tab bar, such as a production environment |
| `kept` | What `context.saved` is when the app restarts or a closed tab is opened again. It is written to the session file, so leave out passwords and received data. Up to 512 KB as JSON. Over that, the value kept before stays and people see a notice |

If you also return `save()`, that value arrives when the app is updated. It isn’t written to disk, so use it for things you left out of `kept`, such as results. `shown(visible)` is called when the tab appears or is covered. If `kept` or `save()` carries everything people type, add `data-carried` to the top element. Without it, an update waits while an input has text.

### Appearance

Use the app’s colors so your plugin fits any theme. CSS variables include `--hd-bg`, `--hd-bg-elevated`, `--hd-bg-control`, `--hd-text`, `--hd-text-secondary`, `--hd-separator`, `--hd-accent`, `--hd-hover`, `--hd-red`, `--hd-orange`, `--hd-green`, `--hd-radius`, and `--hd-font-mono`. The full list is under `:root` in `packages/app/src/renderer/style.css`. The classes to use are `plugin-page`, `plugin-page-head`, `plugin-page-body`, and `plugin-button`. CSS applies to the whole window, so start your own class names with the plugin’s name.

## Changing the app itself

### Pieces of the interface

```js
api.registerPart("sidebar.team", {
  place: "wrap",
  when: ({ active }) => active,
  create: ({ props, original }) => ({ element: api.ui.h("div", { class: "my-frame", title: props.title }, original), update(next) {}, dispose() {} }),
});
```

| Key | Meaning |
|---|---|
| `place` | `"replace"` (used if left out), `"wrap"`, `"before"`, `"after"`, `"start"`, or `"end"` |
| `order` | 50 if left out. With `replace`, the highest one shows. With `wrap`, the lowest is innermost |
| `when(props)` | `false` leaves this piece alone |
| `create({ name, props, original, host })` | Called once for each piece. Returns `element`, and optionally `update(props)`, `focus()`, and `dispose()` |

If `create`, `update`, or `when` throws an error, that part is removed and the original comes back. `chat.approval` accepts only `before` and `after`. The approval window is drawn above everything else in the window, and CSS from plugins and themes doesn’t reach it. If CSS still removes it, Handler turns off that plugin or theme, or opens the window again in safe mode when it can’t tell whose CSS it is. The original element of every piece has `data-part="<name>"`, which CSS can use too.

| Name | Piece | `props` |
|---|---|---|
| `title-bar` | The title bar with menus on Windows and Linux | `menus` |
| `sidebar` | The whole menu on the left | `collapsed`, `screen` |
| `sidebar.search` | The search button | `collapsed`, `open()` |
| `sidebar.screen` | Each of Dashboard, Settings, and plugin screens | `id`, `title`, `active`, `count`, `open()` |
| `sidebar.team` | One workspace | `workspaceId`, `title`, `status`, `active`, `open()` |
| `sidebar.agent` | One agent | `paneId`, `title`, `status`, `active`, `open()` |
| `tabs` | The whole tab bar | `workspaceId`, `tabId` |
| `tabs.tab` | One tab | `tabId`, `title`, `status`, `active`, `open()` |
| `tabs.status` | The text on the right of the tab bar | `items` |
| `main` | Everything to the right of the sidebar |  |
| `panes` | The area with the panes | `tabId` |
| `pane.title` | The title of a pane | `paneId`, `title`, `place` |
| `mode-bar` | The line that explains a key mode | `mode` |
| `start` | What shows when no tab is open | `newTeam()` |
| `chat.header` | The line at the top of a conversation | `paneId`, `status` |
| `chat.message` | One message, answer, tool, or picture | `paneId`, `id`, `kind`, `text`, `tool`, `streaming` |
| `chat.activity` | The line shown while an agent works | `paneId`, `status` |
| `chat.input` | The input box | `paneId`, `busy`, `locked`, `text`, `send(text)`, `write(text)`, `stop()` |
| `chat.approval` | The approval window | `paneId`, `title` |
| `dashboard` | The dashboard | `waiting` |
| `dashboard.team` | A workspace’s card on the dashboard | `workspaceId`, `title` |
| `settings` | Settings |  |
| `search` | The search window | `query`, `groups`, `selected`, `setQuery(text)`, `select(key)`, `open(key)`, `close()` |
| `toast` | One notification inside the window | `title`, `body`, `kind`, `open()`, `close()` |

### Interception

`handler(value, next)` gets the value and passes it on with `next(value)`. Not calling `next` stops it. Handlers with a lower `order` come first. One that throws an error is skipped.

| Point | `value` | What to return |
|---|---|---|
| `key` | `{ event, keys }` | `true` if you used the key. Otherwise `next(value)` |
| `action` | `{ id, context }`. Shortcuts that switch by number are `switch_tab:3`, `switch_workspace:3`, and `focus_agent:3`. Search is `search` or `search:chat`. Pass another `id` to `next` to run that action instead, whether it belongs to Handler or to a plugin. A name that doesn’t exist shows an error | |
| `message.send` | `{ paneId, text, images, priority }`. Everything a person writes arrives: the input box, messages to several sessions, answers from the dashboard, notes on approvals, comments on changes, edited messages, an edited plan that starts a fresh conversation, what you write after `/statusline`, and the first text of new tasks and duplicated conversations. `paneId` is `null` for a new conversation that has no pane yet | A promise |
| `message.show` | `{ paneId, text }` | The text to draw, such as `next(value)` |
| `pane.open` | `{ method, params }` for every request that opens a workspace, tab, pane, or conversation, including `plugin.pane.open` | The answer from `next` |
| `notification` | `{ title, body, paneId, kind }` | |
| `menu` | `{ items }` | The items to show |
| `request` | `{ method, params }`, without answers to approvals and names that start with `plugin.`, `client.`, or `server.` | The answer from `next` |

`key`, `message.show`, `notification`, and `menu` don’t wait for promises. If you give `key`, `message.show`, or `menu` an `async` function, or return something other than text from `message.show` or a list from `menu`, only that function is skipped and the error is shown.

What you ask for with `api.request`, `api.call`, or `api.runAction` inside an interceptor doesn’t pass through your own interceptor again. It still passes through those of other plugins.

These points see what happens in this window. Text that the to-do list sends by itself when its turn comes, and text from the command line or other plugins, doesn’t reach `message.send`. For requests from anywhere, use `intercept` in [daemon code](#code-inside-the-daemon).

### Layouts

`create({ part, mountPane, host })` in `registerLayout({ id, title, order, create })` returns `element`, and optionally `render()` and `dispose()`. `part(name)` gives you Handler’s own `"sidebar"`, `"tabs"`, `"panes"`, or `"main"` to put where you like. If several layouts are on, the one with the highest `order` is used. People switch with “Switch to the default layout and back.” A layout turned on after that, or turned off and on again, is used. If `main` isn’t placed, the dashboard and Settings open over the layout.

### Services

`provide("weather", "1.2.0", value)` offers any value. `use("weather", "1.1")` returns it if the first number is the same and the version isn’t older, and `null` otherwise. `onService` calls `listener` with the value when it appears and with `null` when it’s gone. Services in `app.js` and in daemon code are separate.

### Safe mode

“Turn Off All Plugins and Themes” in the View menu (`Cmd+Shift+Option+P`, or `Ctrl+Shift+Alt+P` on Windows and Linux) starts the windows without plugins’ screen code and without themes. Choosing it again turns them back on. Daemon code keeps running, but its `intercept` and the menus from `setMenuBar` rest until then. Handler offers safe mode after it stopped while starting, and `--safe-mode` starts it that way.

## Themes

A theme is a `theme.toml` in the top folder of a plugin, or in `~/.config/handler/themes/<name>/`. A plugin’s theme has the plugin’s ID. People choose themes under “Themes” in Settings or in `config.toml`:

```toml
[theme]
use = ["example.paper", "my-colors"]
night = ["example.deep-sea"]
night_from = "19:00"
night_until = "07:00"
```

Later themes go on top of earlier ones. A plugin shows its theme right away with the same `use` under `[config.theme]`, unless people chose one themselves. Windows change as soon as a file in the folder is saved.

| Section | Values |
|---|---|
| Top level | `name`, `version`, `description`, `base` (`"dark"` or `"light"`), `extends` (ID of a theme to start from), `pixelated`, `css` (a CSS file) |
| `[colors]` | `background` `pane` `panel` `control` `sidebar` `text` `text_soft` `text_faint` `line` `line_soft` `accent` `on_accent` `selection` `hover` `row` `row_selected` `red` `orange` `yellow` `green` `teal` `blue` `purple` `warning` `on_strong` `found` `found_now` `on_found` `knob` `mode_resize` `heading`. Missing ones are made from `text`, `background`, and `accent` |
| `[fonts]` | `text`, `mono`, `heading`, `size` (1 is normal), `files = [{ family, file, weight, style }]` |
| `[shape]` | `round` (0 is square, 1 is normal), `space`, `height`, `line` (px), `shadow`, `flat` |
| `[terminal]` | `background`, `text`, `cursor`, `selection`, `colors` (16 of them), `font`, `size`, `line_height` |
| `[syntax]` | `text` `keyword` `title` `value` `string` `builtin` `comment` `tag` `section` `bullet` `added` `added_back` `removed` `removed_back` |
| `[backgrounds]` | `window` `sidebar` `tabs` `chat` `dashboard` `settings` `search` `side` `start`. A file name, `{ image, color, size, repeat, position, opacity, move, tile, seconds, steps }`, or a list of them from back to front |
| `[parts.<name>]` | See below |
| `[icons]`, `[status]` | A file name or `{ image, frames, seconds, size, tint }`. Names for `status` are `working` `done` `waiting` `limit` `idle` `unknown` |
| `[cursors]` | `default` `pointer` `text` `grab` `grabbing` `zoom-in` `zoom-out` `col-resize` `row-resize`, each `{ image, x, y }` |
| `[sounds]` | `send`, `done`, `request`, `volume` |
| `[scrollbar]` | `width` `thumb` `thumb_hover` `track` `round` `thumb_image` `track_image` `slice` |
| `[title_bar]` | `height`, and `symbols` for the color of the window buttons on Windows and Linux |
| `[motion]` | `speed` (0 stops all movement), `appear` (`none` `fade` `pop` `slide`), `press`, `spin_steps` |
| `[stage]` | `height` `ground` (how many px from the bottom the characters stand) `image` `tile` `color` `walk_seconds`, and `[stage.actors]` with `working` `done` `waiting` `limit` `idle` |
| `[texts.<language>]` | Handler’s own text, with the keys from `packages/shared/src/locales` |
| `[tokens]` | Any value in `packages/app/src/renderer/tokens.css` without the `--`, such as `hd-space-8 = "10px"` |

Names for `parts`: `sidebar` `menu_item` `menu_search` `team` `tabs` `tab` `pane` `pane_title` `button` `button_main` `button_danger` `icon_button` `input` `switch` `badge` `key` `bubble_me` `bubble_ai` `tool` `code` `composer` `send` `chat_header` `todo` `notice` `card` `row` `menu` `dialog` `approval` `search` `toast` `bar` `bar_fill` `table` `page` `settings` `settings_menu` `settings_item` `footer` `waiting` `switch_knob` `chat_note` `time` `inline_code` `terminal`.

`page` is the dashboard, and `settings_menu` and `settings_item` are the menu on the left of Settings and its buttons. What you leave out of `settings_item` comes from `menu_item`. `footer` is the row at the bottom of a screen, `waiting` a row waiting for an answer in the dashboard, `chat_note` the dates and notes between messages, and `time` when a message was sent. `terminal` takes only borders and spacing.

Values for each: `image`, `hover`, and `on` (nine-slice pictures), `slice`, `width`, `outset`, `repeat`, `fill`, `hover_fill`, `on_fill`, `text`, `text_soft`, `on_text`, `line`, `border`, `round`, `shadow`, `padding`, `margin`, `height`, `font`, `size`, `weight`. Numbers are px. With an `image`, `fill` isn’t painted: it tells Handler the color of the picture, so text on it stays readable.

Unknown names are skipped, and “Themes” in Settings shows their line. After a syntax error, windows keep the last look that could be read. The names for `icons` are all in [Pixel quest’s `theme.toml`](../examples/plugins/pixel-quest/theme.toml).

Text in the approval window, plans, and the folder trust window can’t be changed. “Allow” and “Deny” always keep a plain background and a contrast of at least 4.5, and Handler also corrects colors of the command, plan, and changes shown there. CSS from themes and plugins doesn’t reach these windows. `approval` and `code` pass on only colors, `image`, `slice`, `width`, and `repeat`, and the rest of the theme only its colors, text size, and corners. Letters there are always the system’s, because a font file can draw any letter as another one.

A value with a backslash, a bracket or quote that isn’t closed, or one that doesn’t fit its name (such as `round = "red"`) is skipped and listed in “Themes.”

## Methods

Calling `api.call("greet", { hour: 9 })` makes the daemon run `command`. The working folder is the plugin folder.

| What | Form |
|---|---|
| Input | `params` arrives on standard input as one line of JSON |
| Output | Write one JSON value to standard output. Writing nothing means `null` |
| Failure | Exit with a code other than 0. Text on standard error becomes the error text of `api.call` |
| Limits | 8 MB of output, `timeout_ms`, and 32 at the same time across all plugins |

After the time limit, the daemon sends SIGTERM, then SIGKILL 2 seconds later. Other text mixed into standard output can’t be read as JSON, so write logs to standard error.

Other programs call a method through the daemon socket as `ext.<plugin ID>.<method>`. The result is `{ "type": "plugin_method_result", "result": … }`.

Every plugin command gets these environment variables.

| Name | Value |
|---|---|
| `HANDLER_LANGUAGE` | The current language, such as `ko` or `en` |
| `HANDLER_PLUGIN_ID` | Plugin ID |
| `HANDLER_PLUGIN_ROOT` | Plugin folder |
| `HANDLER_PLUGIN_CONFIG_DIR` | Folder for settings |
| `HANDLER_PLUGIN_STATE_DIR` | Folder for state and caches. The plugin folder is replaced on update, so write files in these two folders |
| `HANDLER_PLUGIN_SETTINGS_JSON` | `[[settings]]` values |
| `HANDLER_PLUGIN_CONTEXT_JSON` | The current workspace, tab, and pane, the selected text, and the clicked URL |
| `HANDLER_WORKSPACE_ID`, `HANDLER_TAB_ID`, `HANDLER_PANE_ID` | The current workspace, tab, and pane. Left out if there is none |
| `HANDLER_BIN_PATH`, `HANDLER_SOCKET_PATH` | The `handler` command and the daemon socket. `HANDLER_BIN_PATH` may be missing in development builds |
| `HANDLER_PLUGIN_ACTION_ID` | When run as an action |
| `HANDLER_PLUGIN_ENTRYPOINT_ID` | When run as `command` or `data` in `[[panes]]` |
| `HANDLER_PLUGIN_EVENT`, `HANDLER_PLUGIN_EVENT_JSON` | When run by an event |
| `HANDLER_PLUGIN_CLICKED_URL`, `HANDLER_PLUGIN_LINK_HANDLER_ID` | When run by a link |

## Code inside the daemon

Use this for work that `[[methods]]` can’t do because it starts a new command on every call: keeping values in memory, listening to events, or adding text to conversations.

```js
export function activate(api) {
  let count = 0;
  api.registerMethod("counter.add", ({ by }) => ({ type: "counter", count: (count += by) }), { lane: "counter" });
  api.events.on("tab.created", () => (count += 1));
  api.onDispose(() => api.log("done"));
}
```

Bundle it into one file. Don’t `import` Handler’s modules. Use them only through `api`. Types are in `@handler/shared/plugin-daemon`.

| Name | What it does |
|---|---|
| `id`, `root`, `paths` | Plugin ID, its folder, and the folders for settings (`config`), state (`state`), the session (`session`), and Handler’s settings (`handlerConfig`) |
| `registerMethod(name, fn, options)` | Adds a daemon method. The name is used as it is, and an existing name throws an error. Screens call it with `api.request("name", params)`, and shells through the socket |
| `events.publish(name, data)` | Publishes an event listed in `events` under `[daemon]` |
| `events.on(name, fn)` | Listens to a daemon event, with names such as `pane.created`. `app.quitting` arrives when the app quits |
| `events.onWindow(fn)` | Gets `{ clientId, attached }` when a window connects or disconnects |
| `talks.attach(guest)` | Joins every conversation to add text and follow what happens in it |
| `talks.get(paneId)` | One conversation. `facts()` (status, folder, limits, usage, background work), `messages()`, `saidByUser(line)`, `say(text, typedByPerson)` |
| `talks.rules(fn)` | Adds text to the conversation’s system prompt. Open conversations get changes with the next message |
| `talks.opener(name, { check, opened })` | Receives the value with the same name that came with `agent.ui.open` when a pane opens. If `check` throws an error, the pane doesn’t open |
| `pane(paneId)`, `panes()` | Information about panes |
| `request(method, params)` | Calls another daemon method. It counts as a call from outside a window |
| `tables(name)`, `onPluginsChanged(fn)` | Reads tables with that name from the manifests of other plugins that are on, and listens for plugin changes |
| `teamSettings(workspaceId)`, `registerTeamSetting(key, read)` | Reads workspace settings and adds an entry. If `read` returns `undefined`, the entry is removed |
| `storage` | JSON values that survive a restart: `get(key)`, `set(key, value)`, `delete(key)`, `keys()` |
| `schedule(name, when, run)` | Runs something every `{ every: <ms> }` (at least 1000) or at `{ at: "09:30" }` each day |
| `intercept(method, handler, { order })` | Steps in before a daemon method, wherever the request comes from. `handler` gets `({ method, params, clientId }, next)`. Names that start with `plugin.`, `client.`, or `server.`, and answers to approvals, can’t be intercepted. What the handler asks for with `request` doesn’t pass through it again |
| `registerAgent({ id, name, command, args, login, install, protocol, env, files, connect })` | Adds an agent. `protocol` is `"acp"` (the default), `"codex"`, or `"pi"`. `env` adds environment variables. `files` lists instruction and settings files that people can edit from the pane. A `command` or argument that starts with `./` is in the plugin folder. With `connect(config, host)`, your plugin talks to the agent itself and returns an `AgentLink`. Every function you put on it, such as `steer`, `fork`, `forkAt`, `aside`, `mcp`, `addFolder`, or `remote`, turns on the matching button. The types are in `@handler/shared/agent-link` |
| `registerAgentProfiles(agent, profiles)` | Lets one agent’s panes run with different accounts. `has(name)` says whether an account exists, and `environment(name, env)` returns the environment for it. The app script uses the function of the same name to show the list |
| `registerPaneKind(entrypoint, { opened(pane) })` | Called for each open pane of that view. The function it returns is called when the pane closes |
| `provide`, `use`, `onService` | [Services](#services) between plugins’ daemon code |
| `registerTabRoles(fn)` | Decides the role of tabs. The function receives `{ workspaceId, label }` and returns `{ rank, name }` or `null`. `rank` is `"lead"` or `"member"`. If your rule changes, undo the registration and register again |
| `registerTalkPatterns(patterns)` | Regular expressions that recognize messages from other sessions and commands that wait. See [How conversations are read](#how-conversations-are-read) |
| `registerUsageSource({ read })` | Gives Handler usage data that Claude sessions don’t report. `read(refresh)` returns `{ api, api_age_seconds, latest, profiles }`, typed as `UsageReport` in `plugin-daemon.ts`. Handler shows whichever is newer, this or what sessions reported |
| `registerClaudeProfiles(profiles)` | Lets Claude panes start with another Claude configuration folder. `has(name)`, `environment(name, env)`, and `prepare(name, folder)` are required. `forNewPane`, `limited`, and `connectorPage` are optional. Handler has no profiles of its own. Don’t collect, store, or pass on Claude credentials. People sign in with the `claude` command |
| `claudeSessions()`, `usageOf(profile)` | Claude conversations with their profile, limit, and background tasks, and the last usage a profile received |
| `environment()` | Environment variables to give commands you run |
| `config()`, `section(section)`, `onConfig(fn)` | Handler settings, one section of them, and when they change |
| `terminal(paneId)` | The `pid` of the process in the pane, the time of its last output `activeAt`, the environment variables given when it opened `env`, `write(text)` and `paste(text)` to enter text, `read(lines)` for the last lines, and `lastCommand()` for the last command typed. Commands are recorded only for zsh in workspaces that aren’t teams. `null` if the pane has ended |
| `spawn(file, args, options)` | Runs a JavaScript file from the plugin folder in another process. Options are `env`, `ipc`, and `background` |
| `worker(file, data)` | Runs a file from the plugin folder in a thread |
| `t(key, values)`, `language()` | Text from this plugin’s translation files, and the current language. The language can change, so call them each time you need the text |
| `snapshot()`, `userName()`, `log(text)` | The current workspaces, tabs, and panes, your name, and a line in the daemon log |
| `onDispose(fn)` | Called when the plugin is turned off or its file changes. The function `activate` returns is called too |

A method’s function receives `(params, { clientId, gone })`. `clientId` is `null` unless a window called it, and `gone()` tells you whether the caller disconnected. An object with a `type` is returned as the answer as it is. Other values are wrapped as `{ type: "plugin_method_result", result }`. If you put a `code` of lowercase letters and `_` on an error, the answer uses that code.

| Option | Meaning |
|---|---|
| `lane` | Requests from one window in the same lane run one at a time. Pass a function to choose the lane from the params. By default each method has its own lane |
| `together` | `true` runs requests at the same time without waiting |
| `windowOnly` | `true` accepts only calls from a window of the Handler app. On macOS the daemon checks that the process on the socket is the app installed with it. On Windows and Linux the window proves it with a pass the daemon gave it at launch. Calls are refused when this fails and when the window is connected from another computer |

Mistakes in daemon code don’t interrupt panes or conversations.

- Errors in registered functions, timers, and child processes are caught and written to the error log.
- If `activate` fails or doesn’t finish within 10 seconds, only that plugin’s daemon code is turned off, and “Plugins” in Settings shows why.
- If code runs for about 10 seconds without returning, the daemon is restarted. Terminals and agents carry on because another process holds them. The new daemon doesn’t load that plugin’s daemon code again until you turn the plugin off and on or its file changes. Do long calculations in `worker` or `spawn`.

### Tab roles

The role is in `role` of `TabInfo` and is sent to windows and the socket. Without roles, the first conversation in a workspace counts as the lead.

| `rank` | What changes |
|---|---|
| `lead` | It goes at the top of the workspace’s card, and the line under the workspace name and messages from plugins use this conversation. Screens and pull requests made by members are shown with it |
| `member` | A question at the end of its answer doesn’t join the rows waiting for an answer, and notification titles use only the tab name. When the 5-hour limit resets, it continues together with the lead |

### How conversations are read

If you use a tool that lets sessions message each other, pass regular expressions so those messages don’t look like yours. Register them in both the daemon and the window.

| Name | Meaning |
|---|---|
| `sent` | The start of a message from another session. Matched against the text between `[` and `]` |
| `waiting` | A command that waits for messages from other sessions. It doesn’t count as work even when it runs in the background |
| `watching` | Names of background tasks that only watch. They don’t count as work |
| `routine` | Sentences to leave out when an answer is shortened to one line |

## Translations

Put text in `locales/<language>.json` in the plugin folder. Without the folder, the plugin runs untranslated. Text missing in the current language comes from `en.json`.

To change Handler’s own text, put `app-locales/<language>.json` in the plugin folder with the keys from `packages/shared/src/locales`. Text in the approval window can’t be changed. It applies while the plugin is on, and open windows are redrawn when it changes.

```json
{
  "manifest.name": "Greeting",
  "manifest.actions.open.title": "Open greeting",
  "greeting.again": "Run again",
  "greeting.count": "Called {count} {count#time|times}"
}
```

Text that starts with `manifest.` is shown instead of the text in `handler-plugin.toml`. Text in `herdr-plugin.toml` isn’t replaced.

| Key | Replaces |
|---|---|
| `manifest.name`, `manifest.description` | The plugin’s name and description |
| `manifest.actions.<id>.title`, `.description` | Actions. `panes` and `link_handlers` work the same way |
| `manifest.settings.<key>.title`, `.description` | Settings |
| `manifest.settings.<key>.options.<value>` | Names of choices |

Read the rest with `api.t("greeting.count", { count: 3 })` in `app.js` and daemon code. Programs run as commands check `HANDLER_LANGUAGE` and read the files themselves. Plural forms and other placeholders are described in [CONTRIBUTING.md](../CONTRIBUTING.md#translations). When the language changes, the window reloads your plugin, and the values you returned from `save()` carry over.

## Install and share

| Command | What it does |
|---|---|
| `handler plugin link <folder>` | Uses your folder where it is |
| `handler plugin unlink <ID>` | Removes it from the list. The folder stays |
| `handler plugin install <owner>/<repository>[/folder] [--ref <tag>]` | Downloads from GitHub. Shows every command it will run and asks first |
| `handler plugin update [<ID>]`, `uninstall <ID>` | Downloads again, or removes a downloaded plugin |
| `handler plugin enable <ID>`, `disable <ID>` | Turns it on or off. You can also do this under “Plugins” in Settings |
| `handler plugin list`, `settings <ID>`, `config-dir <ID>` | The list, the current settings, and the settings folder |
| `handler plugin action invoke <ID>.<action>` | Runs an action. An action without a `command` runs in the open Handler window, and fails with `plugin_action_needs_app` when no window is open |

## Permissions

- **Commands** (`methods`, `actions`, `events`, `startup`, `build`, `data`) run as your account. They can use your files, the network, and any CLI you’re signed in to.
- **Daemon code** runs inside the daemon with the same permissions.
- **`app.js`** can call every daemon method. That includes typing into terminals and reading conversations.
- Handler protects the approval window from being covered or reworded with CSS and pictures. It can’t stop an `app.js` that means harm. Such code can answer an approval itself or draw a window that looks the same.
- Handler doesn’t block plugin requests or ask about them. Before installing, read the commands `handler plugin install` shows and the code in the repository.
- `app.js` can’t send requests directly to outside addresses. The window’s security policy blocks them. If you need the network, make a method.
- The app serves every kind of file in the plugin folder to the window, except hidden files and links that lead outside the folder.
- Windows connected to Handler on another computer don’t load `app.js`.

## herdr plugins

Plugins made for herdr work without changes. All they need is a `herdr-plugin.toml`.

```sh
handler plugin install <owner>/<repository>[/folder]
handler plugin install <owner>/<repository> --ref <commit or tag>
handler plugin link <folder>
```

Before installing, Handler shows every command it will run and asks first. Add shortcuts to `config.toml`.

```toml
[[keys.command]]
key = "prefix+l"
type = "plugin_action"
command = "example.layout.apply"
```

To bring over plugins you installed in herdr, run `handler import herdr`. Their settings and saved data come along. If you only `link` a folder, its settings don’t, so copy them to the folder that `handler plugin config-dir <ID>` prints.

### What works as it is

- Every entry in `actions`, `events`, `startup`, `build`, `panes`, and `link_handlers`. Invalid values are rejected with the same error codes as herdr.
- Panes open as `overlay`, `popup`, `split`, `tab`, or `zoomed` with a terminal program inside. A popup passes every key to the program, including Esc, and closes when the program ends or calls `popup.close`.
- Commands and panes of plugins added with `herdr-plugin.toml` get the same `HERDR_*` environment variables as in herdr, with the same values as their `HANDLER_*` counterparts. The `herdr` command and `$HERDR_BIN_PATH` inside them reach Handler. Terminal panes that the plugin opens with the `herdr` command or the socket (`pane split`, `tab create`, `workspace create`, `worktree create`, `layout apply`) also get `HERDR_ENV`, `HERDR_SOCKET_PATH`, `HERDR_BIN_PATH`, `HERDR_CONFIG_PATH`, and the pane, tab, and workspace IDs. Panes you open, panes you split from those, schedules, shell commands run by shortcuts, and plugins added with `handler-plugin.toml` don’t get them. Typing `herdr` there runs the herdr you installed separately.
- Conversation panes and the agents in them don’t get `HERDR_*`, even if a plugin opened them. Programs that check `HERDR_PANE_ID` inside a conversation need to check `HANDLER_PANE_ID` as well.
- Handler knows which plugin opened a pane by reading `HERDR_PLUGIN_ID` from the environment of the process that sent the request. This works only on macOS, and not for programs that exit right away without waiting for the answer.
- `$HERDR_PLUGIN_CONTEXT_JSON` contains only entries that have a value.
- Kitty graphics. Programs that draw images work in terminal panes and popups. To turn this off, add `kitty_graphics = false` under `[terminal]` in `config.toml`. Images sent through shared memory (`t=s`) work on Linux. On macOS, add `shared_memory_images = true` under `[terminal]`. Handler then runs `osascript` as a helper to read them.

### Differences

| What | herdr | Handler |
|---|---|---|
| Config file | `~/.config/herdr/config.toml` | `~/.config/handler/config.toml`. Plugins get this path as `HERDR_CONFIG_PATH`. Plugins that ignore the variable and read `~/.config/herdr` directly don’t see Handler’s settings |
| Plugin settings and state folders | `~/.config/herdr/plugins/config`, `~/.local/state/herdr/plugins` | `~/.config/handler/plugins/config`, `~/.local/state/handler/plugins`, passed as `HERDR_PLUGIN_CONFIG_DIR` and `HERDR_PLUGIN_STATE_DIR` |
| Opening links | Ctrl-click | Ctrl-click or Cmd-click |
| Same ID as a plugin packaged with the app | None | `install` refuses it. Remove the packaged one with `handler plugin uninstall <ID>`, then install again. A packaged plugin you removed doesn’t come back when you reopen the app. `handler.side`, `handler.search`, and `handler.clone` are parts of Handler itself, so no plugin can use those IDs |

`min_herdr_version` is accepted up to 0.9.5. Plugins that need a newer herdr can’t be installed.

`app`, `methods`, `settings`, `config`, `aliases`, `plugin_aliases`, and `key` on actions are read only from `handler-plugin.toml`. To give one plugin both a herdr terminal screen and a Handler screen, include both files. Handler reads `handler-plugin.toml` first.
