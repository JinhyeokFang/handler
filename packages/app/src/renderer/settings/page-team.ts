import { tr } from "@handler/shared/i18n";
import type { TeamSettings, WorkspaceInfo } from "@handler/shared";
import { agentChoices, agentDisplayName } from "@handler/shared/agent-names";
import { TEAM_COLORS } from "@handler/shared/team";
import { defaultAgent } from "../agents.js";
import { shortenHome } from "../kit/call.js";
import { bridge } from "../bridge.js";
import { h } from "../layers.js";
import { AGENT_UI_METHODS } from "../panes/agent/constants.js";
import { pluginTeamFields, reportPluginError } from "../plugin-host.js";
import { store } from "../store.js";
import { themeList } from "../themes/index.js";
import { pickTeamFolder } from "../folders.js";
import { EFFORTS, PERMISSION_MODES } from "./catalog.js";
import type { Page, PageContext } from "./page.js";
import { errorText } from "./state.js";
import { button, card, empty, field, input, note, section, select, textArea, toggle, type Option } from "./ui.js";

const UNSET = "";
const AGENT_KEYS = new Set(["model", "effort", "permission_mode"]);
const PLAIN_THEME = "-";
const COLOR_LABEL: Record<keyof typeof TEAM_COLORS, string> = { red: tr("settings.color_red"), orange: tr("settings.color_orange"), yellow: tr("settings.color_yellow"), green: tr("settings.color_green"), teal: tr("settings.color_teal"), blue: tr("settings.color_blue"), purple: tr("settings.color_purple"), pink: tr("settings.color_pink") };

let wanted: string | null = null;

export function selectTeam(workspaceId: string): void {
  wanted = workspaceId;
}

export function teamPage(ctx: PageContext, _find: string, saved?: unknown): Page {
  let teamId = wanted ?? (saved as { teamId: string | null } | undefined)?.teamId ?? store.focusedWorkspace()?.workspace_id ?? null;
  let models: Option[] = [];
  let efforts: Option[] = [];
  let modes: Option[] = [];
  const added = new Map<string, Option[]>();
  let disposed = false;
  wanted = null;

  const team = (): WorkspaceInfo | undefined => store.teamWorkspaces().find((ws) => ws.workspace_id === teamId) ?? store.teamWorkspaces()[0];

  const load = async () => {
    const agent = defaultAgent(team()?.workspace_id);
    const open = store.snapshot?.panes.find((pane) => pane.kind === "agent" && (pane.agent ?? "claude") === agent);
    const [commands] = await Promise.all([
      open ? bridge.request(AGENT_UI_METHODS.commands, { pane_id: open.pane_id }).catch(() => ({ models: [] })) : { models: [] },
      ...pluginTeamFields().map(async ({ key, pluginId, value }) => {
        try {
          added.set(key, await value.options());
        } catch (error) {
          reportPluginError(pluginId, `team field ${value.key}`, error);
        }
      }),
    ]);
    models = ((commands as unknown as { models?: { value: string; displayName?: string }[] }).models ?? []).filter((model) => model.value !== "default").map((model) => ({ value: model.value, label: model.displayName ?? model.value }));
    const given = commands as unknown as { efforts?: string[]; modes?: { id: string; name: string }[] };
    efforts = agent === "claude" ? [...EFFORTS, ["max", "max"] as [string, string]].map(([value, label]) => ({ value, label })) : (given.efforts ?? []).map((value) => ({ value, label: value }));
    modes = agent === "claude" ? PERMISSION_MODES.map(([value, label]) => ({ value, label })) : (given.modes ?? []).map(({ id, name }) => ({ value: id, label: name }));
    if (!disposed) ctx.render();
  };

  const save = async (settings: { [K in keyof TeamSettings]: TeamSettings[K] | null } | Record<string, unknown>) => {
    const ws = team();
    if (!ws) return;
    try {
      const result = (await bridge.request("workspace.update_settings", { workspace_id: ws.workspace_id, settings })) as unknown as { workspace: WorkspaceInfo };
      ws.settings = result.workspace.settings;
      ctx.message(tr("settings.workspace_saved", { name: ws.label }));
    } catch (error) {
      ctx.message(errorText(error), "bad");
    }
    ctx.render();
  };

  const ownChoices = (): boolean => (team()?.settings?.agent ?? "claude") === defaultAgent(team()?.workspace_id);

  const choice = (key: string, options: Option[], unset: string, label: string): HTMLElement => {
    const current = AGENT_KEYS.has(key) && !ownChoices() ? UNSET : String((team()?.settings as Record<string, unknown> | undefined)?.[key] ?? UNSET);
    const known = current === UNSET || options.some((option) => option.value === current) ? options : [{ value: current, label: current }, ...options];
    return select([{ value: UNSET, label: unset }, ...known], current, (value) => void save({ [key]: value || null }), label);
  };

  const ownSetting = () => {
    const agent = defaultAgent(team()?.workspace_id);
    return agent === "claude" ? tr("settings.same_as_claude_code_settings") : tr("settings.agents_own_setting", { agent: agentDisplayName(agent) });
  };

  const colors = (current: string | undefined): HTMLElement =>
    h(
      "div",
      { class: "st-colors", role: "radiogroup", "aria-label": tr("settings.workspace_color") },
      h("button", { type: "button", role: "radio", class: `st-color none${current ? "" : " on"}`, "aria-checked": String(!current), "aria-label": tr("settings.no_color"), title: tr("settings.no_color"), onclick: () => void save({ color: null }) }),
      ...Object.entries(TEAM_COLORS).map(([name, hex]) =>
        h("button", { type: "button", role: "radio", class: `st-color${current === name ? " on" : ""}`, "aria-checked": String(current === name), "aria-label": COLOR_LABEL[name as keyof typeof TEAM_COLORS], title: COLOR_LABEL[name as keyof typeof TEAM_COLORS], style: { background: hex }, onclick: () => void save({ color: name }) }),
      ),
    );

  const pickFolder = async () => {
    const ws = team();
    if (!ws) return;
    await pickTeamFolder(ws.workspace_id);
    ctx.render();
  };

  void load();

  return {
    render() {
      const ws = team();
      if (!ws) return [empty(tr("settings.no_workspaces"))];
      const settings = ws.settings ?? {};
      const instructions = textArea(settings.instructions ?? "", () => undefined, { label: tr("settings.workspace_instructions"), rows: 6, placeholder: tr("settings.workspace_instructions_example") });
      instructions.addEventListener("change", () => void save({ instructions: instructions.value.trim() || null }));
      return [
        h("div", { class: "st-toolbar" }, select(store.teamWorkspaces().map((item) => ({ value: item.workspace_id, label: item.label })), ws.workspace_id, (value) => {
          teamId = value;
          void load();
        }, tr("settings.workspace"))),
        note(tr("settings.workspace_note")),
        section(
          tr("settings.appearance"),
          card(
            field(tr("settings.name"), null, input(ws.label, (value) => {
              if (!value.trim()) return ctx.render();
              void bridge.request("workspace.rename", { workspace_id: ws.workspace_id, label: value.trim() }).then(() => ctx.message(tr("settings.renamed"))).catch((error) => ctx.message(errorText(error), "bad"));
            }, { label: tr("settings.workspace_name"), width: 260 })),
            field(tr("settings.icon"), tr("settings.icon_help"), input(settings.icon ?? "", (value) => void save({ icon: value.trim() || null }), { label: tr("settings.workspace_icon"), placeholder: "🚚", width: 80 })),
            field(tr("settings.color"), tr("settings.color_help"), colors(settings.color)),
            field(tr("themes.team_theme"), null, select([{ value: UNSET, label: tr("themes.same_as_everywhere") }, { value: PLAIN_THEME, label: tr("themes.plain") }, ...themeList().map((theme) => ({ value: theme.id, label: theme.name }))], settings.theme ? (settings.theme[0] ?? PLAIN_THEME) : UNSET, (value) => void save({ theme: value === UNSET ? null : value === PLAIN_THEME ? [] : [value] }), tr("themes.team_theme"))),
          ),
        ),
        section(
          tr("settings.new_claude_panes"),
          card(
            field(tr("settings.default_agent"), null, select([{ value: UNSET, label: `${tr("settings.same_default_agent")} (${agentDisplayName(store.config.agents.default)})` }, ...agentChoices().map(([value, label]) => ({ value, label }))], settings.agent ?? UNSET, (value) => void save({ agent: value || null, model: null, effort: null, permission_mode: null }).then(load), tr("settings.default_agent"))),
            field(tr("settings.model"), null, models.length > 0 ? choice("model", models, ownSetting(), tr("settings.workspace_model")) : input((ownChoices() && settings.model) || "", (value) => void save({ model: value.trim() || null }), { label: tr("settings.workspace_model"), placeholder: ownSetting(), mono: true, width: 260 })),
            field(tr("settings.effort"), null, choice("effort", efforts, ownSetting(), tr("settings.workspace_effort"))),
            field(tr("settings.permission_mode"), null, choice("permission_mode", modes, defaultAgent(ws.workspace_id) === "claude" ? tr("settings.same_as_handler_settings") : ownSetting(), tr("settings.workspace_permission_mode"))),
            ...pluginTeamFields().map(({ key, value }) => field(value.title, value.description ?? null, choice(value.key, (added.get(key) ?? []).filter((option) => value.offers?.(option.value, settings) ?? true), typeof value.unset === "string" ? value.unset : value.unset(settings), value.label ?? value.title))),
          ),
        ),
        section(tr("settings.workspace_instructions"), note(tr("settings.workspace_instructions_help")), instructions),
        section(
          tr("settings.folder_and_notifications"),
          card(
            field(tr("settings.workspace_folder"), settings.cwd ? shortenHome(settings.cwd) : tr("settings.workspace_folder_help"), h("div", { class: "st-inline" }, settings.cwd ? button(tr("settings.remove_folder"), () => void save({ cwd: null })) : null, button(tr("settings.choose_folder"), () => void pickFolder()))),
            field(tr("settings.mute_workspace"), tr("settings.mute_workspace_help"), toggle(settings.muted === true, tr("settings.mute_workspace"), (on) => void save({ muted: on || null }))),
          ),
        ),
      ];
    },
    refresh: () => void load(),
    save: () => ({ teamId }),
    dispose() {
      disposed = true;
    },
  };
}
