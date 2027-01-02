# Build a Handler plugin

English · [한국어](plugin-guide.ko.md)

Handler is a small core with a lot of places to plug into. A plugin can add a screen, a tab, a shortcut, a shell command, or a background job. It can also replace any piece of the interface, rearrange the whole window, or run a 3D game in a pane. The app itself doesn’t change, and nothing needs to be compiled.

This guide teaches by building. To look something up later, use the [plugin reference](plugins.md), which lists every key and function.

It’s written for Handler 0.2.0. What 0.1.0 doesn’t have is marked (0.2.0), or the start of the part says so.

| You want to | Go to |
|---|---|
| Have something running in the next 5 min | [Your first plugin](#your-first-plugin) |
| Know what goes where | [How a plugin is put together](#how-a-plugin-is-put-together) |
| Find the right place for an idea | [Which place do I need?](#which-place-do-i-need) |
| Make Handler look and work like another app | [Rebuild the whole app](#rebuild-the-whole-app) |
| Copy a small working example | [Places in the window](#places-in-the-window), [Places outside the window](#places-outside-the-window) |
| Add settings, shortcuts, or translations | [Things every plugin needs](#things-every-plugin-needs) |
| Find out why it doesn’t work | [Debug](#debug) |
| Share it | [Publish and update](#publish-and-update) |
| Know what a plugin is allowed to do | [Permissions and security](#permissions-and-security) |
| Read complete plugins | [Examples](../examples/README.md) |

## Your first plugin

You’ll make a die you can roll from the menu, a shortcut, and a button. All you need is Handler and a terminal pane inside it. The commands below are for macOS and Linux. On Windows, create the same two files in an editor.

### 1. Make the folder

A plugin is a folder with a manifest, `handler-plugin.toml`, and usually a script, `app.js`.

```sh run=first
mkdir -p ~/dice
cd ~/dice

cat > handler-plugin.toml <<'END'
id = "my.dice"
name = "Dice"
version = "0.1.0"
platforms = ["macos", "linux", "windows"]

[app]
script = "app.js"
END

cat > app.js <<'END'
export function activate(api) {
  const { h } = api.ui;

  api.registerScreen({
    id: "main",
    title: "Dice",
    icon: "sparkle",
    create() {
      const face = h("p", { style: "font-size: 64px; margin: 0 0 16px" }, "?");
      const roll = () => (face.textContent = String(1 + Math.floor(Math.random() * 6)));
      const button = h("button", { class: "plugin-button", type: "button", onclick: roll }, "Roll");
      return { element: h("div", { class: "plugin-page-body" }, face, button) };
    },
  });
}
END
```

### 2. Turn it on

```sh run=first
handler plugin check ~/dice
handler plugin link ~/dice
```

`check` ends with `no problems`. After `link`, “Dice” is in the menu on the left. Click it, then click “Roll.”

![The Dice screen after one roll](../examples/images/en/guide-first.png)

`link` uses the folder where it is, so this is the copy you keep editing. You don’t need to reopen the app.

### 3. Change it while it runs

Open `app.js` in any editor, change `* 6` to `* 20`, and save. Handler reloads the plugin in about half a second. Or do it from the terminal:

```sh run=first
sed -i.bak 's/\* 6)/* 20)/' ~/dice/app.js
```

Roll again. You now have a 20-sided die.

### 4. Add a shortcut and a setting

Add an action and a setting to the manifest. An action is something people can run from search or with a shortcut.

```sh run=first
cat >> ~/dice/handler-plugin.toml <<'END'

[[actions]]
id = "roll"
title = "Roll the dice"
key = "prefix+u"

[[settings]]
key = "sides"
title = "Sides"
type = "number"
default = 6
END

cat > ~/dice/app.js <<'END'
export function activate(api) {
  const { h } = api.ui;
  const roll = () => 1 + Math.floor(Math.random() * api.settings.get("sides"));

  api.registerScreen({
    id: "main",
    title: "Dice",
    icon: "sparkle",
    create() {
      const face = h("p", { style: "font-size: 64px; margin: 0 0 16px" }, "?");
      const show = () => (face.textContent = String(roll()));
      const button = h("button", { class: "plugin-button", type: "button", onclick: show }, "Roll");
      return { element: h("div", { class: "plugin-page-body" }, face, button) };
    },
  });

  api.registerAction("roll", () => api.ui.toast(`You rolled ${roll()}`));
}
END
```

Press `Ctrl+B`, then `U`. A notice with your roll appears in the corner. Press `Shift` twice and type “roll” to find the same action in search. Open Settings, choose “Plugins,” and change “Sides” to 100.

![A notice with the roll](../examples/images/en/guide-first-action.png)

### 5. Turn it off

```sh run=first
handler plugin disable my.dice
handler plugin enable my.dice
```

Turning a plugin off removes everything it added. `handler plugin unlink my.dice` takes it off the list and leaves your folder alone.

That’s the whole loop: edit, save, look. Everything below is more places to put things.

Next time, `handler plugin new my.idea ~/my-idea --kind screen` writes the files for you. `--kind` needs Handler 0.2.0. The kinds are `screen` (used if you leave it out), `theme`, `game`, `command`, and `wrap`.

## How a plugin is put together

### Three places your code can run

| Part | In the manifest | Runs in | Use it for |
|---|---|---|---|
| Window | `[app]` | Each Handler window, like a web page | Anything people see |
| Commands | `[[methods]]`, `[[actions]]`, `[[events]]`, `[[startup]]`, `[[panes]]` with `command` | A new process each time | Reading files, running programs, using the network. Any language works |
| Daemon | `[daemon]` | The background process that keeps your terminals alive | Work that goes on while no window is open, state in memory, conversations |

They’re separate for good reasons:

- **The window is a browser page.** It can’t read files or start programs by itself, and it goes away when you close it. That makes it safe to reload your plugin on every save.
- **Commands start fresh.** A crash or a leak ends with the process. You can write one in Python and the next in Go.
- **The daemon never stops.** Your terminals live there. Code in it can do the most and deserves the most care. Handler catches errors, turns off a plugin that fails to start, and restarts the daemon if a plugin blocks it for about 10 seconds, but long work still belongs in another process.

Start with the window. Add a method when you need a file or a program. Reach for the daemon only when something has to keep running or remember.

### Files

```text
my-plugin/
  handler-plugin.toml    what the plugin contains
  app.js                 window code, exports activate(api)
  style.css              its look
  theme.toml             a theme
  daemon.js              daemon code, exports activate(api)
  find.py                a command, in any language
  locales/en.json        texts
  locales/ko.json
```

Only the manifest is required. A theme can do without methods, and a terminal game can do without `app.js`.

`app.js` is an ES module that the window loads as it is. Split it with `import "./other.js"`. To use npm packages, bundle them into one file first.

### The whole manifest

This is a manifest with every table Handler knows. Yours will have three or four of them. `handler plugin check` accepts it as written.

```toml plugin=manifest file=handler-plugin.toml whole
id = "guide.manifest"
name = "Every table"
version = "1.2.0"
description = "One line shown in Settings"
platforms = ["macos", "linux", "windows"]
min_handler_version = "0.2.0"
requires = ["git"]
aliases = ["guide.old-name"]

[plugin_aliases]
"someone.gone" = "guide.manifest"

[pane.env]
GUIDE_PANE = "${HANDLER_PANE_ID}"

[pane.claude_flags]
"--handler-old" = "--handler-new"

[app]
script = "app.js"
style = "style.css"

[daemon]
script = "daemon.js"
events = ["garden.changed"]
tables = ["garden_plants"]

[[methods]]
id = "list"
command = ["git", "--version"]
timeout_ms = 5000

[[commands]]
name = "garden"
script = "command.js"
help = "Look after the garden"

[[actions]]
id = "open"
title = "Open the garden"
description = "Shows every plant"
key = "prefix+shift+f"
config_key = "guide_garden"
contexts = ["global"]

[[panes]]
id = "garden"
title = "Garden"
placement = "popup"
width = "70%"
height = 30

[[link_handlers]]
id = "plant"
title = "Open a plant"
pattern = '^https://plants\.example\.com/\d+$'
action = "open"

[[events]]
on = "tab.created"
command = ["git", "--version"]

[[startup]]
command = ["git", "--version"]

[[build]]
command = ["git", "--version"]

[[settings]]
key = "season"
title = "Season"
description = "Changes the colors"
type = "select"
default = "spring"
options = ["spring", { value = "autumn", label = "Fall" }]

[[config_keys]]
section = "garden"
key = "folder"
type = "text"
title = "Garden folder"
folder = true

[config.ui]
mouse_scroll_lines = 5
```

| Entry | Meaning |
|---|---|
| `id`, `name`, `version` | Required. Use `yourname.feature` for the ID and never change it: settings and shortcuts belong to it |
| `description`, `platforms`, `min_handler_version` | Shown in Settings, and where the plugin can be installed |
| `requires` | Programs that must exist. If one is missing, the plugin stays off and Settings says which |
| `aliases`, `[plugin_aliases]` | Old names that should keep working after you rename a plugin |
| `[pane.env]`, `[pane.claude_flags]` | Environment variables for new panes, and other names for Handler’s options on Claude panes |
| `[app]`, `[daemon]` | Your code. `events` are the events your daemon code publishes, `tables` the tables it reads from other plugins |
| `[[methods]]` | Commands your screens call with `api.call` |
| `[[commands]]` | New `handler` commands |
| `[[actions]]` | Things to run from search or a shortcut |
| `[[panes]]` | Tabs, popups, and terminal programs |
| `[[link_handlers]]` | Links in terminals that run one of your actions |
| `[[events]]`, `[[startup]]`, `[[build]]` | Commands run on an event, when the daemon starts, and after downloading |
| `[[settings]]` | Values people change under “Plugins” in Settings |
| `[[config_keys]]` | New entries in `config.toml` |
| `[config.*]` | Defaults for Handler’s own settings. What people wrote in `config.toml` wins |
| Any other table | Data for other plugins |

Every key of every table is in the [reference](plugins.md#manifest).

## Which place do I need?

| I want to… | Use | See |
|---|---|---|
| Show something big that people open on purpose | `registerScreen` | [A screen in the menu](#a-screen-in-the-menu) |
| Show a summary people see every day | `registerSection`, `registerDashboardPage` | [The dashboard](#the-dashboard) |
| Show something about the folder I’m working in | `registerSideView` | [The side panel](#the-side-panel) |
| Open several of the same thing, or keep one next to a terminal | `registerView` with `tab` | [A tab](#a-tab) |
| Ask something and go away | `registerView` in a popup, `api.ui.prompt`, `api.ui.confirm` | [A popup](#a-popup) |
| Keep one short fact in sight | `setTabBarItem`, `setStatus`, `setScreenBadge` | [Small signs](#small-signs) |
| Make my things easy to find | `registerSearch` | [Search](#search) |
| Act on a tab or on selected text | `registerTabMenu`, `registerTextMenu` | [Right-click menus](#right-click-menus) |
| Say something about a workspace | `registerTeamWork`, `registerTeamRecords` | [Workspaces in the sidebar and dashboard](#workspaces-in-the-sidebar-and-dashboard) |
| Ask people a question they can answer later | `registerWaiting` | [Questions that wait](#questions-that-wait) |
| Add to an agent’s conversation | `registerTaskSection`, `registerTalkLine` | [Next to a conversation](#next-to-a-conversation) |
| Add a choice when a task starts | `registerNewTaskOption` with `talks.opener` | [The new task window](#the-new-task-window) |
| Give each workspace its own value | `registerTeamField` with `registerTeamSetting` | [Workspace settings](#workspace-settings) |
| Build a richer settings page | `registerSettingsPage` | [A settings page](#a-settings-page) |
| Keep some terminals out of the workspace list | `registerWorkspaceKind` | [Another kind of workspace](#another-kind-of-workspace) |
| Change or wrap a piece of Handler itself | `registerPart` | [Replace or wrap any piece](#replace-or-wrap-any-piece) |
| Change or stop what happens | `intercept` | [Step in before something happens](#step-in-before-something-happens) |
| Arrange the window differently | `registerLayout` | [A layout of your own](#a-layout-of-your-own) |
| Show a terminal somewhere else, or as a picture | `mountPane`, `mirrorTerminal` | [Terminals anywhere](#terminals-anywhere) |
| Make a game or anything with 3D and sound | `registerView` with a canvas | [Games in a pane](#games-in-a-pane) |
| Change colors, spacing, or Handler’s own words | `theme.toml`, `app-locales` | [Looks and words](#looks-and-words) |
| Run a terminal program, also over ssh | `[[panes]]` with `command` | [A terminal program](#a-terminal-program) |
| Read files, run programs, use the network | `[[methods]]` | [Methods](#methods) |
| React when something happens | `[[events]]`, `onEvent`, `api.events.on` | [Events](#events) |
| React to a click on a link in a terminal | `[[link_handlers]]` | [Links in terminals](#links-in-terminals) |
| Add a shell command | `[[commands]]` | [A `handler` command](#a-handler-command) |
| Keep working with no window open | `[daemon]` | [Code inside the daemon](#code-inside-the-daemon) |

## Places in the window

Each part below has the smallest code that works. To try one, replace `app.js` in your Dice folder with it and add the manifest lines, if there are any, to the end of `handler-plugin.toml`. The repository’s tests turn on every plugin in this guide.

Three things are true everywhere:

- Every `register…` and `set…` function returns a function that undoes it. You rarely need it, because turning the plugin off undoes everything.
- `h(tag, props, ...children)` makes an element. Write listeners as `onclick`. To redraw, build the new elements and call `api.ui.patch(target, nodes)`. It keeps focus and scroll position.
- Places with an `order` below 50 go before Handler’s own, and the rest after.

### A screen in the menu

A full page with its own item in the menu on the left. `create` runs once, the first time someone opens it. `opened` runs every time.

```js plugin=screen file=app.js
export function activate(api) {
  const { h } = api.ui;

  api.registerScreen({
    id: "plants",
    title: "Plants",
    icon: "sparkle",
    order: 30,
    create({ saved }) {
      let count = saved ?? 2;
      const text = h("p");
      const draw = () => {
        text.textContent = `${count} plants need water`;
        api.setScreenBadge("plants", { count, title: text.textContent });
      };
      const water = () => {
        count = Math.max(0, count - 1);
        draw();
      };
      draw();
      return {
        element: h(
          "div",
          { class: "plugin-page" },
          h("header", { class: "plugin-page-head" }, h("h1", {}, "Plants")),
          h("div", { class: "plugin-page-body" }, text, h("button", { class: "plugin-button", type: "button", onclick: water }, "Water one")),
        ),
        handleKey: (event) => event.key === "w" && (water(), true),
        save: () => count,
      };
    },
  });
}
```

![A screen with a badge in the menu](../examples/images/en/guide-screen.png)

- Use the `plugin-page`, `plugin-page-head`, and `plugin-page-body` classes. Without the head, your content starts under the window buttons and the window can’t be dragged there.
- `menuBar: true` also lists the screen in the View menu. To add commands of your own to the menu bar, use `api.setMenuBar([{ label: "Water everything", run: water }])` (0.2.0).
- **Common mistake:** loading data in `create` only. The screen shows old data the second time. Load in `opened`.
- **Common mistake:** returning `true` from `handleKey` for every key. That swallows Handler’s shortcuts, so return it only for keys you used.

### The dashboard

`registerSection` adds a block to the dashboard’s first page. `registerDashboardPage` adds a page to the row at the top.

```js plugin=dashboard file=app.js
export function activate(api) {
  const { h } = api.ui;
  const PLANTS = [["Fern", "Likes shade"], ["Cactus", "Water once a month"]];

  api.registerSection("dashboard", {
    id: "plants",
    title: "Plants",
    order: 10,
    create({ dashboard }) {
      const row = ([name, note]) => dashboard.row(`plant:${name}`, "", () => dashboard.showPanel(name, "", h("p", { style: "padding: 16px" }, note)), name);
      return { element: h("div", {}, ...PLANTS.map(row)) };
    },
  });

  api.registerDashboardPage({
    id: "calm",
    title: "Calm",
    create() {
      const element = h("div", { style: "padding: 28px; font-size: 20px" });
      return { element, opened: () => void (element.textContent = `It’s ${new Date().toLocaleTimeString("en-US", { timeStyle: "short" })}. Breathe.`) };
    },
  });
}
```

![A section on the dashboard and a page in the row at the top](../examples/images/en/guide-dashboard.png)

- `dashboard.row` makes a row that the arrow keys and Enter work on. `showPanel` opens the area on the right.
- For a page with its own shortcuts and saved state, use `registerScreen` with `group: "dashboard"` (0.2.0). It becomes a tab of the dashboard instead of a menu item. The [reference](plugins.md#dashboard-pages) shows how to draw the shared title row.
- **Common mistake:** using `dashboard` in a section registered somewhere else. It’s `null` outside the dashboard.

### The side panel

A tab in the panel next to a terminal or conversation. `folder()` is the folder that pane is in, so this is the place for anything about the current project.

```js plugin=side file=app.js
export function activate(api) {
  const { h, shortenHome } = api.ui;

  api.registerSideView({
    id: "where",
    title: "Where",
    icon: "folder",
    create({ folder }) {
      const element = h("div", { class: "plugin-page-body" });
      return { element, render: () => void (element.textContent = `You’re in ${shortenHome(folder())}`) };
    },
  });

  api.registerAction("where", () => api.ui.openSideView("where"), { title: "Where am I?" });
}
```

![A view in the side panel](../examples/images/en/guide-side.png)

- People can also open a side view as a tab. You don’t have to do anything for that.
- **Common mistake:** reading `folder()` once in `create`. It changes when someone goes to another folder. Read it in `render`.

### A tab

A view in the new tab list, next to “Terminal.” People can open as many as they like, and each comes back after a restart.

```toml plugin=tab file=handler-plugin.toml
[[panes]]
id = "banner"
title = "Banner"
placement = "tab"
```

```js plugin=tab file=app.js
export function activate(api) {
  const { h } = api.ui;

  const createBanner = ({ saved, params, changed }) => {
    const field = h("input", { value: saved?.text ?? params?.text ?? "Hello", style: "width: 100%; border: 0; background: none; font-size: 15vmin; text-align: center" });
    field.addEventListener("input", changed);
    return {
      element: h("div", { style: "display: grid; height: 100%; align-items: center" }, field),
      focus: () => field.focus(),
      tab: () => ({ title: field.value || "Banner", badge: { text: String(field.value.length), tone: "plain" }, kept: { text: field.value } }),
      dispose: () => field.remove(),
    };
  };

  api.registerView("banner", createBanner, { tab: { title: "Banner", icon: "sparkle", detail: "Write something big" } });
  api.registerAction("welcome", () => api.ui.openTab("banner", { text: "Welcome" }), { title: "Open a welcome banner" });
}
```

![A banner in a tab](../examples/images/en/guide-tab.png)

- `tab()` gives the tab’s name, its badge, and `kept`, which comes back as `saved` after a restart. Call `changed()` when it should be read again.
- **Common mistake:** keeping state in a variable outside the function. Every open tab shares it. Keep it inside.
- **Common mistake:** putting passwords or downloaded data in `kept`. It’s written to disk as plain text.

### A popup

The same `registerView`, with another `placement`. Popups are for one question or one short job.

```toml plugin=popup file=handler-plugin.toml
[[panes]]
id = "coin"
title = "Coin"
placement = "popup"
width = 40
height = 10

[[actions]]
id = "toss"
title = "Toss a coin"
```

```js plugin=popup file=app.js
export function activate(api) {
  const { h } = api.ui;

  api.registerView("coin", ({ close }) => {
    const side = Math.random() < 0.5 ? "Heads" : "Tails";
    const button = h("button", { class: "plugin-button", type: "button", onclick: close }, "Close");
    const element = h("div", { style: "display: grid; height: 100%; place-content: center; gap: 12px; font-size: 24px" }, side, button);
    return { element, focus: () => button.focus(), dispose: () => element.remove() };
  });

  api.registerAction("toss", () => api.request("plugin.pane.open", { plugin_id: api.id, entrypoint: "coin" }));
}
```

![A popup over the terminal](../examples/images/en/guide-popup.png)

- For one line of text, use `await api.ui.prompt("Name?")`. For yes or no, use `await api.ui.confirm("Delete it?", "You can’t undo this.", "Delete")`. Neither needs a manifest entry.
- **Common mistake:** a `registerView` name that doesn’t match the `id` in `[[panes]]`. The popup opens with a message saying it couldn’t find the view.
- **Common mistake:** opening a second popup. Only one can be open at a time.

### Small signs

Three ways to keep a fact in sight: text on the right of the tab bar, an element at the bottom of the menu, and the number on a menu item shown [above](#a-screen-in-the-menu).

```js plugin=signs file=app.js
export function activate(api) {
  const { h } = api.ui;
  let days = 3;
  let remove = () => undefined;

  function draw() {
    const previous = remove;
    remove = api.setTabBarItem({ text: `🌱 ${days} days`, title: "Click when it gets a day older", onClick: grow });
    previous();
  }

  function grow() {
    days += 1;
    draw();
  }

  draw();
  api.setStatus(h("button", { class: "plugin-button", type: "button", onclick: () => api.ui.toast("The garden is fine") }, "🌤 All plants are fine"));
}
```

![Text in the tab bar and a button at the bottom of the menu](../examples/images/en/guide-signs.png)

- Each plugin gets one of each. Setting it again replaces it, and `null` clears it.
- **Common mistake:** setting the tab bar text every second and never calling the function it returned. Handler keeps each of those functions until the plugin is turned off. Set the new one first, then call the old one, as above. The text doesn’t flicker that way.
- **Common mistake:** a `setInterval` without `api.onDispose(() => clearInterval(timer))`. After every save, one more timer runs.

### Search

Your own group in the search window (`Shift` twice).

```js plugin=search file=app.js
export function activate(api) {
  const PLANTS = ["Aloe", "Basil", "Cactus", "Fern", "Mint", "Monstera"];

  api.registerSearch({
    id: "plants",
    title: "Plants",
    async search(query) {
      return PLANTS.filter((name) => name.toLowerCase().includes(query.toLowerCase())).map((name) => ({ id: name, title: name, where: "Windowsill" }));
    },
    open: (item) => api.ui.toast(`${item.title} says hello`),
  });
}
```

![Plants in the search window](../examples/images/en/guide-search.png)

- Add `file: { path, line }` to a row and search previews that file on the right.
- If your search is slow, pass the second argument, an `AbortSignal`, along. It’s aborted when someone types another letter.
- **Common mistake:** expecting a search for one letter. It starts at two.

### Right-click menus

```js plugin=menus file=app.js
export function activate(api) {
  const NAMES = ["Aloe", "Basil", "Fern", "Mint"];
  const pick = () => NAMES[Math.floor(Math.random() * NAMES.length)];

  api.registerTabMenu({
    id: "plant-name",
    items: (tabId) => [{ label: "Name it after a plant", action: () => void api.request("tab.rename", { tab_id: tabId, label: pick() }) }],
  });

  api.registerTextMenu({
    id: "count",
    items: (text) => [{ label: "Count words", action: () => api.ui.toast(`${text.trim().split(/\s+/).length} words`) }],
  });
}
```

![A tab named after a plant](../examples/images/en/guide-menus.png)

- Items can have `separator: true`, `disabled`, and `checked`. Return an empty list when you have nothing to offer for this tab or text.
- **Common mistake:** slow work in the text menu’s `items`. It has to answer right away. The tab menu’s `items` may return a promise, but the menu waits for it.

### Workspaces in the sidebar and dashboard

`registerTeamWork` puts a line under a workspace’s name. `registerTeamRecords` adds to its card in the dashboard: a button, and text for each conversation.

```js plugin=workspaces file=app.js
export function activate(api) {
  let mood = "☀️ Sunny";

  api.registerTeamWork({
    id: "weather",
    list: () => [{ id: "now", paneId: null, title: "Weather in this workspace", line: mood }],
  });

  api.registerTeamRecords({
    id: "weather",
    button: () => ({
      text: "Change the weather",
      click() {
        mood = mood.includes("Sunny") ? "🌧 Rainy" : "☀️ Sunny";
        api.refresh();
      },
    }),
  });
}
```

![A line under the workspace’s name and a button on its card](../examples/images/en/guide-workspaces.png)

- Only the first line is shown, so put the most important one first.
- **Common mistake:** changing your data without calling `api.refresh()`. These places are drawn from your functions, and Handler can’t know that the answers changed.
- **Common mistake:** slow work in `list`. It runs on every redraw. Keep the values ready and return them.

### Questions that wait

A row in the dashboard’s list of things waiting for you. It counts in the number on “Dashboard” and in notifications, so use it only for real questions.

```js plugin=waiting file=app.js
export function activate(api) {
  const asked = Date.now();
  let open = true;

  api.registerWaiting({
    id: "water",
    list: () =>
      open
        ? [
            {
              key: "water-fern",
              paneId: null,
              workspaceId: null,
              title: "Plants",
              text: "The fern looks dry. Water it?",
              at: asked,
              options: [{ label: "Water it", primary: true }, { label: "Not today" }],
              async answer(text) {
                open = false;
                api.ui.toast(text === "Water it" ? "The fern is happy" : "Maybe tomorrow");
                api.refresh();
              },
            },
          ]
        : [],
  });
}
```

![A question with two answers in the dashboard](../examples/images/en/guide-waiting.png)

- Return `null` while you’re still loading. Handler then keeps quiet and remembers which rows people dismissed.
- **Common mistake:** a `key` that changes each time. A dismissed question comes back. Build it from what the question is about.

### Next to a conversation

`registerTaskSection` adds to “Tasks” in the side panel of an agent conversation, and `registerTalkLine` puts one line above its input box.

```js plugin=conversation file=app.js
export function activate(api) {
  const { h } = api.ui;
  const snapshotOf = (paneId) => api.host.snapshot()?.panes.find((pane) => pane.pane_id === paneId);

  api.registerTaskSection({
    id: "companion",
    order: 10,
    create() {
      let pane = null;
      return {
        follow: (paneId) => void (pane = paneId),
        nodes: () => (pane ? [h("section", { class: "tk-section", dataset: { key: "companion" } }, `🌿 Keeping you company in ${api.ui.shortenHome(snapshotOf(pane)?.cwd ?? "")}`)] : []),
      };
    },
  });

  api.registerTalkLine({
    id: "companion",
    line: (paneId) => (snapshotOf(paneId)?.agent === "claude" ? { text: "🌿 A plant is watching", title: "Opens Tasks" } : null),
  });
}
```

![A section in Tasks and a line above the input box](../examples/images/en/guide-conversation.png)

- Give each section a `data-key`. It lets Handler keep the element when it redraws.
- **Common mistake:** slow work in `line`. It runs twice a second for each conversation in view.

### The new task window

Add a row to “New Claude task…” and use the answer when the conversation opens. The window part shows the choice. The daemon part receives it, because the conversation runs there.

```toml plugin=new-task file=handler-plugin.toml
[daemon]
script = "daemon.js"
```

```js plugin=new-task file=app.js
export function activate(api) {
  const { h } = api.ui;

  api.registerNewTaskOption({
    id: "units",
    create() {
      const field = h("select", {}, h("option", { value: "metric" }, "Metric units"), h("option", { value: "imperial" }, "Imperial units"));
      return { element: h("label", { class: "task-label" }, "Measure in ", field), field, values: () => ({ guide_units: field.value }) };
    },
  });
}
```

```js plugin=new-task file=daemon.js
export function activate(api) {
  const units = new Map();

  api.talks.opener("guide_units", {
    check(value) {
      if (!["metric", "imperial"].includes(value)) throw new Error("guide_units must be metric or imperial");
      return value;
    },
    opened: (paneId, value) => units.set(paneId, value),
  });

  api.talks.rules(({ paneId, opening }) => {
    const value = opening ?? units.get(paneId);
    return { prompt: null, rules: value ? `Use ${value} units in your answers.` : null, covered: true };
  });
}
```

![A choice in the new task window](../examples/images/en/guide-new-task.png)

- The name you return from `values` and the name you pass to `talks.opener` have to match. Start it with your plugin’s name so it can’t clash.
- **Common mistake:** trusting the value. Check it in `check`. If that throws, the pane doesn’t open and people see why.

### Workspace settings

A choice in each workspace’s settings. The window shows it, and the daemon decides what may be saved.

```toml plugin=workspace-setting file=handler-plugin.toml
[daemon]
script = "daemon.js"
```

```js plugin=workspace-setting file=app.js
export function activate(api) {
  api.registerTeamField({
    key: "guide_plant",
    title: "Plant",
    description: "Stands on the desk of this workspace",
    unset: "None",
    options: () => ["Aloe", "Fern", "Mint"].map((name) => ({ value: name, label: name })),
  });
}
```

```js plugin=workspace-setting file=daemon.js
export function activate(api) {
  api.registerTeamSetting("guide_plant", (value) => (["Aloe", "Fern", "Mint"].includes(value) ? value : undefined));
  api.registerMethod("guide.plant", ({ workspace_id: id }) => api.teamSettings(String(id)).guide_plant ?? null);
}
```

![A choice in the settings of a workspace](../examples/images/en/guide-workspace-setting.png)

- **Common mistake:** registering only the window half. The choice appears but isn’t kept.

### A settings page

`[[settings]]` covers most plugins. Make a page of your own when you need a table, a preview, or Handler’s own settings in a friendlier form.

```js plugin=settings-page file=app.js
export function activate(api) {
  const { h } = api.ui;

  api.registerSettingsPage({
    id: "scrolling",
    title: "Scrolling",
    words: "wheel trackpad speed",
    create({ config, editConfig, render }) {
      const choose = (lines) => () => {
        editConfig("ui", "mouse_scroll_lines", lines);
        render();
      };
      const button = ([label, lines]) => h("button", { class: "plugin-button", type: "button", onclick: choose(lines), "aria-pressed": String(config("ui", "mouse_scroll_lines") === lines) }, label);
      return {
        render: () => [h("p", {}, `One step of the wheel scrolls ${config("ui", "mouse_scroll_lines")} lines.`), h("div", { style: "display: flex; gap: 8px" }, ...[["Calm", 1], ["Normal", 3], ["Fast", 8]].map(button))],
      };
    },
  });
}
```

![A page in Settings](../examples/images/en/guide-settings-page.png)

- `editConfig` only marks the change. It’s written to `config.toml` when people click “Review changes,” then “Save.”
- **Common mistake:** writing `config.toml` yourself. You’d lose what someone is editing right now.

### Another kind of workspace

Terminals that shouldn’t crowd the workspace list can live in a workspace of another kind. Your plugin takes charge of that kind and decides how people get there.

```js plugin=kind file=app.js
export function activate(api) {
  const { h, patch } = api.ui;
  const KIND = "guide-doodle";
  const mine = () => (api.host.snapshot()?.workspaces ?? []).filter(({ kind }) => kind === KIND);
  const open = (id) => void api.request("workspace.focus", { workspace_id: id });

  api.registerWorkspaceKind({
    kind: KIND,
    screen: "doodles",
    title: "Doodle",
    words: ["scratch"],
    texts: { rename: "Rename doodle", close: "Throw this doodle away?", newTab: "New tab in this doodle" },
    bar: (workspace) => [h("strong", {}, `✏️ ${workspace.label}`)],
    open,
  });

  api.registerScreen({
    id: "doodles",
    title: "Doodles",
    icon: "terminal",
    create() {
      const element = h("div", { class: "plugin-page-body" });
      const add = () => void api.request("workspace.create", { kind: KIND, label: `Doodle ${mine().length + 1}`, focus: false });
      const render = () => patch(element, [h("button", { class: "plugin-button", type: "button", onclick: add }, "New doodle"), ...mine().map((each) => h("p", { dataset: { key: each.workspace_id } }, h("button", { class: "plugin-button", type: "button", onclick: () => open(each.workspace_id) }, each.label)))]);
      return { element, opened: render, render };
    },
  });
}
```

![Doodles on their own screen, not in the workspace list](../examples/images/en/guide-kind.png)

- If the plugin is turned off, these show up as ordinary workspaces, so nobody loses a terminal.
- **Common mistake:** capital letters or spaces in `kind`. It takes lowercase letters, digits, `-`, and `_`.

### Looks and words

A theme is one file, `theme.toml`. It sets colors, fonts, corners, pictures, sounds, and Handler’s own words. No code is needed.

```toml plugin=looks file=handler-plugin.toml
[config.theme]
use = ["my.dice"]
```

```toml plugin=looks file=theme.toml
name = "Garden"
base = "dark"

[colors]
background = "#1d1219"
text = "#ffeef6"
accent = "#ff7eb6"

[terminal]
background = "#1d1219"

[shape]
round = 1.8

[texts.en]
"window.teams" = "Gardens"
```

![Pink accents, rounder corners, and a renamed heading](../examples/images/en/guide-looks.png)

- `text`, `background`, and `accent` are enough. Handler works out the other colors from them.
- `use` shows the theme as soon as the plugin is on. If people already chose a theme, theirs stays. They can switch under “Themes” in Settings.
- You can try a theme without a plugin: put the file in `~/.config/handler/themes/garden/theme.toml`.
- Save, and every window changes at once. A name that doesn’t exist is skipped, and “Themes” in Settings shows its line and the closest name that does.
- In your own screens, use the app’s variables (`var(--hd-text)`, `var(--hd-accent)`, `var(--hd-separator)`, and so on), and they’ll fit every theme. The [reference](plugins.md#appearance) lists them.
- To change a few words without a theme, put `app-locales/en.json` in the plugin’s folder. Keys are in `packages/shared/src/locales/en.json`. Words in the approval window can’t be changed.
- **Common mistake:** relying on Handler’s own class names in CSS. They can change in any version. Use variables, and [names of pieces](#replace-or-wrap-any-piece) such as `[data-part="sidebar"]`.

## Rebuild the whole app

The places above add to Handler. These change what’s already there, up to a window that doesn’t look like Handler at all. Nothing here needs a fork or a build.

Themes and everything else in this part need Handler 0.2.0 or newer. Write `min_handler_version = "0.2.0"` in your manifest, so nobody installs the plugin in a version where it can’t work.

| Change | With |
|---|---|
| How everything looks and sounds | [`theme.toml`](#a-theme-that-changes-everything) |
| One piece of the interface | [`registerPart`](#replace-or-wrap-any-piece) |
| What happens when people press, send, or open something | [`intercept`](#step-in-before-something-happens) |
| Where everything stands | [`registerLayout`](#a-layout-of-your-own) |
| Where a terminal appears, even inside a picture | [`mountPane`, `mirrorTerminal`](#terminals-anywhere) |
| A pane into a game | [Canvas, WebGL, and sound](#games-in-a-pane) |

You can’t lock yourself out. If a plugin covers the screen or hangs the window, choose “Turn Off All Plugins and Themes” in the View menu, or press `Cmd+Shift+Option+P` (`Ctrl+Shift+Alt+P` on Windows and Linux). Pressing it again turns them back on. Daemon code keeps running, but doesn’t step into requests meanwhile. If Handler stopped while starting, it offers safe mode the next time, and `--safe-mode` starts it that way.

### A theme that changes everything

Colors are only the start. The same `theme.toml` can give every button a drawn border, put a moving picture behind the sidebar, swap the icons, and play a sound when an agent finishes.

```toml plugin=theme file=handler-plugin.toml
[config.theme]
use = ["my.dice"]
```

```toml plugin=theme file=theme.toml
name = "Receipt"
base = "light"

[colors]
background = "#f4efe2"
text = "#2b2620"
accent = "#b3261e"

[terminal]
background = "#fffdf6"
text = "#2b2620"

[fonts]
text = "Courier New, monospace"
heading = "Courier New, monospace"

[shape]
round = 0
line = 2
shadow = "none"

[parts.button]
fill = "#fffdf6"
border = 2
line = "#2b2620"
shadow = "3px 3px 0 #2b2620"

[parts.team]
on_fill = "#2b2620"
on_text = "#fffdf6"

[motion]
press = 3
appear = "pop"
```

![Handler in black and cream, with square buttons](../examples/images/en/guide-theme.png)

| Section | What it changes |
|---|---|
| `[colors]`, `[terminal]`, `[syntax]` | The app, terminals, and code |
| `[fonts]`, `[shape]`, `[motion]` | Typefaces (you can bring font files), corners, spacing, lines, shadows, and movement |
| `[backgrounds]` | Pictures and patterns behind the window, sidebar, conversations, dashboard, and more. They can move |
| `[parts.<name>]` | Borders, fills, and text of buttons, tabs, panes, message bubbles, dialogs, and about 40 other things. `image` takes a nine-slice picture, so a hand-drawn frame fits any size |
| `[icons]`, `[status]`, `[cursors]` | Your own pictures, animated if you like |
| `[sounds]` | Sending, finishing, and asking |
| `[stage]` | A strip along the bottom of the window where each agent is a character that walks while it works |
| `[texts.<language>]` | Handler’s words |

- Pictures go in the same folder. Add `pixelated = true` for pixel art, so it stays sharp.
- Start from another theme with `extends = "example.paper"` and write only what’s different.
- The approval window stays readable in every theme. Its words, and the words of plans and the folder trust window, can’t be changed. “Allow” and “Deny” keep a plain background, and Handler corrects colors there that are too faint, including those of the command and the changes. Its letters are always the system’s: a font file could draw “Deny” as “Allow.”
- To draw every icon, take the names from `[icons]` in Pixel quest’s [`theme.toml`](../examples/plugins/pixel-quest/theme.toml). It has all of them.
- If you save a `theme.toml` with a syntax error, the windows keep the last look that worked, and “Themes” in Settings shows the line.
- The traffic lights, native menus, and confirmation windows of macOS are drawn by the system. Themes can’t change them.
- Look at [Pixel quest](../examples/plugins/pixel-quest), which turns Handler into a pixel-art game, and [Paper](../examples/plugins/paper), a light theme.
- **Common mistake:** choosing colors that look good in one place. “Themes” in Settings lists text that’s hard to read and suggests a color.

### Replace or wrap any piece

Every piece of the interface has a name, such as `sidebar.team`, `tabs.tab`, `chat.message`, or `toast`. `registerPart` replaces it, wraps it, or puts something next to it.

```js plugin=part file=app.js
export function activate(api) {
  const { h } = api.ui;

  api.registerPart("sidebar.team", {
    place: "wrap",
    create({ props, original }) {
      const level = h("span", { style: "position: absolute; right: 12px; top: 8px; font-size: 11px" });
      const draw = ({ title }) => void (level.textContent = `Lv. ${title.length}`);
      draw(props);
      return { element: h("div", { style: "position: relative" }, original, level), update: draw };
    },
  });

  api.registerPart("sidebar", {
    place: "end",
    create: () => ({ element: h("p", { style: "margin: 8px 16px; font-size: 12px" }, "🌙 Good night") }),
  });
}
```

![Workspaces with a level and a line at the end of the sidebar](../examples/images/en/guide-part.png)

| `place` | What it does |
|---|---|
| `replace` | Yours instead of the original. If several plugins do it, the one with the highest `order` shows |
| `wrap` | You get the original element and put yours around it |
| `before`, `after` | Next to the piece |
| `start`, `end` | Inside it, at the beginning or end |

- To find a name, run “Inspect Screen Parts” from search and point at anything. It shows the name, the values your code will get, and code to paste. The [reference](plugins.md#pieces-of-the-interface) lists all of them.
- `when(props)` picks single cases. With `when: ({ kind }) => kind === "tool"`, a `chat.message` part changes only the lines about tools.
- CSS can use the same names: `[data-part="sidebar.team"] { … }`. They stay the same between versions, unlike class names.
- If your part throws an error, Handler removes only that part, puts the original back, and shows the file and line.
- The approval window (`chat.approval`) takes only `before` and `after`. CSS and pictures can’t hide or reword “Allow” and “Deny.” Code that means harm can’t be stopped, so install plugins only from people you trust.
- **Common mistake:** drawing everything again in `update`. It runs whenever a value changes. Change only the text that’s different.

### Step in before something happens

`intercept` stands between people and Handler. Call `next` to let it happen, call it with something else to change it, or don’t call it to stop it.

```js plugin=intercept file=app.js
export function activate(api) {
  api.intercept("message.send", async (message, next) => {
    if (!message.text.startsWith("short: ")) return next(message);
    await next({ ...message, text: `${message.text.slice(7)}\n\nAnswer in one sentence.` });
  });

  api.intercept("menu", ({ items }, next) => next({ items: [...items, { label: "Wave", action: () => api.ui.toast("👋") }] }));
}
```

![A message that began with “short:” went out with one more line](../examples/images/en/guide-intercept.png)

| Point | You get |
|---|---|
| `key` | A key, before the app uses it. Return `true` to keep it |
| `action` | Any action of Handler or a plugin, including shortcuts that switch tabs by number and opening search |
| `message.send` | What a person wrote, before it goes to an agent: the input box, and also answers from the dashboard, notes on approvals, and the first text of a new task |
| `message.show` | An answer before it’s drawn |
| `pane.open` | A new workspace, tab, split, or conversation, including plugin tabs and file, folder, changes, and console tabs. Moving a pane that is already open and opening the side panel aren’t included |
| `notification` | A notification |
| `menu` | The items of a right-click menu |
| `request` | Anything the window asks the daemon. Answers to approvals and names that start with `plugin.`, `client.`, or `server.` aren’t included |

- To catch things that come from the command line or another window too, use `api.intercept(method, handler)` in daemon code.
- **Common mistake:** forgetting `return` or `await` before `next`. What comes after it then runs too early.
- **Common mistake:** slow work in `key`, `message.show`, `notification`, or `menu`, or an `async` function there. They don’t wait for promises. An `async` function for `key`, `message.show`, or `menu` is skipped, and the error is shown.

### A layout of your own

A layout decides where the sidebar, the tabs, and the panes go, or leaves some of them out.

```js plugin=layout file=app.js
export function activate(api) {
  const { h } = api.ui;

  api.registerLayout({
    id: "mirrored",
    title: "Mirrored",
    create({ part }) {
      const element = h("div", { style: "display: grid; height: 100%; background: var(--hd-bg); grid-template: 48px 1fr / 76px 1fr auto" });
      const place = (name, area) => {
        const piece = part(name);
        piece.style.gridArea = area;
        element.append(piece);
      };
      place("tabs", "1 / 2");
      place("panes", "2 / 1 / 3 / 3");
      place("sidebar", "1 / 3 / 3 / 4");
      return { element };
    },
  });
}
```

![The sidebar on the right](../examples/images/en/guide-layout.png)

- The 76 px on the left keep the tabs clear of the window buttons on macOS.
- People switch back and forth with “Switch to the default layout and back” in search.
- If you leave out `main`, the dashboard and Settings open over your layout, so they’re never lost.
- **Common mistake:** no background on your element. Handler’s pieces don’t cover every corner, and the gaps are white. Give it `background: var(--hd-bg)`.
- The [Desk layout example](../examples/plugins/desk-layout) has no sidebar and no tabs. It puts one pane in the middle of a desk and the others around it with `mountPane`.

### Terminals anywhere

`api.host.mountPane(paneId)` gives you an element with a real pane in it, to put wherever you like. `api.host.mirrorTerminal(paneId)` draws a terminal on a canvas, which you can scale, tilt, or paint onto a 3D screen.

```toml plugin=mirror file=handler-plugin.toml
[[panes]]
id = "cinema"
title = "Cinema"
placement = "tab"
```

```js plugin=mirror file=app.js
export function activate(api) {
  const { h } = api.ui;

  api.registerView(
    "cinema",
    () => {
      const terminal = api.host.snapshot()?.panes.find(({ kind }) => kind === "terminal");
      const mirror = terminal ? api.host.mirrorTerminal(terminal.pane_id, { scale: 1 }) : null;
      if (mirror) mirror.canvas.style.cssText = "width: 80%; transform: rotateX(24deg); box-shadow: 0 40px 80px #000";
      const element = h("div", { tabindex: "-1", style: "display: grid; height: 100%; place-items: center; perspective: 900px" }, mirror?.canvas ?? "Open a terminal first");
      return { element, focus: () => mirror?.focus(), dispose: () => mirror?.dispose() };
    },
    { tab: { title: "Cinema", icon: "terminal" } },
  );
}
```

![A terminal tilted back like a cinema screen](../examples/images/en/guide-mirror.png)

- After `focus()`, what people type goes to that terminal. While they’re typing there, return `true` from your view’s `holdsFocus()`. Otherwise Handler sees that the focus isn’t inside your element and takes it back.
- For WebGL, pass `mirror.canvas` to `texImage2D` each time `mirror.onPaint` calls you.
- **Common mistake:** not calling `dispose()`. The mirror keeps drawing for a tab nobody sees.

### Games in a pane

A pane is an ordinary web page with your code in it. Canvas, WebGL2, WebGPU, sound, gamepads, pointer lock, and full screen work, and so do WebAssembly and worker threads.

```toml plugin=game file=handler-plugin.toml
[[panes]]
id = "star"
title = "Star"
placement = "tab"
```

```js plugin=game file=app.js
export function activate(api) {
  const { h } = api.ui;

  api.registerView(
    "star",
    () => {
      const canvas = h("canvas", { tabindex: "0", width: 640, height: 400, style: "width: 100%; height: 100%; object-fit: contain; outline: none" });
      const pen = canvas.getContext("2d");
      const keys = new Set();
      const star = { x: 320, y: 200 };
      let frame = 0;

      canvas.addEventListener("keydown", (event) => keys.add(event.key));
      canvas.addEventListener("keyup", (event) => keys.delete(event.key));

      function draw() {
        star.x += (Number(keys.has("ArrowRight")) - Number(keys.has("ArrowLeft"))) * 4;
        star.y += (Number(keys.has("ArrowDown")) - Number(keys.has("ArrowUp"))) * 4;
        pen.fillStyle = "#0b1026";
        pen.fillRect(0, 0, 640, 400);
        pen.font = "40px sans-serif";
        pen.fillText("⭐️", star.x - 20, star.y + 14);
        frame = requestAnimationFrame(draw);
      }

      return {
        element: canvas,
        focus: () => canvas.focus(),
        shown(visible) {
          cancelAnimationFrame(frame);
          if (visible) draw();
        },
        dispose: () => cancelAnimationFrame(frame),
      };
    },
    { tab: { title: "Star", icon: "sparkle" } },
  );
}
```

![A star you can fly with the arrow keys](../examples/images/en/guide-game.png)

- Put models, sounds, and `.wasm` files in your plugin’s folder and get their address with `api.assets.url("sounds/jump.ogg")`. Start a worker thread with `api.assets.worker("physics.js")`.
- The [Block world example](../examples/plugins/block-world) is a 3D world you can walk and build in, in one pane. A live terminal stands in it, and you can walk up and type.
- Listen for keys on your own element, as here. `handleKey` is for single presses: when it returns `true`, your element doesn’t get the key anymore.
- **Common mistake:** drawing while the tab is covered. Stop in `shown(false)`, or your game slows down everything else.

## Places outside the window

These work without `app.js`, so most of them also work in the terminal interface and on a server.

### A terminal program

Any program that runs in a terminal can be a popup, a split, or a tab.

```toml plugin=terminal file=handler-plugin.toml
[[panes]]
id = "hello"
title = "Hello"
placement = "popup"
width = 46
height = 9
command = ["sh", "hello.sh"]

[[actions]]
id = "hello"
title = "Say hello in a terminal"
command = ["handler", "plugin", "pane", "open", "--plugin", "my.dice", "--entrypoint", "hello"]
```

```sh plugin=terminal file=hello.sh
printf '\n  \033[32m●\033[0m Hello from a real terminal.\n\n  Press Enter to close. '
read -r _
```

![A terminal program in a popup](../examples/images/en/guide-terminal.png)

- The program gets every key, including Esc. The pane closes when the program ends.
- The working folder is the plugin’s folder. For the folder people are in, read `workspace_cwd` from `HANDLER_PLUGIN_CONTEXT_JSON`.
- **Common mistake:** writing the command as one string. It’s a list, and no shell reads it. For pipes or `&&`, use `["sh", "-c", "…"]`.

### Methods

A method is a command your screens can call. It gets JSON on standard input and answers with JSON on standard output.

```toml plugin=method file=handler-plugin.toml
requires = ["python3"]

[[methods]]
id = "size"
command = ["python3", "-I", "size.py"]
timeout_ms = 10000
```

```python plugin=method file=size.py
import json
import os
import sys

folder = json.load(sys.stdin)["folder"]
files = [entry for entry in os.scandir(folder) if entry.is_file()]
json.dump({"files": len(files), "bytes": sum(entry.stat().st_size for entry in files)}, sys.stdout)
```

```js plugin=method file=app.js
export function activate(api) {
  api.registerAction(
    "size",
    async ({ focused_pane_cwd: folder }) => {
      try {
        const { files, bytes } = await api.call("size", { folder });
        api.ui.toast(`${files} files, ${bytes} bytes`);
      } catch (error) {
        api.ui.toast("Couldn’t measure the folder", api.ui.errorText(error));
      }
    },
    { title: "Measure this folder" },
  );
}
```

![The answer of a method](../examples/images/en/guide-method.png)

- `requires` is a top-level key. In a real manifest it goes above the first `[table]`.
- To report an error, print it to standard error and exit with a code other than 0. `api.call` then throws an error with that text.
- Methods are started fresh on every call, so a change takes effect at once, without a reload.
- **Common mistake:** `print` for debugging. Standard output has to be one JSON value. Write to standard error.
- **Common mistake:** calling `fetch` in `app.js` for another address. The window blocks it. Do it in a method.

### Events

There are three ways to hear about something, depending on who needs to know.

| Who | How |
|---|---|
| A command | `[[events]]` in the manifest |
| A screen | `api.host.bridge.onEvent(({ event, data }) => …)` |
| Daemon code | `api.events.on("tab.created", (data) => …)` |

```toml plugin=events file=handler-plugin.toml
[[events]]
on = "tab.created"
command = ["sh", "count.sh"]
```

```sh plugin=events file=count.sh
mkdir -p "$HANDLER_PLUGIN_STATE_DIR"
echo "$HANDLER_PLUGIN_EVENT_JSON" >> "$HANDLER_PLUGIN_STATE_DIR/tabs.jsonl"
```

```js plugin=events file=app.js
export function activate(api) {
  api.host.bridge.onEvent(({ event, data }) => {
    if (event === "tab_created") api.ui.toast("A new tab", String(data.tab.label));
  });
}
```

![A notice about a new tab](../examples/images/en/guide-events.png)

- The manifest writes `tab.created`. The event itself says `tab_created`, with an underscore.
- To know when an agent finished, use `pane.agent_status_changed` and look for `"done"`. The [reference](plugins.md#events-startup-build) lists all events.
- `[[startup]]` runs a command when the daemon starts, not when a window opens.
- **Common mistake:** writing files to the plugin’s folder. An update replaces it. Use `HANDLER_PLUGIN_STATE_DIR`.

### Links in terminals

Send links that match a pattern to one of your actions instead of the browser.

```toml plugin=links file=handler-plugin.toml
[[actions]]
id = "plant"
title = "Open a plant"

[[link_handlers]]
id = "plant"
title = "Open a plant"
pattern = '^https://plants\.example\.com/(?P<name>\w+)$'
action = "plant"
```

```js plugin=links file=app.js
export function activate(api) {
  api.registerAction("plant", ({ clicked_url: url }) => {
    if (url) api.ui.toast(`You clicked ${url.split("/").at(-1)}`, url);
  });
}
```

![A notice after clicking a link in the terminal](../examples/images/en/guide-links.png)

- People open links with Cmd-click or Ctrl-click.
- **Common mistake:** a pattern that’s too wide. `plants` alone would catch every address with that word in it. Start with `^https://`.

### A `handler` command

Adds `handler <name>` to the command line. It works even when the daemon isn’t running.

```toml plugin=command file=handler-plugin.toml
[[commands]]
name = "greet"
script = "greet.js"
help = "Greet someone"
```

```js plugin=command file=greet.js
export async function run(args, cli) {
  if (args.length === 0) {
    cli.err("usage: handler greet <name>");
    return 2;
  }
  cli.out(`Hello, ${args.join(" ")}!`);
  return 0;
}
```

```console
$ handler greet Ada
Hello, Ada!
```

- `cli.request(method, params)` talks to the daemon, for example to open one of your panes. See `command.js` in the [Slides example](../examples/plugins/slides/command.js).
- **Common mistake:** a name Handler already uses. Handler’s own command runs. Check with `handler --help`.

### Code inside the daemon

Use it when something has to go on without a window, or when you want to remember things between calls.

```toml plugin=daemon file=handler-plugin.toml
[daemon]
script = "daemon.js"
events = ["guide.grew"]
```

```js plugin=daemon file=daemon.js
export function activate(api) {
  let leaves = 0;

  api.registerMethod("guide.leaves", () => ({ type: "guide_leaves", leaves }));
  api.events.on("tab.created", () => {
    leaves += 1;
    api.events.publish("guide.grew", { leaves });
  });
}
```

```js plugin=daemon file=app.js
export function activate(api) {
  const show = (leaves) => api.setTabBarItem({ text: `🌿 ${leaves}`, title: "One leaf for every tab" });

  api.host.bridge.onEvent(({ event, data }) => {
    if (event === "guide_grew") show(data.leaves);
  });
  void api.request("guide.leaves").then(({ leaves }) => show(leaves));
}
```

![Leaves counted in the daemon](../examples/images/en/guide-daemon.png)

- A daemon method keeps the name you give it, so call it with `api.request("guide.leaves")`. `api.call` is for `[[methods]]`.
- Events you publish have to be listed in `events`. Screens get them with an underscore, and other plugins can use them in `[[events]]`.
- Use Node’s own modules and nothing from Handler’s source. Everything you need from Handler is on `api`. Bundle npm packages into the file.
- Do long calculations in `api.worker` or `api.spawn`.
- **Common mistake:** leaving a child process, watcher, or server open. Close it in `api.onDispose`, because the code is loaded again on every save.

Handler 0.2.0 added three more things: values that survive a restart, work at set times, and a place in front of every request.

```toml plugin=keeper file=handler-plugin.toml
[daemon]
script = "daemon.js"
```

```js plugin=keeper file=daemon.js
const HOUR = 60 * 60 * 1000;

export function activate(api) {
  const grow = () => {
    const height = (api.storage.get("height") ?? 0) + 1;
    api.storage.set("height", height);
    return { height };
  };

  api.schedule("grow", { every: HOUR }, grow);
  api.registerMethod("guide.grow", grow);
  api.intercept("tab.create", (request, next) => next({ ...request, params: { label: "🌱", ...request.params } }));
}
```

- `api.storage` keeps JSON values. Use it instead of writing your own file, but not for passwords.
- `every` is in milliseconds, at least 1000. For a time of day, write `{ at: "09:30" }`. If the computer sleeps through a time, the job runs once after it wakes. When the daemon restarts, `every` starts counting again.
- `api.intercept` sees requests from every window, the command line, and other plugins. Answers to approvals and requests that start with `plugin.`, `client.`, or `server.` can’t be intercepted.
- **Common mistake:** `{ every: 5 }` for five seconds. That’s an error, because it means 5 milliseconds.

Also since 0.2.0, it can add an agent to the new tab list, and do something for as long as one of your tabs is open.

```toml plugin=agent file=handler-plugin.toml
[daemon]
script = "daemon.js"

[[panes]]
id = "banner"
title = "Banner"
placement = "tab"
command = ["sh", "-c", "echo Welcome; read -r _"]
```

```js plugin=agent file=daemon.js
export function activate(api) {
  api.registerAgent({ id: "gardener", name: "Gardener", command: "./gardener", args: ["--acp"] });

  api.registerPaneKind("banner", {
    opened(pane) {
      api.log(`a banner opened in ${pane.tab_id}`);
      return () => api.log("and closed");
    },
  });
}
```

- `registerAgent` works with any program that speaks the [Agent Client Protocol](https://agentclientprotocol.com). For a program that speaks something else, add `connect` and write the connection in your plugin. See [the reference](plugins.md#code-inside-the-daemon). It gets Handler’s full conversation view. A `command` that starts with `./` is in your plugin’s folder, so put your own program there as `gardener`.
- `registerPaneKind` takes the `id` of one of your `[[panes]]`. The function you return runs when that pane closes.

The daemon also lets a plugin follow conversations (`talks.attach`), add to their instructions (`talks.rules`), give tabs a role (`registerTabRoles`), recognize messages that sessions send each other (`registerTalkPatterns`), and provide Claude configuration folders and usage data. Those are described in the [reference](plugins.md#code-inside-the-daemon).

## Things every plugin needs

### Settings

List values under `[[settings]]` and Handler draws the form, checks the type, and saves the answer.

| From | Read it with | Hear about changes with |
|---|---|---|
| `app.js` | `api.settings.get("sides")` | `api.settings.onChange(draw)` |
| A command | The `HANDLER_PLUGIN_SETTINGS_JSON` environment variable | It’s started fresh, so it always sees the current value |
| A shell | `handler plugin settings my.dice` | |

The types are `string`, `number`, `boolean`, and `select`. To open your part of Settings from a button, call `api.ui.openSettings()`.

Use `[[config_keys]]` instead when a value belongs in `config.toml`, for example because people keep that file in git.

### Actions and shortcuts

An action in `[[actions]]` is in search and can have a shortcut. Who does the work depends on what you write:

| You write | What runs |
|---|---|
| `command` in the manifest | The daemon runs it. It works without a window and in the terminal interface |
| `registerAction` in `app.js` | The window runs it. It can open screens |
| Both | The window’s, when a window calls it |

`key` is a suggestion. The window uses it only if those keys are free. The terminal interface doesn’t use suggestions. To choose the keys yourself, for both, write this in `config.toml`:

```toml run=keys
[[keys.command]]
key = "prefix+g"
type = "plugin_action"
command = "my.dice.roll"
```

`prefix` is `Ctrl+B` unless someone changed it. Stay with `prefix+…` keys. `Cmd` and `Ctrl` combinations often belong to something already.

An action that opens a screen needs `{ screen: true }` as the third argument of `registerAction`. Without it, Handler closes the open screen first, and pressing the shortcut twice never closes yours.

To run an action from your own button, call `api.runAction` (0.2.0). It takes Handler’s own actions by the names in the [configuration reference](configuration.md), such as `api.runAction("new_tab")`, other plugins’ actions as `api.runAction("example.focus-timer.toggle")`, and `"search"`.

Run an action from a shell with `handler plugin action invoke my.dice.roll`.

### Keeping data

| What | Where |
|---|---|
| A choice people make on purpose | `[[settings]]` |
| How they left the screen: a folded row, the last color | `api.storage.set(key, text)`. All windows share it |
| What a tab shows | `kept` from `tab()` |
| State across a reload | `save()`, which comes back as `saved` |
| Files | `HANDLER_PLUGIN_STATE_DIR`, or `api.paths.state` in daemon code |

`handler plugin config-dir my.dice` prints the folder for files people edit by hand.

### Several languages

Put texts in `locales/en.json`, `locales/ko.json`, and so on, and read them with `api.t`.

```json plugin=languages file=locales/en.json
{
  "title": "Plants",
  "count": "{count} {count#plant|plants}"
}
```

```json plugin=languages file=locales/ko.json
{
  "manifest.name": "식물",
  "title": "식물",
  "count": "식물 {count}개"
}
```

```js plugin=languages file=app.js
export function activate(api) {
  api.setTabBarItem({ text: api.t("count", { count: 1 }), title: api.t("title") });
}
```

- Keys that start with `manifest.` replace text from the manifest, such as `manifest.actions.roll.title`.
- A text that’s missing in one language comes from `en.json`.
- `{count#plant|plants}` picks a word by number.
- Programs you start get the language in `HANDLER_LANGUAGE`.

### Working with other plugins

- **Offer a service** (0.2.0). `api.provide("weather", "1.2.0", { now: () => "sunny" })` makes something other plugins can call. They get it with `api.use("weather", "1.1")`, which returns `null` if no plugin offers that version, and hear about it coming and going with `api.onService`.
- **Share data, not code.** Put a table in your manifest, such as `[[garden_plants]]`. Another plugin’s daemon code reads it from every plugin with `api.tables("garden_plants")`. Until a plugin that lists the table under `tables` is installed, `handler plugin check` calls it an unknown key.
- **Open a place.** A screen of yours can take sections from others. Create `new SectionPlace("plants", visible)` from `handler-plugin://local/app.js`, and other plugins call `api.registerSection("plants", …)`.
- **Publish events.** Anything in your `events` list can start another plugin’s `[[events]]` command.
- **Use the app’s parts.** `import { safeMarkdown } from "handler-plugin://local/app.js"` gives you what the app itself uses. Those names can change between versions, so prefer `api` when it can do the job.

### In the terminal interface and on other computers

Handler also runs inside a terminal, for example over ssh. There is no browser page there, so window code doesn’t load.

| Part of a plugin | In a terminal | In a window connected to another computer |
|---|---|---|
| `[[panes]]` with `command`, `[[commands]]`, `[[events]]`, `[[startup]]`, `[daemon]` | Works | Works, on the computer that runs the daemon |
| `[[actions]]` with `command` | Works | Works |
| `[[actions]]` handled in `app.js` | Needs an open window on that computer | Doesn’t load |
| Screens, side views, tabs, and popups from `app.js` | A note says to open the window | Don’t load |

If people should be able to use your plugin over ssh, do the work in a command and make `app.js` a nicer way to call it. The [Snake example](../examples/plugins/snake/handler-plugin.toml) has no window code at all.

## Debug

| What you see | Where to look |
|---|---|
| Nothing happens at all | `handler plugin check <folder>`, then `handler plugin list`. Is it on? |
| “Has a problem” in Settings | Click the plugin. The text is the error, with the file and line |
| A missing program | Settings lists what `requires` didn’t find |
| A screen is empty | The developer tools console, from the View menu. Errors start with `plugin <ID>:` |
| A command does nothing | `handler plugin log list --plugin <ID>` shows its output and exit code |
| A method returns nonsense | Run it yourself: `echo '{"folder":"/tmp"}' \| python3 -I size.py` |
| A daemon plugin went quiet | `~/.config/handler/daemon.log`, and turn the plugin off and on |
| The screen is covered or frozen | “Turn Off All Plugins and Themes” in the View menu (0.2.0) |

Two things that help while you work:

- `api.request(name, params)` can be tried from the developer tools console too, as `handlerApp.bridge.request("session.snapshot")`. It shows every workspace, tab, and pane your code can see.
- In VS Code and other editors, types turn mistakes into red lines. See [the reference](plugins.md#make-your-first-plugin) for the one comment line and the `tsconfig.json` that turn them on.

## Test

Keep the logic out of the screen and test it with what you have. `node --test` is enough for JavaScript:

```js run=test
import assert from "node:assert/strict";
import { test } from "node:test";
import { contrast } from "./color.js";

test("black on white has the highest contrast", () => {
  assert.equal(Math.round(contrast("#000000", "#ffffff")), 21);
});
```

To try the whole plugin without touching your own setup, start a second Handler with its own settings folder. From a clone of the repository, after `npm ci`:

```sh
HANDLER_CONFIG_DIR="$PWD/.tmp/try" npm run dev
```

Before you share a plugin, go through this list:

- `handler plugin check` says `no problems`
- It works after turning it off and on, and leaves nothing behind when it’s off
- Saving `app.js` ten times doesn’t start ten timers
- It says something useful in an empty folder, outside a git repository, and with no network
- It’s readable in two themes, for example Dracula and Solarized
- If you list a platform in `platforms`, you tried it there

The repository tests its own examples and this guide with `node examples/test.mjs`. `node examples/window.mjs` opens each example in a real window.

## Publish and update

Put the folder in a GitHub repository. That’s all. People install it by name:

```sh
handler plugin install <owner>/<repository>
handler plugin install <owner>/<repository>/<folder> --ref v1.0.0
```

Handler shows every command the plugin can run and asks before installing. `--ref` takes a tag, a branch, or a commit.

- **New versions.** Raise `version`, push, and tell people to run `handler plugin update`. Handler downloads the newest commit, or the one they chose with `--ref`.
- **Renaming.** Keep old IDs in `aliases`, and old action names in the action’s `aliases`. Shortcuts keep working.
- **Needs a newer Handler.** Set `min_handler_version`. Older versions refuse the plugin and say why.
- **Needs building.** Commit the bundled file. `[[build]]` can run a command after downloading, but then everyone who installs your plugin needs your tools.
- **A good README** has a picture, the list of shortcuts, what the plugin reads and writes, and which programs it needs.

### From herdr

Plugins made for herdr run without changes, because Handler reads `herdr-plugin.toml` too.

```sh
handler plugin install <owner>/<repository>
handler import herdr
```

`install` gets one plugin. `import herdr` brings over the ones you already use, with their settings and data. Plugins that need a herdr newer than 0.9.5 can’t be installed.

To give a herdr plugin a real screen in Handler, add a `handler-plugin.toml` next to the old file. Handler reads that one first, and herdr keeps using its own. The [reference](plugins.md#herdr-plugins) lists the differences.

## Permissions and security

**A plugin can do what you can do.** Handler doesn’t put plugins in a sandbox.

| Part | What it can reach |
|---|---|
| Commands and daemon code | Your files, the network, and every program you’re signed in to |
| `app.js` | Every daemon method. It can type into terminals and read conversations. It can’t send data to other addresses by itself |

If you install plugins:

- Install only those whose author or code you trust. `handler plugin install` shows the commands it will run. Read `daemon.js` and the scripts as well.
- Pin what you reviewed with `--ref <commit>`, and look at the changes before you update.
- Turn off what you don’t use.

If you write plugins:

- **Never put secrets in settings, storage, or `kept`.** They’re saved as plain text. Use the tool people are already signed in to (`gh`, `aws`, and so on), or read the secret from the system’s keychain at the moment you need it.
- **Don’t print secrets.** The output of commands is kept in the plugin log.
- **Pass arguments as a list.** With `["git", "-C", folder, "log"]` a folder named `; rm -rf ~` is only a strange name. In a shell string it’s a command.
- **Don’t build HTML from text you didn’t write.** `h("p", {}, text)` is safe. `innerHTML` isn’t. For Markdown, use `safeMarkdown`.
- **Ask before you delete.** Use `api.ui.confirm`, or make it possible to undo, as the [Branch sweeper example](../examples/plugins/branch-sweeper/app.js) does.
- **Limit methods that are dangerous.** `registerMethod(name, fn, { windowOnly: true })` refuses calls that don’t come from a Handler window.

## Where to go next

- [Complete plugins](../examples/README.md), each showing different places
- [Plugin reference](plugins.md)
- Something you need isn’t there? [Open an issue](https://github.com/jinhyeokfang/handler/issues) and describe the place you’re missing
