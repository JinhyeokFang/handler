import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const CLAUDE = "00000000-0000-4000-8000-000000000001";
const LOST = "00000000-0000-4000-8000-0000000000ff";

export function herdrHome(home) {
  const dir = join(home, ".config", "herdr");
  const state = join(home, ".local", "state", "herdr");
  const folder = (...parts) => {
    const path = join(home, ...parts);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const put = (path, text) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
  };
  const todo = folder("work", "todo");
  const api = folder("work", "todo", "api");
  const notes = folder("work", "notes");
  const lab = folder("work", "lab");
  folder("work", "notes", ".git");
  const session = (agent, value) => ({ agent_session: { source: `herdr:${agent}`, agent, kind: "id", value } });
  const split = (direction, ratio, first, second) => ({ Split: { direction, ratio, first, second } });

  put(
    join(dir, "session.json"),
    JSON.stringify({
      version: 3,
      active: 0,
      selected: 0,
      workspaces: [
        {
          id: "w1",
          custom_name: "할 일 앱",
          identity_cwd: todo,
          public_pane_numbers: { 11: 1, 12: 2, 13: 4, 14: 5 },
          next_public_pane_number: 6,
          public_tab_numbers: [1, 3],
          next_public_tab_number: 4,
          active_tab: 0,
          tabs: [
            {
              custom_name: "화면 고치기",
              layout: split("Horizontal", 0.6, { Pane: 11 }, split("Vertical", 0.3, { Pane: 12 }, { Pane: 13 })),
              panes: { 11: { cwd: todo, ...session("claude", CLAUDE) }, 12: { cwd: api, label: "서버" }, 13: { cwd: todo, launch_argv: ["npm", "run", "dev"] } },
              zoomed: false,
              focused: 11,
              root_pane: 11,
            },
            { custom_name: null, layout: { Pane: 14 }, panes: { 14: { cwd: api, agent_name: "reviewer", ...session("codex", "codex-fixture-session") } }, zoomed: false, focused: 14, root_pane: 14 },
          ],
        },
        {
          id: "w4",
          custom_name: null,
          identity_cwd: notes,
          public_pane_numbers: { 21: 1, 22: 2 },
          next_public_pane_number: 3,
          public_tab_numbers: [1],
          next_public_tab_number: 2,
          active_tab: 0,
          tabs: [{ custom_name: "정리", layout: split("Horizontal", 0.5, { Pane: 21 }, { Pane: 22 }), panes: { 21: { cwd: notes }, 22: { cwd: notes, ...session("claude", LOST) } }, zoomed: false, focused: 21, root_pane: 21 }],
        },
      ],
    }),
  );
  put(
    join(dir, "sessions", "lab", "session.json"),
    JSON.stringify({
      version: 3,
      active: 0,
      selected: 0,
      workspaces: [{ id: "w1", custom_name: "실험", identity_cwd: lab, public_pane_numbers: { 1: 1 }, next_public_pane_number: 2, public_tab_numbers: [1], next_public_tab_number: 2, active_tab: 0, tabs: [{ custom_name: "측정", layout: { Pane: 1 }, panes: { 1: { cwd: lab } }, zoomed: false, focused: 1, root_pane: 1 }] }],
    }),
  );
  put(join(dir, "herdr.sock"), "");
  put(
    join(dir, "config.toml"),
    `onboarding = false

[theme]
name = "dracula"

[ui]
sidebar_width = 30
confirm_close = false
made_up_key = true

[ui.toast.herdr]
position = "bottom-left"

[ui.sidebar.agents]
rows = [["state_icon", { token = "agent", bold = true }]]

[keys]
new_tab = "prefix+y"

[[keys.command]]
key = "prefix+alt+n"
type = "shell"
command = "herdr tab create --cwd $HERDR_ACTIVE_PANE_CWD"
description = "새 탭"
`,
  );

  const plugin = (id, name, root, source) => {
    put(join(root, "herdr-plugin.toml"), `id = "${id}"\nname = "${name}"\nversion = "1.2.0"\nmin_herdr_version = "0.9.0"\n\n[[actions]]\nid = "hello"\ntitle = "Hello"\ncommand = ["echo", "hi"]\n`);
    return { plugin_id: id, name, version: "1.2.0", min_herdr_version: "0.9.0", manifest_path: join(root, "herdr-plugin.toml"), plugin_root: root, enabled: true, source };
  };
  const checkout = join(dir, "plugins", "github-installations", "sample.timer-000000000000", "1-0", "checkout");
  put(
    join(dir, "plugins.json"),
    JSON.stringify([
      plugin("sample.timer", "타이머", checkout, { kind: "github", owner: "sample", repo: "timer", managed_path: checkout }),
      { ...plugin("sample.memo", "메모", folder("work", "memo-plugin"), { kind: "local" }), enabled: false },
      { plugin_id: "sample.gone", name: "지운 플러그인", version: "0.1.0", min_herdr_version: "0.9.0", manifest_path: join(home, "gone", "herdr-plugin.toml"), plugin_root: join(home, "gone"), enabled: true, source: { kind: "local" } },
    ]),
  );
  put(join(dir, "plugins", "config", "sample.timer", "settings.toml"), "minutes = 25\n");
  put(join(state, "plugins", "sample.timer", "history.json"), "[1]\n");
  put(join(state, "plugins", "sample.timer", "timer.pid"), "1\n");
  return { dir, state, todo, api, notes, lab, claude: CLAUDE };
}
