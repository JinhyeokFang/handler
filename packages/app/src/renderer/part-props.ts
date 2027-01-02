import type { PluginPartName, PluginPartProps } from "@handler/shared/plugin-api";

const STATUS = '"working" | "blocked" | …';

export const PART_PROPS: { readonly [N in PluginPartName]: { readonly [K in keyof PluginPartProps[N]]: string } } = {
  "title-bar": { menus: "string[]" },
  sidebar: { collapsed: "boolean", screen: "string | null" },
  "sidebar.search": { collapsed: "boolean", open: "()" },
  "sidebar.screen": { id: "string", title: "string", active: "boolean", count: "number", open: "()" },
  "sidebar.team": { workspaceId: "string", title: "string", status: STATUS, active: "boolean", open: "()" },
  "sidebar.agent": { paneId: "string", title: "string", status: STATUS, active: "boolean", open: "()" },
  tabs: { workspaceId: "string | null", tabId: "string | null" },
  "tabs.tab": { tabId: "string", title: "string", status: `${STATUS} | null`, active: "boolean", open: "()" },
  "tabs.status": { items: "{ text, title? }[]" },
  main: {},
  panes: { tabId: "string | null" },
  "pane.title": { paneId: "string", title: "string", place: "string" },
  "mode-bar": { mode: "string" },
  start: { newTeam: "()" },
  "chat.header": { paneId: "string", status: `${STATUS} | null` },
  "chat.message": { paneId: "string", id: "string", kind: "string", text: "string", tool: "string | null", streaming: "boolean" },
  "chat.activity": { paneId: "string", status: `${STATUS} | null` },
  "chat.input": { paneId: "string", busy: "boolean", locked: "boolean", text: "string", send: "(text)", write: "(text)", stop: "()" },
  "chat.approval": { paneId: "string", title: "string | null" },
  dashboard: { waiting: "{ key, paneId, text }[]" },
  "dashboard.team": { workspaceId: "string", title: "string" },
  settings: {},
  search: { query: "string", groups: "{ … }[]", selected: "string | null", setQuery: "(text)", select: "(key)", open: "(key)", close: "()" },
  toast: { title: "string", body: "string | null", kind: "string", open: "() | null", close: "()" },
};

export function propLines(name: PluginPartName): string[] {
  return Object.entries(PART_PROPS[name]).map(([key, type]) => (type.startsWith("()") || type.startsWith("(") ? `props.${key}${type}` : `props.${key}: ${type}`));
}
