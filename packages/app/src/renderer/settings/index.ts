import { isAbsolutePath } from "@handler/shared/talk/home";
import { keySigns } from "@handler/shared/os-text";
import { tr } from "@handler/shared/i18n";
import { homeFolder } from "../home.js";
import { shortenHome } from "../kit/call.js";
import { bridge } from "../bridge.js";
import { ICONS, iconElement } from "../icons.js";
import { h, promptDialog } from "../layers.js";
import { patch } from "../patch.js";
import { dismissScreen, openScreen, registerScreen, showScreen } from "../screens.js";
import { store, type ScreenName } from "../store.js";
import { applyPalette, resolvePalette, userThemeTokens } from "../theme.js";
import { diffView } from "./diff.js";
import { claudePage } from "./page-claude.js";
import { configPage } from "./page-config.js";
import { docsPage } from "./page-docs.js";
import { handlerPage } from "./page-handler.js";
import { hooksPage } from "./page-hooks.js";
import { keysPage } from "./page-keys.js";
import { mcpPage } from "./page-mcp.js";
import { permissionsPage } from "./page-permissions.js";
import { pluginsPage } from "./page-plugins.js";
import { recordsPage } from "./page-records.js";
import { skillsPage } from "./page-skills.js";
import { snippetsPage } from "./page-snippets.js";
import { storagePage } from "./page-storage.js";
import { teamPage } from "./page-team.js";
import { themesPage } from "./page-themes.js";
import { usagePage } from "./page-usage.js";
import type { PluginSettingsPage } from "@handler/shared/plugin-api";
import { steadyPart } from "../parts.js";
import { onSettingsPagesChanged, pluginSettingsPages } from "../plugin-host.js";
import type { Page, PageContext, PageFactory, PageId } from "./page.js";
import "./settings.css";
import { errorText, SettingsState, type PendingEdits, type PreviewResult } from "./state.js";
import { button, note } from "./ui.js";

interface KeptField {
  label: string | null;
  index: number;
  value: string;
  start: number;
  end: number;
}

interface Place {
  scroll: number;
  areas: { label: string | null; index: number; scroll: number }[];
  field: KeptField | null;
}

export interface SettingsViewState {
  page: PageId;
  cwd: string;
  back: ScreenName | null;
  review: boolean;
  edits: PendingEdits;
  view: unknown;
  place: Place;
}

interface Panel {
  opened(from: ScreenName | null): void;
  closed(): void;
  show(page: PageId, cwd: string | undefined, find: string): void;
  find(): void;
  capture(event: KeyboardEvent): boolean;
  key(event: KeyboardEvent): boolean;
  dismiss(): Promise<void>;
  dispose(): void;
  count(): number;
  busy(): boolean;
  save(): SettingsViewState;
  settled(): Promise<void> | undefined;
}

type Hooks = {
  renderSidebar(): void;
};

interface PageInfo {
  id: PageId;
  title: string;
  factory: PageFactory;
  needsFolder: boolean;
  words?: string;
}

const NAV: { title: string; pages: PageInfo[] }[] = [
  {
    title: "Claude Code",
    pages: [
      { id: "claude", title: tr("settings.model_and_behavior"), factory: claudePage, needsFolder: true },
      { id: "docs", title: tr("settings.claude_md_and_instructions"), factory: docsPage, needsFolder: true, words: tr("settings.claude_local_md_agents_md_rules") },
      { id: "permissions", title: tr("settings.permission_rules"), factory: permissionsPage, needsFolder: true },
      { id: "hooks", title: tr("settings.hooks"), factory: hooksPage, needsFolder: true },
      { id: "skills", title: tr("settings.skills"), factory: skillsPage, needsFolder: true },
      { id: "mcp", title: tr("settings.mcp_servers"), factory: mcpPage, needsFolder: true },
      { id: "plugins", title: tr("settings.plugins"), factory: pluginsPage, needsFolder: true },
      { id: "snippets", title: tr("settings.saved_prompts"), factory: snippetsPage, needsFolder: false },
      { id: "usage", title: tr("settings.usage"), factory: usagePage, needsFolder: false },
    ],
  },
  {
    title: "Handler",
    pages: [
      { id: "team", title: tr("settings.workspaces"), factory: teamPage, needsFolder: false },
      { id: "themes", title: tr("themes.themes"), factory: themesPage, needsFolder: false, words: tr("themes.words") },
      { id: "handler", title: tr("settings.appearance_and_behavior"), factory: handlerPage, needsFolder: false },
      { id: "keys", title: tr("settings.keyboard_shortcuts_2"), factory: keysPage, needsFolder: false },
      { id: "records", title: tr("settings.notification_and_error_log"), factory: recordsPage, needsFolder: false },
      { id: "storage", title: tr("settings.storage"), factory: storagePage, needsFolder: false },
      { id: "config", title: "config.toml", factory: configPage, needsFolder: false },
    ],
  },
];

function pluginPage({ id, title, words, create }: PluginSettingsPage): PageInfo {
  const factory: PageFactory = (ctx, _find, saved) =>
    create(
      {
        render: ctx.render,
        message: ctx.message,
        config: (section, key) => ctx.state.configValue(section, key),
        configChanged: (section, key) => ctx.state.configPending(section, key) !== null,
        editConfig: (section, key, value) => ctx.state.editConfig(section, key, value),
      },
      saved,
    );
  return { id, title, factory, needsFolder: false, words };
}

const groupsNow = () => NAV.map((group, index) => (index === 0 ? { ...group, pages: [...group.pages, ...pluginSettingsPages().map(({ value }) => pluginPage(value))] } : group));
const pagesNow = () => groupsNow().flatMap((group) => group.pages);
const OTHER_FOLDER = "\u0000other";
const MESSAGE_MS = 6000;
const THEME_KEYS = ["name"];
const PLACE_LIMIT_MS = 2500;
const PLACE_STEP_MS = 50;
const TOUCHES = ["wheel", "mousedown", "keydown"] as const;

let view: HTMLElement;
function stepPage(id: PageId, delta: number): PageId {
  const pages = pagesNow();
  return pages[(pages.findIndex((page) => page.id === id) + delta + pages.length) % pages.length]!.id;
}

let hooks: Hooks;
let lastPage: PageId = "claude";
let panel: Panel | null = null;
let shownCount = 0;

export function settingsPages(): { id: PageId; title: string; group: string; words: string }[] {
  return groupsNow().flatMap((group) => group.pages.map(({ id, title, words }) => ({ id, title, group: group.title, words: `${id} ${words ?? ""}` })));
}

function folders(): string[] {
  const panes = store.snapshot?.panes ?? [];
  const cwds = panes.filter((pane) => pane.kind === "agent" || pane.agent).map((pane) => pane.cwd);
  return [...new Set(cwds.filter((cwd): cwd is string => typeof cwd === "string" && isAbsolutePath(cwd)))].sort();
}

function currentFolder(): string {
  const pane = store.focusedPane();
  return (pane?.kind === "agent" ? pane.cwd : store.paneCwd(pane?.pane_id)) ?? homeFolder();
}

function isTextField(element: unknown): element is HTMLInputElement | HTMLTextAreaElement {
  return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const FOLDER_LABEL_LIMIT = 38;

function shortFolder(path: string): string {
  if (path.length <= FOLDER_LABEL_LIMIT) return path;
  const parts = path.split(/[\\/]/);
  let tail = parts.pop() ?? "";
  while (parts.length > 0 && tail.length + parts.at(-1)!.length + 1 < FOLDER_LABEL_LIMIT - 2) tail = `${parts.pop()}/${tail}`;
  return `…/${tail}`;
}

export function initSettings(element: HTMLElement, value: Hooks): void {
  view = element;
  hooks = value;
  registerScreen("settings", {
    view,
    render: () => undefined,
    opened(from) {
      panel ??= createPanel({ page: lastPage, cwd: currentFolder() });
      panel.opened(from);
    },
    closed: () => panel?.closed(),
    dismiss: () => void panel?.dismiss(),
    find: () => panel?.find(),
    capture: (event) => panel?.capture(event) ?? false,
    key: (event) => panel?.key(event) ?? false,
  });
  view.append(
    h("header", { class: "dash-header" }, h("h1", { dataset: { word: "settings.settings" } }, tr("settings.settings")), h("span", { class: "st-grow" }), h("button", { type: "button", class: "icon-button", title: tr("settings.close_esc"), "aria-label": tr("settings.close"), onclick: () => dismissScreen() }, iconElement(ICONS.close))),
  );
  view.addEventListener("keydown", (event) => {
    if (!isTextField(event.target) || !panel?.key(event)) return;
    event.preventDefault();
    event.stopPropagation();
  });
}

export function showSettingsPart(): void {
  steadyPart("settings", "", view, () => ({}), true);
}

export function openSettings(): void {
  openScreen("settings");
}

export function openSettingsPage(page: PageId, cwd?: string, find = ""): void {
  if (panel) panel.show(page, cwd, find);
  else panel = createPanel({ page, cwd: cwd ?? currentFolder(), find });
  openScreen("settings");
}

export function unsavedSettings(): number {
  return panel?.count() ?? 0;
}

export function settingsBusy(): boolean {
  return panel?.busy() ?? false;
}

export function settingsState(): SettingsViewState | null {
  return panel?.save() ?? null;
}

export function restoreSettings(saved: SettingsViewState | null | undefined): void {
  panel?.dispose();
  panel = saved ? createPanel(saved) : null;
  announceCount();
  if (store.screen !== "settings") return;
  panel ??= createPanel({ page: lastPage, cwd: currentFolder() });
  panel.opened(null);
}

export function settingsSettled(): Promise<void> | undefined {
  return panel?.settled();
}

function createPanel(initial: Pick<SettingsViewState, "page" | "cwd"> & Partial<SettingsViewState> & { find?: string }): Panel {
  const wanted = initial.page;
  let info = pagesNow().find((item) => item.id === wanted) ?? NAV[0]!.pages[0]!;
  let find = initial.find ?? "";
  let page: Page | null = null;
  let pageState = initial.view;
  let back = initial.back ?? null;
  let place: Place | null = initial.place ?? null;
  let review: PreviewResult | null = null;
  let reviewedFrom: Place | null = null;
  let fresh = true;
  let settled: Promise<void> | undefined;
  let saving = false;
  let asking = 0;
  let pointerDown = false;
  let renderWanted = false;
  let dirty: Element | null = null;
  let previewedTheme = false;
  let messageTimer: ReturnType<typeof setTimeout> | null = null;

  const navItems = new Map<PageId, HTMLElement>();
  const nav = h("nav", { class: "st-nav", "aria-label": tr("settings.settings_menu") });
  const picker = h("select", { class: "st-select st-page-picker", "aria-label": tr("settings.settings_menu"), onchange: () => go(picker.value as PageId) });
  const fillNav = () => {
    navItems.clear();
    for (const item of pagesNow()) navItems.set(item.id, h("button", { type: "button", class: "settings-tab st-nav-item", dataset: { page: item.id }, onclick: () => go(item.id) }, item.title));
    nav.replaceChildren(...groupsNow().flatMap((group) => [h("div", { class: "st-nav-group" }, group.title), ...group.pages.map((item) => navItems.get(item.id)!)]));
    picker.replaceChildren(...groupsNow().map((group) => h("optgroup", { label: group.title }, ...group.pages.map((item) => h("option", { value: item.id }, item.title)))));
  };
  fillNav();
  const title = h("h2", {});
  const folderSlot = h("div", { class: "st-folder" });
  const body = h("div", { class: "st-body", tabindex: "-1" });
  const footer = h("div", { class: "st-footer" });
  const messageLine = h("div", { class: "st-message", role: "status" });
  const element = h(
    "div",
    { class: "settings-panel st-panel" },
    nav,
    h("div", { class: "st-main" }, h("header", { class: "st-header" }, title, picker, folderSlot), body, h("div", { class: "st-bottom" }, messageLine, footer)),
  );

  const visible = () => store.screen === "settings";

  const message = (text: string, tone: "plain" | "bad" = "plain") => {
    messageLine.textContent = text;
    messageLine.className = `st-message ${tone}`;
    if (messageTimer) clearTimeout(messageTimer);
    messageTimer = tone === "bad" ? null : setTimeout(() => (messageLine.textContent = ""), MESSAGE_MS);
  };

  const dropPreview = () => {
    if (previewedTheme) store.setConfig(store.configPayload!);
    previewedTheme = false;
  };

  const previewTheme = () => {
    const pending = THEME_KEYS.some((key) => state.configPending("theme", key)) || state.configPending("ui", "accent") !== null;
    if (!pending || !visible()) return dropPreview();
    const payload = store.configPayload!;
    const theme = { ...payload.config.theme } as Record<string, unknown>;
    for (const key of THEME_KEYS) {
      const change = state.configPending("theme", key);
      if (change) theme[key] = change.value ?? null;
    }
    const config = { ...payload.config, theme: theme as unknown as typeof payload.config.theme, ui: { ...payload.config.ui, accent: String(state.configValue("ui", "accent")) } };
    const { palette } = resolvePalette(config);
    applyPalette(palette, { useTheme: true, systemAccent: payload.systemAccent, userTokens: userThemeTokens(config) });
    previewedTheme = true;
  };

  const state = new SettingsState(
    initial.cwd,
    () => {
      previewTheme();
      renderFooter();
      render();
      announceCount();
    },
    (text) => message(text, "bad"),
    initial.edits,
  );

  const ctx: PageContext = {
    state,
    render: () => render(),
    reload: async () => {
      await state.load();
      renderFooter();
      announceCount();
      render();
    },
    message,
    ask: async (heading, detail, label) => {
      asking += 1;
      try {
        return await bridge.confirm(heading, detail, label);
      } finally {
        asking -= 1;
      }
    },
    close: () => void dismiss(),
  };

  const renderNav = () => {
    for (const [id, item] of navItems) {
      item.classList.toggle("active", id === info.id);
      if (id === info.id) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
    }
    picker.value = info.id;
  };

  const renderTitle = () => {
    title.textContent = review ? tr("settings.changes") : info.title;
    element.classList.toggle("reviewing", review !== null);
  };

  const renderFolder = () => {
    if (!info.needsFolder || review) return patch(folderSlot, []);
    const paths = [...new Set([state.cwd, ...folders()])];
    const pick = (event: Event) => {
      const chosen = event.currentTarget as HTMLSelectElement;
      const { value } = chosen;
      chosen.value = state.cwd;
      if (value !== OTHER_FOLDER) return void setFolder(value);
      promptDialog(tr("settings.which_folders_settings_do_you_want"), state.cwd, (typed) => {
        const path = typed.trim().replace(/^~(?=[\\/]|$)/, homeFolder()).replace(/([^:])[\\/]+$/, "$1");
        if (isAbsolutePath(path)) void setFolder(path);
        else message(tr("settings.enter_a_path_that_starts_with"), "bad");
      }, { submitLabel: tr("settings.open") });
    };
    patch(folderSlot, [
      h("span", {}, tr("settings.folder")),
      h("select", { class: "st-select", "aria-label": tr("settings.folder"), title: state.cwd, onchange: pick }, ...paths.map((path) => h("option", { value: path }, shortFolder(shortenHome(path)))), h("option", { value: OTHER_FOLDER }, tr("settings.other_folder"))),
    ]);
    folderSlot.querySelector("select")!.value = state.cwd;
  };

  const renderFooter = () => {
    const count = state.count();
    if (review) patch(footer, [button(tr("settings.go_back"), () => leaveReview(), { disabled: saving }), button(saving ? tr("settings.saving") : tr("settings.save"), () => void save(), { primary: true, disabled: saving })]);
    else if (count > 0) patch(footer, [h("span", { class: "st-count" }, tr("settings.unsaved_change", { count })), button(tr("settings.revert_all"), () => void discard()), button(tr("settings.review_changes"), () => void openReview(), { primary: true, title: keySigns("⌘S") })]);
    else patch(footer, []);
  };

  const reviewNodes = (result: PreviewResult): Node[] => {
    const files = [...result.claude.map((file) => ({ ...file, fresh: !file.exists })), ...(result.handler ? [{ ...result.handler, fresh: result.handler.before === "", reformats: false }] : [])];
    return [
      note(tr("settings.the_file_will_change_as_shown")),
      ...files.map((file) =>
        h(
          "section",
          { class: "st-section" },
          h("div", { class: "st-diff-head" }, h("code", {}, shortenHome(file.path)), file.fresh ? h("span", { class: "st-badge accent" }, tr("settings.new_file")) : null),
          file.reformats ? note(tr("settings.saving_also_tidies_the_indentation_and")) : null,
          diffView(file.before, file.after),
        ),
      ),
    ];
  };

  const pageNodes = (): Node[] => {
    if (review) return reviewNodes(review);
    if (state.error) return [note(tr("settings.couldnt_read_the_settings", { error: state.error }), "bad"), button(tr("settings.refresh"), () => void ctx.reload())];
    if (!state.overview) return [note(tr("settings.loading"))];
    page ??= info.factory(ctx, find, pageState);
    const errors = info.needsFolder ? state.overview.errors.map((text) => note(tr("settings.some_files_couldnt_be_read", { text }), "bad")) : [];
    return [...errors, ...page.render()];
  };

  const controls = (): HTMLElement[] => [...body.querySelectorAll<HTMLElement>("button, input, select, textarea")];

  const labelled = (label: string | null): HTMLElement[] => (label === null ? [] : controls().filter((item) => item.getAttribute("aria-label") === label));

  const here = (): Place => ({
    scroll: body.scrollTop,
    areas: [...body.querySelectorAll("textarea")].filter((area) => area.scrollTop > 0).map((area) => ({ label: area.getAttribute("aria-label"), index: labelled(area.getAttribute("aria-label")).indexOf(area), scroll: area.scrollTop })),
    field: null,
  });

  const moveTo = (target: Place) => {
    for (const area of target.areas) {
      const found = labelled(area.label)[area.index];
      if (found) found.scrollTop = area.scroll;
    }
    body.scrollTop = target.scroll;
  };

  const paint = () => {
    if (!visible()) {
      renderWanted = true;
      return;
    }
    renderWanted = false;
    const active = document.activeElement;
    const inside = active instanceof HTMLElement && body.contains(active) ? active : null;
    const nodes = pageNodes();
    if (inside?.dataset.search !== undefined) {
      let keep: HTMLElement = inside;
      while (keep.parentElement !== body) keep = keep.parentElement!;
      const index = nodes.findIndex((node) => node instanceof HTMLElement && node.querySelector("[data-search]") !== null);
      if (index >= 0) {
        for (const child of [...body.children]) if (child !== keep) child.remove();
        keep.before(...nodes.slice(0, index));
        keep.after(...nodes.slice(index + 1));
        return;
      }
    }
    const label = inside?.getAttribute("aria-label") ?? null;
    const at = inside ? labelled(label).indexOf(inside) : -1;
    const value = inside?.dataset.value ?? null;
    const target = place ?? here();
    body.replaceChildren(...nodes);
    moveTo(target);
    if (!inside) return;
    const next = labelled(label)[Math.max(0, at)] ?? controls().find((item) => value !== null && item.dataset.value === value && item.textContent === inside.textContent);
    (next ?? body).focus({ preventScroll: true });
  };

  const render = () => {
    if (pointerDown || (dirty?.isConnected && document.activeElement === dirty)) {
      renderWanted = true;
      return;
    }
    paint();
  };

  const flush = () => {
    if (renderWanted) render();
  };

  const fill = (field: HTMLInputElement | HTMLTextAreaElement, kept: KeptField) => {
    field.focus({ preventScroll: true });
    if (field.value !== kept.value) {
      field.value = kept.value;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      let changed = false;
      field.addEventListener("change", () => (changed = true), { once: true });
      field.addEventListener("blur", () => changed || field.dispatchEvent(new Event("change", { bubbles: true })), { once: true });
    }
    field.setSelectionRange(kept.start, kept.end);
  };

  const settle = async (target: Place | null, reviewing: boolean) => {
    const touch = () => {
      if (place === target) place = null;
    };
    for (const type of TOUCHES) view.addEventListener(type, touch, { capture: true, passive: true });
    try {
      await ctx.reload();
      if (reviewing && state.count() > 0) await openReview();
      let field = target?.field ?? null;
      const until = Date.now() + PLACE_LIMIT_MS;
      while (target && place === target && visible() && panel === self) {
        const found = field && labelled(field.label)[field.index];
        if (field && isTextField(found)) {
          fill(found, field);
          field = null;
        }
        moveTo(target);
        if ((!field && Math.abs(body.scrollTop - target.scroll) <= 1) || Date.now() > until) place = null;
        else await wait(PLACE_STEP_MS);
      }
    } finally {
      for (const type of TOUCHES) view.removeEventListener(type, touch, true);
    }
  };

  const showPage = () => {
    renderNav();
    renderTitle();
    renderFolder();
    renderFooter();
    paint();
  };

  const blur = () => {
    if (view.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  };

  const openPage = (id: PageId, look = "", kept?: unknown) => {
    blur();
    find = look;
    page?.dispose?.();
    page = null;
    pageState = kept;
    review = null;
    info = pagesNow().find((item) => item.id === id)!;
    lastPage = id;
    dirty = null;
    place = null;
    body.scrollTop = 0;
    body.replaceChildren();
    showPage();
  };

  const go = (id: PageId) => {
    if (saving) {
      picker.value = info.id;
      return;
    }
    const picking = document.activeElement === picker;
    openPage(id);
    (picking ? picker : navItems.get(id)!).focus();
    void ctx.reload();
  };

  const setFolder = async (path: string) => {
    if (path === state.cwd || saving) return;
    if (state.cwdCount() > 0 && !(await ctx.ask(tr("settings.discard_unsaved_changes_and_switch_folders"), tr("settings.unsaved_change_will_be_lost", { count: state.count() }), tr("settings.discard_and_switch")))) return;
    if (state.cwdCount() > 0) state.discard();
    state.cwd = path;
    state.overview = null;
    openPage(info.id);
    await state.load();
    render();
  };

  const discard = async () => {
    if (!(await ctx.ask(tr("settings.revert_unsaved_change", { count: state.count() }), tr("settings.anything_you_havent_saved_to_a"), tr("settings.revert")))) return;
    state.discard();
    openPage(info.id);
  };

  const showAt = (target: Place | null) => {
    place = target;
    showPage();
    place = null;
    const found = target?.field && labelled(target.field.label)[target.field.index];
    if (visible() && isTextField(found)) fill(found, target!.field!);
  };

  const openReview = async () => {
    const field = page?.finish ? null : typed();
    const active = document.activeElement;
    blur();
    if (saving || page?.finish?.() === false) return;
    if (state.count() === 0) {
      message(tr("settings.no_unsaved_changes"));
      if (active instanceof HTMLElement && body.contains(active)) active.focus({ preventScroll: true });
      return;
    }
    reviewedFrom = { ...here(), field };
    try {
      review = await state.preview();
      messageLine.textContent = "";
    } catch (error) {
      message(errorText(error), "bad");
      page?.refocus?.();
      return;
    }
    if (!place) body.scrollTop = 0;
    showPage();
    if (visible()) body.focus();
  };

  const leaveReview = () => {
    if (saving) return;
    review = null;
    showAt(reviewedFrom);
  };

  const save = async () => {
    if (!review || saving) return;
    saving = true;
    renderFooter();
    try {
      const result = await state.save(review);
      const sessions = result.reloaded > 0 ? ` ${tr("settings.applied_to_open_panes", { count: result.reloaded })}` : "";
      const waiting = result.waiting > 0 ? ` ${tr("settings.busy_panes_apply_later", { count: result.waiting })}` : "";
      message(`${tr("settings.saved_to_files", { paths: result.paths.map(shortenHome).join(", ") })}${sessions}${waiting}`);
      saving = false;
      const target = reviewedFrom;
      openPage(info.id, "", page?.save?.());
      place = target;
      settled = settle(target, false);
    } catch (error) {
      saving = false;
      review = null;
      message(errorText(error), "bad");
      await state.load();
      showAt(reviewedFrom);
    }
  };

  const offPages = onSettingsPagesChanged(() => {
    fillNav();
    if (wanted !== info.id && lastPage === wanted && pagesNow().some((item) => item.id === wanted)) openPage(wanted);
    else render();
  });

  const dispose = () => {
    offPages();
    page?.dispose?.();
    window.removeEventListener("mouseup", releasePointer, true);
    window.removeEventListener("focus", refocused);
    if (messageTimer) clearTimeout(messageTimer);
    dropPreview();
    element.remove();
  };

  const dismiss = async () => {
    if (saving || asking > 0) return;
    blur();
    const count = state.count();
    if (count > 0 && !(await ctx.ask(tr("settings.discard_unsaved_change_and_close", { count }), tr("settings.anything_you_havent_saved_to_a"), tr("settings.discard_and_close")))) return;
    if (panel !== self) return;
    dispose();
    panel = null;
    announceCount();
    if (visible()) showScreen(back);
  };

  const focusables = (): HTMLElement[] => [...view.querySelectorAll<HTMLElement>("button, input, select, textarea")].filter((item) => !item.hasAttribute("disabled") && item.offsetParent !== null);

  const moveFocus = (delta: number) => {
    const list = focusables();
    const index = list.indexOf(document.activeElement as HTMLElement);
    list[(index + delta + list.length) % list.length]?.focus();
  };

  const selectKey = (target: HTMLSelectElement, event: KeyboardEvent): boolean => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step !== 0) {
      const next = target.selectedIndex + step;
      if (next < 0 || next >= target.options.length || target.options[next]!.value === OTHER_FOLDER) return true;
      target.selectedIndex = next;
      target.dispatchEvent(new Event("change"));
      return true;
    }
    if (event.key === "Enter" || event.key === " ") target.showPicker();
    return event.key === "Enter" || event.key === " ";
  };

  const findField = () => {
    const search = body.querySelector<HTMLInputElement>("[data-search]");
    search?.focus();
    search?.select();
  };

  const key = (event: KeyboardEvent): boolean => {
    const active = document.activeElement;
    const typing = isTextField(active);
    if (!review && !typing && page?.handleKey?.(event)) return true;
    if (event.isComposing) return false;
    const command = event.metaKey && !event.ctrlKey && !event.altKey;
    if (command && event.code === "KeyS") {
      if (review) void save();
      else void openReview();
      return true;
    }
    if (command && event.code === "KeyF") {
      findField();
      return true;
    }
    if (event.key === "Escape") {
      if (typing) {
        active.blur();
        body.focus();
      } else if (review) leaveReview();
      else if (!page?.back?.()) void dismiss();
      return true;
    }
    if (event.key === "Tab") {
      moveFocus(event.shiftKey ? -1 : 1);
      return true;
    }
    if (typing || event.metaKey) return false;
    if (active instanceof HTMLSelectElement && view.contains(active) && selectKey(active, event)) return true;
    if (active instanceof HTMLButtonElement && view.contains(active) && (event.key === "Enter" || event.key === " ")) {
      active.click();
      return true;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const delta = event.key === "ArrowDown" ? 1 : -1;
      if (active instanceof HTMLElement && nav.contains(active)) go(stepPage(info.id, delta));
      else body.scrollBy({ top: delta * 60 });
      return true;
    }
    if (event.key === "PageDown" || event.key === "PageUp") {
      body.scrollBy({ top: (event.key === "PageDown" ? 1 : -1) * body.clientHeight * 0.9 });
      return true;
    }
    return false;
  };

  const releasePointer = () =>
    setTimeout(() => {
      pointerDown = false;
      flush();
    });
  element.addEventListener("mousedown", () => (pointerDown = true), true);
  window.addEventListener("mouseup", releasePointer, true);
  const refocused = () => {
    if (visible() && !review) page?.refocus?.();
  };
  window.addEventListener("focus", refocused);
  body.addEventListener(
    "input",
    (event) => {
      const target = event.target as HTMLElement;
      if (isTextField(target) && target.dataset.search === undefined) dirty = target;
    },
    true,
  );
  const commit = () => {
    dirty = null;
    setTimeout(flush);
  };
  body.addEventListener(
    "change",
    (event) => {
      if (event.target instanceof HTMLSelectElement) pointerDown = false;
      commit();
    },
    true,
  );
  body.addEventListener("focusout", commit, true);
  body.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Enter" && !event.isComposing && event.target instanceof HTMLInputElement) commit();
    },
    true,
  );

  const typed = (): KeptField | null => {
    const active = document.activeElement;
    if (!isTextField(active) || !body.contains(active)) return null;
    const label = active.getAttribute("aria-label");
    return { label, index: labelled(label).indexOf(active), value: active.value, start: active.selectionStart ?? 0, end: active.selectionEnd ?? 0 };
  };

  const self: Panel = {
    opened(from) {
      if (!fresh || !initial.place) back = from;
      const target = place;
      renderFolder();
      previewTheme();
      paint();
      if (fresh && !target) navItems.get(info.id)!.focus();
      if (!fresh) page?.refresh?.();
      settled = settle(target, fresh && initial.review === true);
      fresh = false;
    },
    closed() {
      place ??= here();
      dropPreview();
    },
    show(id, cwd, look) {
      if (saving) return;
      const same = id === info.id && id !== "team" && !look && !review;
      if (!same) openPage(id, look);
      if (cwd) void setFolder(cwd);
      if (visible()) void ctx.reload();
    },
    find: findField,
    capture: (event) => !review && !isTextField(document.activeElement) && (page?.grabKey?.(event) ?? false),
    key,
    dismiss,
    dispose,
    count: () => state.count(),
    busy: () => saving || asking > 0,
    save: () => ({ page: info.id, cwd: state.cwd, back, review: review !== null, edits: state.edits(), view: page ? page.save?.() : pageState, place: { ...(place ?? here()), field: visible() ? typed() : null } }),
    settled: () => settled,
  };

  lastPage = info.id;
  view.append(element);
  showPage();
  return self;
}

function announceCount(): void {
  const count = unsavedSettings();
  if (count === shownCount) return;
  shownCount = count;
  hooks.renderSidebar();
}
