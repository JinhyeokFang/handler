import { tr, type MessageKey } from "@handler/shared/i18n";
import type { WorkspaceInfo } from "@handler/shared";
import { emptyLook, families, isNight, type ThemeEntry, type ThemeLook } from "@handler/shared/theme-file";
import type { ThemeChange } from "../../main/themes.js";
import { bridge } from "../bridge.js";
import { ICONS, iconElement } from "../icons.js";
import { h, promptDialog } from "../layers.js";
import { store } from "../store.js";
import { checkedLook } from "../themes/checked.js";
import { colorsOf } from "../themes/compile.js";
import { hexOf, over, type HardToRead } from "../themes/contrast.js";
import { chosenThemes, lookWith, onThemesChanged, previewTheme, reread, teamThemeChanged, readingProblems, resolveColor, themeList, themesAreOff, turnOnThemes } from "../themes/index.js";
import type { Page, PageContext } from "./page.js";
import { selectTeam } from "./page-team.js";
import { openSettingsPage } from "./index.js";
import { badge, button, card, field, input, note, section, toggle } from "./ui.js";
import "./themes.css";

interface Draft {
  changes: [string, ThemeChange][];
}

const COLOR_ROWS: [string, MessageKey][] = [
  ["background", "themes.color_background"],
  ["sidebar", "themes.color_sidebar"],
  ["panel", "themes.color_panel"],
  ["text", "themes.color_text"],
  ["text_soft", "themes.color_text_soft"],
  ["text_faint", "themes.color_text_faint"],
  ["accent", "themes.color_accent"],
  ["on_accent", "themes.color_on_accent"],
  ["red", "themes.color_red"],
  ["orange", "themes.color_orange"],
  ["yellow", "themes.color_yellow"],
  ["green", "themes.color_green"],
  ["teal", "themes.color_teal"],
  ["blue", "themes.color_blue"],
];

const SLIDERS: { section: string; key: string; label: MessageKey; min: number; max: number; step: number; read: (look: ThemeLook) => number }[] = [
  { section: "fonts", key: "size", label: "themes.text_size", min: 0.8, max: 1.4, step: 0.05, read: (look) => look.fonts.size ?? 1 },
  { section: "shape", key: "round", label: "themes.corners", min: 0, max: 2, step: 0.1, read: (look) => look.shape.round ?? 1 },
  { section: "shape", key: "space", label: "themes.spacing", min: 0.7, max: 1.5, step: 0.05, read: (look) => look.shape.space ?? 1 },
  { section: "motion", key: "speed", label: "themes.motion", min: 0, max: 2, step: 0.25, read: (look) => look.motion.speed ?? 1 },
];

const TEXT_PAIRS: Record<string, MessageKey> = { text: "themes.color_text", text_soft: "themes.color_text_soft", text_faint: "themes.color_text_faint", on_accent: "themes.color_on_accent", accent: "themes.color_accent", red: "themes.color_red", green: "themes.color_green", on_text: "themes.color_text", on_found: "themes.color_text", colors: "themes.color_colors" };
const PICTURE_OPACITY = 0.3;
const SWATCHES = ["background", "panel", "text", "accent", "green", "red"];

function put(look: ThemeLook, { section: where, key, value }: ThemeChange): void {
  if (where === "fonts") (look.fonts as Record<string, unknown>)[key] = typeof value === "string" ? families(value) : value;
  else if (where === "shape") (look.shape as Record<string, unknown>)[key] = value;
  else if (where === "motion") (look.motion as Record<string, unknown>)[key] = value;
  else if (where === "terminal") (look.terminal as Record<string, unknown>)[key] = key === "font" ? families(String(value)) : value;
  else if (where === "backgrounds") {
    const { image, size, opacity } = value as { image: string; size: string; opacity: number };
    look.backgrounds[key] = [{ image: `file://${image.split("/").map(encodeURIComponent).join("/")}`, color: null, size, repeat: null, position: "50% 50%", opacity, move: null, tile: null, seconds: null, steps: null }];
  } else if (where?.startsWith("parts.")) look.parts[where.slice("parts.".length)] = { ...look.parts[where.slice("parts.".length)], [key]: String(value) };
  else look.colors[key] = String(value);
}

export function themesPage(ctx: PageContext, _find: string, saved?: unknown): Page {
  const changes = new Map<string, ThemeChange>((saved as Draft | undefined)?.changes ?? []);
  let drag = false;

  const draft = (): ThemeLook | null => {
    if (changes.size === 0) return null;
    const look = emptyLook();
    for (const change of changes.values()) put(look, change);
    return look;
  };
  const chosen = () => chosenThemes().filter((id) => themeList().some((theme) => theme.id === id));
  const show = () => previewTheme(null, draft());
  const change = (next: ThemeChange) => {
    changes.set(`${next.section}.${next.key}`, next);
    show();
  };
  const slot = (): "team" | "night" | "use" => {
    if (store.focusedWorkspace()?.settings?.theme) return "team";
    const { night, night_from: from, night_until: until } = store.config.theme;
    return night && isNight(from, until, new Date()) ? "night" : "use";
  };
  const picked = (): string[] => {
    const place = slot();
    return place === "team" ? store.focusedWorkspace()!.settings!.theme! : (store.config.theme[place] ?? []);
  };
  const keep = async (ids: string[]) => {
    const place = slot();
    if (place !== "team") return bridge.writeConfig("theme", place, ids);
    const team = store.focusedWorkspace()!;
    const result = (await bridge.request("workspace.update_settings", { workspace_id: team.workspace_id, settings: { theme: ids } })) as unknown as { workspace: WorkspaceInfo };
    team.settings = result.workspace.settings;
    teamThemeChanged();
    ctx.render();
  };
  const use = async (ids: string[]) => {
    changes.clear();
    previewTheme(null, null);
    if (themesAreOff()) turnOnThemes();
    await keep(ids);
  };

  const swatches = (theme: ThemeEntry | null): HTMLElement => {
    const colors = colorsOf(theme ? lookWith([theme.id], null) : emptyLook());
    return h("span", { class: "th-swatches" }, ...SWATCHES.map((name) => h("i", { style: { background: colors[name]! } })));
  };

  const themeCard = (theme: ThemeEntry | null): HTMLElement => {
    const ids = picked();
    const on = theme ? ids.includes(theme.id) : ids.length === 0;
    return h(
      "div",
      { class: `th-card${on ? " on" : ""}`, dataset: { theme: theme?.id ?? "" } },
      h(
        "button",
        { type: "button", class: "th-pick", role: "radio", "aria-checked": String(on), onclick: () => void use(theme ? [theme.id] : []) },
        swatches(theme),
        h("span", { class: "th-name" }, theme?.name ?? tr("themes.plain"), theme?.own ? badge(tr("themes.mine")) : null),
        h("span", { class: "th-about" }, theme ? theme.description : tr("themes.plain_about")),
      ),
      h(
        "div",
        { class: "th-more" },
        theme && ids.length > 0 && !(on && ids.length === 1) ? button(on ? tr("themes.take_off") : tr("themes.put_over"), () => void use(on ? ids.filter((id) => id !== theme.id) : [...ids, theme.id])) : null,
        theme ? button(tr("themes.open_file"), () => void bridge.openPath(theme.path, null, null)) : null,
      ),
    );
  };

  const save = (own: ThemeEntry | null) => {
    const send = async (name: string) => {
      const ids = chosen();
      const answer = await bridge.saveTheme({ id: own?.id ?? null, name, extends: own ? [] : ids, changes: [...changes.values()] });
      if ("error" in answer) return ctx.message(answer.error, "bad");
      await reread();
      if (!own) await keep([answer.id]);
      changes.clear();
      previewTheme(null, null);
      ctx.message(tr("themes.saved", { name }));
      ctx.render();
    };
    if (own) return void send(own.name);
    promptDialog(tr("themes.name_it"), "", (name) => void send(name), { submitLabel: tr("themes.save_new") });
  };

  const colorRow = ([name, label]: [string, MessageKey], look: ThemeLook): HTMLElement => {
    const colors = colorsOf(look);
    const back = resolveColor(colors.background!) ?? [0, 0, 0, 1];
    const now = resolveColor(colors[name]!) ?? back;
    const picker = h("input", { type: "color", class: "th-color", "aria-label": tr(label), dataset: { color: name } });
    picker.value = hexOf(over(now, back));
    picker.addEventListener("input", () => {
      drag = true;
      change({ section: "colors", key: name, value: picker.value });
    });
    picker.addEventListener("change", () => {
      drag = false;
      ctx.render();
    });
    return h("label", { class: `th-color-row${changes.has(`colors.${name}`) ? " changed" : ""}` }, picker, h("span", {}, tr(label)), h("code", {}, picker.value));
  };

  const slider = (row: (typeof SLIDERS)[number], look: ThemeLook): HTMLElement => {
    const value = row.read(look);
    const shown = h("output", { class: "th-amount" }, `${Math.round(value * 100)}%`);
    const bar = h("input", { type: "range", class: "th-range", min: String(row.min), max: String(row.max), step: String(row.step), "aria-label": tr(row.label) });
    bar.value = String(value);
    bar.addEventListener("input", () => {
      drag = true;
      shown.textContent = `${Math.round(Number(bar.value) * 100)}%`;
      change({ section: row.section, key: row.key, value: Number(bar.value) });
    });
    bar.addEventListener("change", () => {
      drag = false;
      ctx.render();
    });
    return field(tr(row.label), null, h("div", { class: "st-inline" }, bar, shown), changes.has(`${row.section}.${row.key}`));
  };

  const fontRow = (where: string, key: string, label: MessageKey, now: string | undefined): HTMLElement =>
    field(
      tr(label),
      null,
      input((now ?? "").replace(/["']/g, ""), (value) => {
        change({ section: where, key, value: value.trim() || "system-ui" });
        ctx.render();
      }, { label: tr(label), placeholder: tr("themes.font_plain"), width: 260, list: "th-fonts" }),
      changes.has(`${where}.${key}`),
    );

  const pickBackground = async () => {
    const [path] = await bridge.pickFiles();
    if (!path) return;
    change({ section: "backgrounds", key: "window", value: { image: path, size: "cover", position: "50% 50%", opacity: PICTURE_OPACITY }, file: "image" });
    ctx.render();
  };

  const hard = (found: HardToRead[]): HTMLElement | null =>
    found.length === 0
      ? null
      : section(
          tr("themes.hard_to_read"),
          card(
            ...found.map((each) =>
              h(
                "div",
                { class: "st-row th-hard" },
                h("span", { class: "th-pair" }, h("i", { style: { background: each.color } }), h("i", { style: { background: each.better } })),
                h("span", { class: "th-hard-text" }, tr("themes.hard_line", { what: tr(TEXT_PAIRS[each.key] ?? "themes.color_text"), where: each.section === "colors" ? tr("themes.whole_window") : each.section === "terminal" ? tr("themes.part_terminal") : tr(`themes.part_${each.section.slice("parts.".length)}` as MessageKey), ratio: each.ratio.toFixed(1), wanted: String(each.wanted) })),
                button(tr("themes.use_better", { color: each.better }), () => {
                  change({ section: each.section, key: each.key, value: each.value ?? each.better });
                  ctx.render();
                }),
              ),
            ),
          ),
        );

  show();
  const stop = onThemesChanged(() => {
    if (!drag) ctx.render();
  });

  return {
    render() {
      const themes = themeList();
      const ids = chosen();
      const team = store.focusedWorkspace();
      const theirs = team?.settings?.theme;
      const own = ids.length === 1 ? (themes.find((theme) => theme.id === ids[0] && theme.own) ?? null) : null;
      const look = lookWith(ids, draft());
      const problems = themes.map((theme) => ({ name: theme.name, problems: [...theme.problems, ...checkedLook(theme.look).wrong.map((path) => ({ line: null, text: `${path}: ${tr("themes.problem_value")}` }))] })).filter((theme) => theme.problems.length > 0);
      const { night, night_from: from, night_until: until } = store.config.theme;
      const clock = (key: "night_from" | "night_until", value: string, label: string) => {
        const box = h("input", { type: "time", class: "st-input", "aria-label": label });
        box.value = value;
        box.addEventListener("change", () => void (box.value && bridge.writeConfig("theme", key, box.value)));
        return box;
      };
      return [
        themesAreOff() ? note(tr("themes.all_off"), "warn") : null,
        theirs ? h("div", { class: "st-note" }, tr("themes.team_has_own", { name: team!.label }), " ", button(tr("themes.team_settings"), () => openTeam(team!.workspace_id))) : null,
        slot() === "night" ? note(tr("themes.night_now", { until })) : null,
        h("div", { class: "th-list", role: "radiogroup", "aria-label": tr("themes.themes") }, themeCard(null), ...themes.map(themeCard)),
        changes.size > 0
          ? h("div", { class: "th-save" }, h("span", {}, tr("themes.changed_count", { count: changes.size })), button(tr("themes.undo_all"), () => {
              changes.clear();
              show();
              ctx.render();
            }), own ? button(tr("themes.save_here", { name: own.name }), () => save(own)) : null, button(tr("themes.save_new"), () => save(null), { primary: true }))
          : null,
        ...problems.map((theme) => h("div", { class: "st-note warn th-problem" }, h("b", {}, theme.name), ...theme.problems.slice(0, 8).map((problem) => h("div", {}, problem.line === null ? problem.text : tr("themes.at_line", { line: problem.line, text: problem.text }))))),
        hard(readingProblems(look)),
        section(tr("themes.colors"), h("div", { class: "th-colors" }, ...COLOR_ROWS.map((row) => colorRow(row, look)))),
        section(
          tr("themes.fonts_and_shape"),
          h("datalist", { id: "th-fonts" }, ...[...new Set(look.fonts.faces.map((face) => face.family))].map((family) => h("option", { value: family }))),
          card(fontRow("fonts", "text", "themes.font_text", look.fonts.text), fontRow("fonts", "mono", "themes.font_mono", look.fonts.mono), fontRow("terminal", "font", "themes.font_terminal", look.terminal.font), ...SLIDERS.map((row) => slider(row, look))),
        ),
        section(tr("themes.picture"), card(field(tr("themes.window_picture"), changes.has("backgrounds.window") ? String((changes.get("backgrounds.window")!.value as { image: string }).image.split("/").at(-1)) : null, button(tr("themes.choose_picture"), () => void pickBackground()), changes.has("backgrounds.window")))),
        section(
          tr("themes.night"),
          card(
            field(tr("themes.night_use"), tr("themes.night_help"), toggle(night !== null, tr("themes.night_use"), (on) => void bridge.writeConfig("theme", "night", on ? [] : null))),
            night === null
              ? null
              : field(
                  tr("themes.night_theme"),
                  null,
                  h(
                    "div",
                    { class: "st-inline" },
                    (() => {
                      const choice = h("select", { class: "st-select", "aria-label": tr("themes.night_theme") }, h("option", { value: "" }, tr("themes.plain")), ...themes.map((theme) => h("option", { value: theme.id }, theme.name)));
                      choice.value = night[0] ?? "";
                      choice.addEventListener("change", () => void bridge.writeConfig("theme", "night", choice.value ? [choice.value] : []));
                      return choice;
                    })(),
                    clock("night_from", from, tr("themes.night_from")),
                    clock("night_until", until, tr("themes.night_until")),
                  ),
                ),
          ),
        ),
        section(tr("themes.teams"), card(field(tr("themes.team_theme"), tr("themes.team_help"), team ? button(tr("themes.team_settings"), () => openTeam(team.workspace_id)) : null))),
        h("p", { class: "th-folder" }, iconElement(ICONS.folder), tr("themes.folder_help")),
      ].filter((each) => each !== null);
    },
    save: (): Draft => ({ changes: [...changes] }),
    dispose() {
      stop();
      previewTheme(null, null);
    },
  };
}

function openTeam(workspaceId: string): void {
  selectTeam(workspaceId);
  openSettingsPage("team");
}
