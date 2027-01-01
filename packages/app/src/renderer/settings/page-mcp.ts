import { tr } from "@handler/shared/i18n";
import type { McpServer } from "@handler/shared/mcp";
import { bridge } from "../bridge.js";
import { h } from "../layers.js";
import { pluginAgentProfiles } from "../plugin-host.js";
import { McpPanel } from "./mcp-panel.js";
import type { Page, PageContext } from "./page.js";
import { SCOPE_LABEL, type Json } from "./state.js";
import { button, note, pathLine, section, select, toggle } from "./ui.js";

export function mcpPage(ctx: PageContext, _find: string, saved?: unknown): Page {
  const { state } = ctx;
  const kept = saved as { expanded: string | null; profile: string | null } | undefined;
  let profile = kept?.profile ?? null;
  let profiles: { value: string; label: string }[] = [];
  let disposed = false;

  const approval = (server: McpServer): HTMLElement | null => {
    if (server.scope !== "project") return null;
    const local = (key: string): string[] => (state.get("local", [key]) as string[] | undefined) ?? [];
    const approved = local("enabledMcpjsonServers").includes(server.name) || (server.approval === "approved" && !local("disabledMcpjsonServers").includes(server.name));
    const set = (on: boolean) => {
      const [add, remove] = on ? ["enabledMcpjsonServers", "disabledMcpjsonServers"] : ["disabledMcpjsonServers", "enabledMcpjsonServers"];
      if (local(remove!).includes(server.name)) state.edit("local", { op: "without", path: [remove!], value: server.name });
      state.edit("local", { op: "append", path: [add!], value: server.name });
    };
    return h("div", { class: "st-inline" }, h("span", {}, tr("settings.this_server_was_set_by_the")), toggle(approved, tr("settings.allow", { name: server.name }), set));
  };

  const denial = ({ name }: McpServer): HTMLElement => {
    const list = (state.get("user", ["deniedMcpServers"]) as Json[] | undefined) ?? [];
    const own = list.filter((item) => item.serverName === name);
    return h(
      "div",
      { class: "st-inline" },
      h("span", {}, tr("settings.block_in_all_folders_deniedmcpservers_in", { user: SCOPE_LABEL.user })),
      toggle(own.length > 0, tr("settings.block_in_all_folders", { name }), (on) => {
        if (on) state.edit("user", { op: "append", path: ["deniedMcpServers"], value: { serverName: name } });
        else state.edit("user", ...own.map((value) => ({ op: "without" as const, path: ["deniedMcpServers"], value })));
      }),
    );
  };

  const panel = new McpPanel(
    {
      request: (method, params) => bridge.request(method, params),
      place: () => ({ cwd: state.cwd, ...(profile ? { profile } : {}) }),
      open: (url) => {
        bridge.openExternal(url);
        return true;
      },
      copy: (text) => {
        bridge.writeClipboard(text);
        ctx.message(tr("chat.copied"));
      },
      say: (text, tone) => ctx.message(text, tone),
      changed: () => {
        if (!disposed) ctx.render();
      },
      more: (server) => [approval(server), denial(server), server.config ? h("pre", { class: "st-pre" }, JSON.stringify(server.config, null, 2)) : null],
    },
    kept?.expanded,
  );
  const { desk } = panel;

  void desk.load();
  void pluginAgentProfiles("claude")
    ?.list()
    .then((list) => {
      profiles = list;
      if (!disposed && profiles.length > 1) ctx.render();
    })
    .catch(() => undefined);

  return {
    render() {
      const { list, loading } = desk;
      const from = list?.source === "pane" ? tr("settings.status_reported_by_the_claude_panes") : list?.source === "probe" ? tr("settings.status_from_a_session_that_was") : tr("settings.no_claude_panes_are_open_in");
      return [
        h(
          "div",
          { class: "st-toolbar" },
          list ? note(from) : null,
          profiles.length > 1
            ? select(profiles, profile ?? (list ? (list.profile ?? "default") : null), (value) => {
                profile = value;
                desk.forget();
                void desk.load();
              }, pluginAgentProfiles("claude")?.title ?? "")
            : null,
          button(loading ? tr("settings.checking") : tr("settings.check_connections"), () => void desk.load(true), { primary: true, disabled: loading }),
        ),
        ...panel.nodes(),
        section(null, note(tr("settings.the_switch_on_the_right_applies")), pathLine(list?.claude_json ?? state.overview!.claude_json, tr("settings.switches_are_saved_to")), note(tr("settings.you_cant_add_or_delete_servers"))),
      ];
    },
    refresh: () => void desk.load(),
    save: () => ({ expanded: panel.expanded, profile }),
    dispose() {
      disposed = true;
      panel.close();
    },
  };
}
