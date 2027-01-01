# Plugin examples

English · [한국어](README.ko.md)

Complete plugins to use, read, and change. Each shows different places a plugin can reach. They aren’t part of the app, and none of them is on until you turn it on. Copy any of them as a start for your own; they have the same license as Handler.

## Try one

From a clone of this repository:

```sh
handler plugin link examples/plugins/focus-timer
```

Or without a clone:

```sh
handler plugin install jinhyeokfang/handler/examples/plugins/focus-timer
```

Turn it off under “Plugins” in Settings, or with `handler plugin disable example.focus-timer`. With a linked plugin, save a file in its folder and Handler shows the change in about half a second.

| Example | Look here for | Shortcut | Works on |
|---|---|---|---|
| [Block world](plugins/block-world) | A tab with WebGL and sound, and a live terminal drawn inside it | `Ctrl+B`, `Shift+B` | macOS, Windows, Linux |
| [Desk layout](plugins/desk-layout) | A layout that takes the place of the whole window |  | macOS, Windows, Linux |
| [Color lab](plugins/color-lab) | A screen in the menu, an item in the menu for selected text, the clipboard | `Ctrl+B`, `Shift+Y` | macOS, Windows, Linux |
| [Slides](plugins/slides) | A tab that comes back after a restart, and a `handler` command |  | macOS, Windows, Linux |
| [Pixel quest](plugins/pixel-quest) | A theme that changes everything: pictures, a font, icons, and sounds, with no CSS |  | macOS, Windows, Linux |
| [Paper](plugins/paper) | A light theme to start yours from |  | macOS, Windows, Linux |
| [Deep sea](plugins/deep-sea) | A short theme with a moving picture |  | macOS, Windows, Linux |
| [Test on save](plugins/test-on-save) | Daemon code, an event, a dashboard section, a line under the workspace |  | macOS, Linux |
| [TODO comments](plugins/todo-comments) | A side panel view, search, and a method in Python | `Ctrl+B`, `M` | macOS, Linux. Needs `python3` and `git` |
| [Branch sweeper](plugins/branch-sweeper) | A popup, a tab menu item, confirming, and undoing | `Ctrl+B`, `D` | macOS, Linux. Needs `python3` and `git` |
| [Focus timer](plugins/focus-timer) | Text in the tab bar, settings, a notification | `Ctrl+B`, `T` | macOS, Windows, Linux |
| [Snake](plugins/snake) | A terminal program in a popup. No window code | `Ctrl+B`, `Shift+S` | macOS, Linux. Needs `python3` |

Block world, Desk layout, and the three themes need Handler 0.2.0 or newer.

## Block world

Open it with `Ctrl+B`, then `Shift+B`, and click to look around. Walk with `W`, `A`, `S`, `D`, jump with `Space`, and look with the mouse or the arrow keys. Break a block with the left button or `F`, place one with the right button or `G`, and pick which with `1` to `6`. In front of the terminal, press `E` to type in it and `Esc` to come back.

![Block world](images/en/block-world.png)

## Desk layout

The pane you’re using lies in the middle of a desk, and up to eight of the workspace’s other panes float around it as live miniatures. Click one to bring it to the middle. The arrows at the top go to other workspaces. Go back and forth with “Switch to the default layout and back” in search.

![Desk layout](images/en/desk-layout.png)

## Color lab

Opens from the menu on the left. Type a color or click “Surprise me.” Click a shade to copy it, or copy all ten as CSS. Selecting a color such as `#0ea5a4` in a terminal and right-clicking opens it here.

![Color lab](images/en/color-lab.png)

## Slides

Run `handler slides talk.md`, or choose “Slides” in the new tab list. A line with three dashes starts a new slide. `←` and `→` move, `O` shows all slides, and `R` reads the file again.

![Slides](images/en/slides.png)

## Pixel quest

Turns the window into a side-view pixel adventure. Its pictures, letters, and sounds were all made for it, and the scripts that draw them are in `draw`.

![Pixel quest](images/en/pixel-quest.png)

## Paper

Ink on warm paper. It’s short, so it’s a good one to copy, or to build on with `extends = "example.paper"`.

![Paper](images/en/paper.png)

## Deep sea

`theme.toml` has the colors and moves the waves, which are in `waves.svg`. Copy the folder to start a theme of your own.

![Deep sea](images/en/deep-sea.png)

## Test on save

Open a terminal in your project and run “Test on save: watch this folder” from search. The result is at the bottom of the menu, under the workspace’s name, and on the dashboard. A notification tells you when the tests start to fail or pass again, if a window is open. Files that git ignores don’t start a run.

![Test on save](images/en/test-on-save.png)

## TODO comments

Lists the comments of the repository you’re in, by file, up to 500 of them. Click one to open the line. They’re in search too. Change the words in Settings.

![TODO comments](images/en/todo-comments.png)

![A TODO comment in search](images/en/todo-comments-search.png)

## Branch sweeper

Branches already merged into the main branch are chosen for you. It asks before deleting one that isn’t merged, and you can bring back what you just deleted.

![Branch sweeper](images/en/branch-sweeper.png)

## Focus timer

Click the time in the tab bar to start or pause. Set the lengths in Settings. All windows show the same timer.

![Focus timer](images/en/focus-timer.png)

## Snake

Arrow keys or `W`, `A`, `S`, `D`. The best score is kept. Since it’s a terminal program, it also works in Handler’s terminal interface, for example over ssh. Start it there with `handler plugin action invoke example.snake.play`.

![Snake](images/en/snake.png)

## Checking the examples

| Command | What it does |
|---|---|
| `node examples/test.mjs` | Checks manifests, texts, and types, and runs the methods, commands, and daemon code. Also takes the code out of the [plugin guide](../docs/plugin-guide.md) and runs it. Opens no window |
| `node examples/window.mjs [name…] [--ko]` | Uses each example in a real window and takes the pictures on this page |
| `node examples/guide-window.mjs [name…] [--ko]` | The same for the guide, including “Your first plugin” typed into a terminal |

They need a build (`npm run build`) and use their own settings folder, so your own Handler isn’t touched.
