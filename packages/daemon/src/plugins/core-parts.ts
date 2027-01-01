import { linkTo } from "../os.js";
import { existsSync, lstatSync, readlinkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { HANDLER_VERSION, os, tr } from "@handler/shared";
import { SHELL_DIR } from "../terminal.js";
import { keepReplaced } from "./aliases.js";
import { managedPluginsDir } from "./paths.js";
import { readRegistry, updateRegistry } from "./registry.js";
import type { InstalledPluginInfo, PluginManifestAction, PluginManifestPane } from "./types.js";

const SIDE = "handler.side";
const SEARCH = "handler.search";
const CLONE = "handler.clone";
const CORE_IDS = new Set([SIDE, SEARCH, CLONE]);
const SCRIPT_FOLDERS: Record<string, string> = { [SIDE]: "side", [CLONE]: "clone" };

export function isCorePart(id: string): boolean {
  return CORE_IDS.has(id);
}

function part(id: string, name: string, actions: PluginManifestAction[], panes: PluginManifestPane[]): InstalledPluginInfo {
  const root = join(SHELL_DIR, SCRIPT_FOLDERS[id] ?? "");
  return {
    plugin_id: id,
    name,
    version: HANDLER_VERSION,
    min_herdr_version: "0.0.0",
    manifest_path: root,
    plugin_root: root,
    enabled: true,
    aliases: [],
    actions,
    panes,
    build: [],
    startup: [],
    events: [],
    link_handlers: [],
    plugin_aliases: {},
    requires: [],
    app: null,
    methods: [],
    settings: [],
    config: {},
    daemon: null,
    commands: [],
    config_keys: [],
    pane: { env: {}, claude_flags: {} },
    tables: {},
    enabled_by_default: true,
    source: { kind: "local" },
    warnings: [],
  };
}

const SCRIPTED: PluginManifestAction["platforms"] = ["macos", "linux"];
const openSearch = (bin: string) => `${bin} plugin pane open --plugin ${SEARCH} --entrypoint bar`;
const sideCommand = (name: string) => ["python3", "-I", "side.py", name];
const cloneCommand = (place: string) => ["bash", "-c", `out=$(./clone.sh ${place} 2>&1); "$HANDLER_BIN_PATH" notification show "$(python3 -I say.py clone.title)" --body "$out"`];

export function coreParts(): InstalledPluginInfo[] {
  const inPane = (id: string, title: string, command: string[] = []): PluginManifestAction => ({ id, title, command, contexts: ["pane"], ...(command.length > 0 ? { platforms: SCRIPTED } : {}) });
  return [
    part(
      SIDE,
      tr("parts.side_side_view"),
      [
        inPane("toggle", tr("parts.side_toggle"), sideCommand("toggle")),
        inPane("zoom", tr("parts.side_zoom"), sideCommand("zoom")),
        inPane("prev", tr("parts.side_prev"), sideCommand("prev")),
        inPane("next", tr("parts.side_next"), sideCommand("next")),
        inPane("toggle-folder", tr("parts.side_toggle_folder")),
        inPane("folder-tab", tr("parts.side_folder_tab")),
        inPane("folder-at", tr("parts.side_folder_at")),
        inPane("folder-at-tab", tr("parts.side_folder_at_tab")),
      ],
      [
        { id: "side", title: tr("parts.side_side_view"), command: [], placement: "split", data: ["python3", "-I", "sidedata.py"] },
        { id: "view", title: tr("parts.side_side_view"), command: [], placement: "tab" },
        { id: "file-viewer", title: tr("parts.side_file_viewer_view"), command: [], placement: "split" },
        { id: "root-picker", title: tr("parts.side_root_picker_view"), command: [], placement: "popup", width: "60%", height: 16 },
      ],
    ),
    part(
      SEARCH,
      tr("parts.search_bar_view"),
      [{ id: "open", title: tr("parts.search_open"), command: os.name === "windows" ? ["powershell", "-NoProfile", "-Command", openSearch("& $env:HANDLER_BIN_PATH")] : ["sh", "-c", openSearch('exec "$HANDLER_BIN_PATH"')], contexts: ["global"] }],
      [{ id: "bar", title: tr("parts.search_bar_view"), command: [], placement: "popup", width: "74%", height: "62%" }],
    ),
    part(CLONE, tr("parts.clone_name"), [inPane("right", tr("parts.clone_right"), cloneCommand("right")), inPane("tab", tr("parts.clone_tab"), cloneCommand("tab"))], []),
  ];
}

export function withCoreParts(plugins: Map<string, InstalledPluginInfo>): Map<string, InstalledPluginInfo> {
  return new Map([...plugins, ...coreParts().map((entry) => [entry.plugin_id, entry] as const)]);
}

function linkOldFolder(id: string): void {
  const old = join(managedPluginsDir(), id);
  const found = lstatSync(old, { throwIfNoEntry: false });
  const scripts = SCRIPT_FOLDERS[id];
  if (!found || !scripts) return;
  const root = join(SHELL_DIR, scripts);
  if (found.isSymbolicLink()) {
    if (readlinkSync(old) === root && existsSync(old)) return;
    rmSync(old);
  } else keepReplaced(old);
  linkTo(root, old);
}

export function adoptCoreParts(): string[] {
  const listed = readRegistry().filter((plugin) => isCorePart(plugin.plugin_id)).map((plugin) => plugin.plugin_id);
  if (listed.length > 0) updateRegistry((plugins) => listed.forEach((id) => plugins.delete(id)));
  for (const id of CORE_IDS) linkOldFolder(id);
  return listed;
}
