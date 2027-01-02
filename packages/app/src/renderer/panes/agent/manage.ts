import { folderOf } from "@handler/shared/talk/home";
import { passMessage } from "../../message-send.js";
import { tr } from "@handler/shared/i18n";
import { prefs } from "../../prefs.js";
import { shortenHome } from "../../home.js";
import { moveSession } from "../../folders.js";
import type { AgentUiMemoryFile, AgentUiSettingsFile, AgentUiSettingsResult, AgentUiSettingsScope, AgentUiState } from "@handler/shared";
import type { HandlerBridge } from "../../bridge.js";
import { openSettingsPage } from "../../settings/index.js";
import { agentCan } from "@handler/shared/agent-features";
import { agentDisplayName } from "@handler/shared/agent-names";
import { McpPanel } from "../../settings/mcp-panel.js";
import { button } from "../../settings/ui.js";
import type { SlashCommandInfo } from "./composer.js";
import { AGENT_UI_METHODS } from "./constants.js";
import { listDialog, type Dialog } from "./dialogs.js";
import { icon, spinner } from "./icons.js";
import "./manage.css";
import { safeMarkdown } from "./sanitize.js";
import type { Transcript } from "./transcript.js";
import { el, renderDiff, toolDisplayName, toolSummary } from "./view.js";

type Json = Record<string, any>;

export interface ManageContext {
  paneId: string;
  call(method: string, params?: Record<string, unknown>): Promise<unknown>;
  bridge: HandlerBridge;
  state(): AgentUiState | null;
  transcript: Transcript;
  commands(): SlashCommandInfo[];
  open(dialog: Dialog | null): void;
  toast(text: string): void;
  error(error: unknown): void;
  reloadCommands(): Promise<void>;
  reloadKeybindings(): void;
  refreshStatusLine(): void;
  scrollElement: HTMLElement;
}

export const MANAGE_COMMANDS: SlashCommandInfo[] = [
  { name: "config", description: tr("chat.open_settings"), argumentHint: "[key=value]", aliases: ["settings"] },
  { name: "permissions", description: tr("chat.manage_permission_rules_and_working_folders"), argumentHint: "", aliases: ["allowed-tools"] },
  { name: "memory", description: tr("chat.edit_claude_md_and_memory"), argumentHint: "" },
  { name: "hooks", description: tr("chat.manage_hooks"), argumentHint: "" },
  { name: "plugin", description: tr("chat.manage_claude_code_plugins"), argumentHint: "[list|enable|disable] [name]" },
  { name: "skills", description: tr("chat.manage_skills"), argumentHint: "" },
  { name: "mcp", description: tr("mcp.manage"), argumentHint: "[reconnect|enable|disable [<server>|all]]" },
  { name: "add-dir", description: tr("chat.add_a_working_folder"), argumentHint: "<path>" },
  { name: "cd", description: tr("chat.change_the_working_folder_and_keep"), argumentHint: "<path>" },
  { name: "diff", description: tr("chat.show_uncommitted_changes"), argumentHint: "" },
  { name: "btw", description: tr("chat.ask_a_question_without_adding_it"), argumentHint: "[question]" },
  { name: "statusline", description: tr("chat.set_up_the_status_line"), argumentHint: "[description|delete]" },
  { name: "keybindings", description: tr("chat.open_the_keyboard_shortcuts_file"), argumentHint: "" },
  { name: "scroll-speed", description: tr("chat.change_scroll_speed"), argumentHint: "[1-10]" },
];

interface Row {
  label: string;
  value: string;
  meta?: string;
  detail?: string;
  check?: boolean;
  action?: boolean;
}

interface Tab {
  name: string;
  rows(): Row[];
  hint: string;
  choose(row: Row): void;
  key?(event: KeyboardEvent, row: Row | null): boolean;
}

function panelDialog(title: string, tabs: Tab[], options: { initial?: number; description?: (tab: number) => string | null; onClose(): void; className?: string }): Dialog & { render(): void; tab(): number } {
  const element = el("div", `ag-dialog ag-manage${options.className ? ` ${options.className}` : ""}`);
  element.tabIndex = -1;
  const head = el("div", "ag-dialog-title", title);
  const tabBar = el("div", "ag-question-tabs");
  const desc = el("div", "ag-dialog-desc");
  const list = el("div", "ag-choices ag-manage-list");
  const hint = el("div", "ag-hint");
  element.append(head);
  if (tabs.length > 1) element.append(tabBar);
  element.append(desc, list, hint);
  let current = Math.min(options.initial ?? 0, tabs.length - 1);
  let index = 0;
  let rows: Row[] = [];
  const render = () => {
    tabBar.replaceChildren();
    tabs.forEach((tab, i) => {
      const button = el("button", `ag-question-tab${i === current ? " selected" : ""}`, tab.name);
      button.type = "button";
      button.addEventListener("click", () => {
        current = i;
        index = 0;
        render();
      });
      tabBar.appendChild(button);
    });
    const text = options.description?.(current) ?? null;
    desc.textContent = text ?? "";
    desc.hidden = !text;
    const tab = tabs[current]!;
    rows = tab.rows();
    index = Math.max(0, Math.min(index, rows.length - 1));
    list.replaceChildren();
    rows.forEach((row, i) => {
      const item = el("button", `ag-choice${i === index ? " selected" : ""}${row.action ? " ag-manage-action" : ""}`);
      item.type = "button";
      if (row.check !== undefined) {
        const mark = el("span", `ag-mark checkbox${row.check ? " checked" : ""}`);
        if (row.check) mark.appendChild(icon("check"));
        item.appendChild(mark);
      }
      item.appendChild(el("span", "ag-choice-label", row.label));
      if (row.meta) item.appendChild(el("span", "ag-choice-hint", row.meta));
      if (row.detail) item.appendChild(el("span", "ag-choice-desc ag-manage-desc", row.detail));
      item.addEventListener("mousemove", () => {
        if (index === i) return;
        index = i;
        for (const [at, row] of [...list.children].entries()) row.classList.toggle("selected", at === i);
      });
      item.addEventListener("click", () => tab.choose(row));
      list.appendChild(item);
    });
    if (!rows.length) list.appendChild(el("div", "ag-hint", tr("chat.nothing_here")));
    hint.textContent = `${tabs.length > 1 ? `${tr("chat.move_between_tabs")} · ` : ""}${tab.hint}`;
    list.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  };
  render();
  return {
    element,
    render,
    tab: () => current,
    focus: () => element.focus(),
    handleKey(event) {
      const tab = tabs[current]!;
      if (tab.key?.(event, rows[index] ?? null)) return true;
      if (event.key === "Escape") options.onClose();
      else if (tabs.length > 1 && (event.key === "ArrowRight" || event.key === "ArrowLeft" || event.key === "Tab")) {
        const step = event.key === "ArrowLeft" || (event.key === "Tab" && event.shiftKey) ? -1 : 1;
        current = (current + step + tabs.length) % tabs.length;
        index = 0;
        render();
      } else if (event.key === "ArrowDown" || (event.ctrlKey && event.key.toLowerCase() === "n")) {
        index = Math.min(rows.length - 1, index + 1);
        render();
      } else if (event.key === "ArrowUp" || (event.ctrlKey && event.key.toLowerCase() === "p")) {
        index = Math.max(0, index - 1);
        render();
      } else if (event.key === "Enter") {
        if (rows[index]) tab.choose(rows[index]!);
      } else return false;
      return true;
    },
  };
}

function buttonRow(buttons: { label: string; primary?: boolean; run(): void }[]): HTMLElement {
  const row = el("div", "ag-manage-buttons");
  for (const b of buttons) {
    const button = el("button", `ag-manage-button${b.primary ? " primary" : ""}`, b.label);
    button.type = "button";
    button.addEventListener("click", () => b.run());
    row.appendChild(button);
  }
  return row;
}

interface Field {
  name: string;
  label: string;
  value?: string;
  placeholder?: string;
  options?: { label: string; value: string }[];
}

function formDialog(title: string, description: string | null, fields: Field[], submitLabel: string, onSubmit: (values: Record<string, string>) => void, onClose: () => void, extra: { label: string; run(): void }[] = []): Dialog {
  const element = el("div", "ag-dialog ag-manage");
  element.tabIndex = -1;
  element.appendChild(el("div", "ag-dialog-title", title));
  if (description) element.appendChild(el("div", "ag-dialog-desc", description));
  const controls: (HTMLInputElement | HTMLSelectElement)[] = [];
  const submit = () => {
    const values: Record<string, string> = {};
    fields.forEach((f, i) => (values[f.name] = controls[i]!.value));
    onSubmit(values);
  };
  for (const field of fields) {
    const row = el("div", "ag-form-row");
    row.appendChild(el("label", undefined, field.label));
    let control: HTMLInputElement | HTMLSelectElement;
    if (field.options) {
      control = el("select", "ag-other-input");
      for (const option of field.options) {
        const item = el("option", undefined, option.label);
        item.value = option.value;
        control.appendChild(item);
      }
      if (field.value) control.value = field.value;
    } else {
      control = el("input", "ag-other-input");
      control.value = field.value ?? "";
      control.placeholder = field.placeholder ?? "";
      control.spellcheck = false;
    }
    control.addEventListener("keydown", (event) => {
      if ((event as KeyboardEvent).isComposing || (event as KeyboardEvent).keyCode === 229) return;
      if ((event as KeyboardEvent).key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        submit();
      } else if ((event as KeyboardEvent).key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    });
    controls.push(control);
    row.appendChild(control);
    element.appendChild(row);
  }
  element.appendChild(buttonRow([{ label: submitLabel, primary: true, run: submit }, ...extra, { label: tr("chat.cancel"), run: onClose }]));
  element.appendChild(el("div", "ag-hint", tr("chat.enter_to_confirm_esc_to_cancel")));
  return {
    element,
    focus: () => (controls[0] ?? element).focus(),
    handleKey(event) {
      if (event.key === "Escape") {
        onClose();
        return true;
      }
      if (event.key === "Enter") {
        submit();
        return true;
      }
      return false;
    },
  };
}

function choiceDialog(title: string, description: string | null, choices: { label: string; hint?: string; run(): void }[], onClose: () => void): Dialog {
  return listDialog(
    title,
    choices.map((c, i) => ({ label: c.label, meta: c.hint, value: String(i) })),
    {
      hint: description ?? undefined,
      onChoose: (value) => choices[Number(value)]?.run(),
      onClose,
    },
  );
}

function fileEditorDialog(title: string, path: string, content: string, exists: boolean, writable: boolean, onSave: (text: string) => void, onClose: () => void): Dialog {
  const element = el("div", "ag-dialog ag-manage ag-file-editor");
  element.tabIndex = -1;
  element.appendChild(el("div", "ag-dialog-title", title));
  element.appendChild(el("div", "ag-dialog-desc", [shortenHome(path), ...(exists ? [] : [`(${tr("chat.new_file")})`]), ...(writable ? [] : [`(${tr("chat.view_only")})`])].join(" ")));
  const editor = el("textarea", "ag-plan-body ag-plan-editor ag-file-text");
  editor.value = content;
  editor.spellcheck = false;
  editor.readOnly = !writable;
  element.appendChild(editor);
  const save = () => onSave(editor.value);
  const close = () => {
    if (editor.value !== content && writable) {
      element.querySelector(".ag-manage-unsaved")?.remove();
      const warn = el("div", "ag-dialog-reason ag-manage-unsaved", tr("chat.not_saved_press_esc_again_to"));
      element.insertBefore(warn, editor.nextSibling);
      content = editor.value;
      return;
    }
    onClose();
  };
  editor.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key.toLowerCase() === "s" && event.metaKey && writable) {
      event.preventDefault();
      event.stopPropagation();
      save();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  });
  element.appendChild(buttonRow([...(writable ? [{ label: tr("chat.save"), primary: true, run: save }] : []), { label: writable ? tr("chat.cancel") : tr("chat.close"), run: onClose }]));
  element.appendChild(el("div", "ag-hint", writable ? tr("chat.s_to_save_esc_to_close") : tr("chat.esc_to_close")));
  return {
    element,
    focus: () => editor.focus(),
    handleKey(event) {
      if (event.target === editor) return false;
      if (event.key === "Escape") {
        close();
        return true;
      }
      return false;
    },
  };
}

const SCOPE_LABEL: Record<AgentUiSettingsScope, string> = { user: tr("chat.all_folders"), project: tr("chat.this_folder_shared"), local: tr("chat.this_folder_only_me") };
const MEMORY_LABEL: Record<AgentUiMemoryFile["scope"], string> = { managed: tr("chat.administrator_instructions"), user: tr("chat.instructions_for_all_folders"), project: tr("chat.instructions_for_this_folder"), local: tr("chat.instructions_for_this_folder_only_me"), rules: tr("chat.rule_file"), parent: tr("chat.instructions_from_a_parent_folder"), import: tr("chat.imported_file"), nested: tr("chat.instructions_from_a_subfolder"), auto: tr("chat.auto_memory") };

function memoryDetail(file: AgentUiMemoryFile): string | undefined {
  if (!file.exists) return tr("chat.this_file_doesnt_exist_yet_saving");
  const notes = [file.imported_by ? tr("chat.imported_by", { file: shortenHome(file.imported_by) }) : "", file.excluded ? tr("chat.not_read") : ""].filter(Boolean);
  return notes.join(" · ") || undefined;
}

const RULE_BEHAVIORS = ["allow", "ask", "deny"] as const;
type RuleBehavior = (typeof RULE_BEHAVIORS)[number];

interface ConfigItem {
  key: string;
  label: string;
  kind: "bool" | "enum" | "text";
  values?: string[];
  scope?: AgentUiSettingsScope;
}

const CONFIG_ITEMS: ConfigItem[] = [
  { key: "model", label: tr("chat.model"), kind: "text" },
  { key: "effortLevel", label: tr("settings.effort"), kind: "enum", values: ["low", "medium", "high", "xhigh"] },
  { key: "permissions.defaultMode", label: tr("chat.default_permission_mode"), kind: "enum", values: ["default", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions"] },
  { key: "editorMode", label: tr("chat.input_box_editing_mode"), kind: "enum", values: ["normal", "vim"] },
  { key: "verbose", label: tr("chat.verbose_output"), kind: "bool" },
  { key: "autoCompactEnabled", label: tr("chat.auto_compact"), kind: "bool" },
  { key: "alwaysThinkingEnabled", label: tr("chat.thinking"), kind: "bool" },
  { key: "autoMemoryEnabled", label: tr("chat.auto_memory"), kind: "bool" },
  { key: "spinnerTipsEnabled", label: tr("chat.show_tips"), kind: "bool" },
  { key: "respectGitignore", label: tr("chat.follow_gitignore_in_file_search"), kind: "bool" },
  { key: "inputNeededNotifEnabled", label: tr("chat.notify_when_an_answer_is_needed"), kind: "bool" },
  { key: "agentPushNotifEnabled", label: tr("chat.notify_when_finished"), kind: "bool" },
  { key: "outputStyle", label: tr("chat.output_style"), kind: "text", scope: "local" },
  { key: "language", label: tr("chat.language"), kind: "text" },
];

function getPath(settings: Json, key: string): unknown {
  return key.split(".").reduce<unknown>((value, part) => (value && typeof value === "object" ? (value as Json)[part] : undefined), settings);
}

function shown(value: unknown): string {
  if (value === undefined) return "default";
  if (value === true) return "on";
  if (value === false) return "off";
  return typeof value === "string" ? value : JSON.stringify(value);
}

function parseValue(raw: string): unknown {
  const text = raw.trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function parseDiff(text: string): { path: string; added: number; removed: number; hunks: { oldStart: number; newStart: number; lines: string[] }[] }[] {
  const files: { path: string; added: number; removed: number; hunks: { oldStart: number; newStart: number; lines: string[] }[] }[] = [];
  let file: (typeof files)[number] | null = null;
  let hunk: { oldStart: number; newStart: number; lines: string[] } | null = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const match = / b\/(.*)$/.exec(line);
      file = { path: match?.[1] ?? line.slice(11), added: 0, removed: 0, hunks: [] };
      files.push(file);
      hunk = null;
    } else if (file && !hunk && line.startsWith("+++ ")) {
      const path = line.slice(4).replace(/^b\//, "");
      if (path !== "/dev/null") file.path = path;
    } else if (file && line.startsWith("@@")) {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      hunk = { oldStart: Number(match?.[1] ?? 1), newStart: Number(match?.[2] ?? 1), lines: [] };
      file.hunks.push(hunk);
    } else if (hunk && file && (line.startsWith("+") || line.startsWith("-") || line.startsWith(" "))) {
      hunk.lines.push(line);
      if (line.startsWith("+")) file.added += 1;
      else if (line.startsWith("-")) file.removed += 1;
    }
  }
  return files;
}

export function createManager(ctx: ManageContext): { run(name: string, args: string): boolean; accountRows(): Promise<[string, string][]>; dispose(): void } {
  let lastBtw: { question: string; answer: string | null; error: string | null } | null = null;
  const close = () => ctx.open(null);
  const cwd = () => ctx.state()?.cwd ?? ctx.transcript.info.cwd ?? "";

  const loadSettings = async (): Promise<AgentUiSettingsResult> => (await ctx.call(AGENT_UI_METHODS.settings)) as unknown as AgentUiSettingsResult;
  const writeSettings = async (scope: AgentUiSettingsScope, set: Record<string, unknown>) => ctx.call(AGENT_UI_METHODS.writeSettings, { scope, set });
  const fileOf = (data: AgentUiSettingsResult, scope: AgentUiSettingsScope): AgentUiSettingsFile => data.files.find((f) => f.scope === scope)!;
  const effective = (data: AgentUiSettingsResult, key: string): { value: unknown; scope: AgentUiSettingsScope | null } => {
    for (const scope of ["local", "project", "user"] as const) {
      const value = getPath(fileOf(data, scope).settings, key);
      if (value !== undefined) return { value, scope };
    }
    return { value: undefined, scope: null };
  };

  const setValue = async (data: AgentUiSettingsResult, item: ConfigItem | { key: string; scope?: AgentUiSettingsScope }, value: unknown) => {
    const scope = item.scope ?? "user";
    const [head, ...rest] = item.key.split(".");
    if (rest.length) {
      const base = { ...((fileOf(data, scope).settings[head!] as Json | undefined) ?? {}) };
      if (value === null) delete base[rest.join(".")];
      else base[rest.join(".")] = value;
      await writeSettings(scope, { [head!]: Object.keys(base).length ? base : null });
    } else await writeSettings(scope, { [head!]: value });
  };

  async function openConfig(args: string): Promise<void> {
    if (args) {
      const pairs = args.split(/\s+(?=[\w.]+=)/).map((p) => /^([\w.]+)=(.*)$/.exec(p.trim())).filter((m): m is RegExpExecArray => !!m);
      if (!pairs.length) {
        ctx.toast(tr("chat.enter_it_as_config_name_value"));
        return;
      }
      const data = await loadSettings();
      for (const [, key, raw] of pairs) {
        const item = CONFIG_ITEMS.find((i) => i.key === key) ?? { key: key! };
        await setValue(data, item, parseValue(raw!));
      }
      ctx.toast(tr("chat.saved", { names: pairs.map((p) => p[1]).join(", ") }));
      return;
    }
    let data = await loadSettings();
    const refresh = async () => {
      data = await loadSettings();
      dialog.render();
    };
    const change = (item: ConfigItem, value: unknown) =>
      void setValue(data, item, value)
        .then(refresh)
        .catch(ctx.error);
    const dialog = panelDialog(
      tr("chat.settings"),
      [
        {
          name: tr("chat.settings"),
          hint: tr("chat.enter_to_change_backspace_for_the"),
          rows: () =>
            CONFIG_ITEMS.map((item) => {
              const { value, scope } = effective(data, item.key);
              return { label: item.label, value: item.key, meta: `${shown(value)}${scope && scope !== (item.scope ?? "user") ? ` · ${SCOPE_LABEL[scope]}` : ""}`, check: item.kind === "bool" && value !== undefined ? value === true : undefined };
            }),
          choose: (row) => {
            const item = CONFIG_ITEMS.find((i) => i.key === row.value)!;
            const own = getPath(fileOf(data, item.scope ?? "user").settings, item.key);
            if (item.kind === "bool") change(item, own === true ? false : true);
            else if (item.kind === "enum") {
              const values = item.values!;
              const next = values[(values.indexOf(String(own ?? effective(data, item.key).value ?? values[values.length - 1])) + 1) % values.length]!;
              change(item, next);
            } else {
              ctx.open(
                formDialog(item.label, tr("chat.saved_to_leave_empty_to_use", { path: shortenHome(fileOf(data, item.scope ?? "user").path) }), [{ name: "value", label: item.key, value: own === undefined ? "" : String(own) }], tr("chat.save"), (values) => {
                  ctx.open(dialog);
                  change(item, parseValue(values.value ?? ""));
                }, () => ctx.open(dialog)),
              );
            }
          },
          key: (event, row) => {
            if (!row || (event.key !== " " && event.key !== "Backspace" && event.key !== "Delete")) return false;
            const item = CONFIG_ITEMS.find((i) => i.key === row.value)!;
            if (event.key === " ") dialog.handleKey(new KeyboardEvent("keydown", { key: "Enter" }));
            else change(item, null);
            return true;
          },
        },
      ],
      { description: () => tr("chat.saved_to", { path: shortenHome(fileOf(data, "user").path) }), onClose: close },
    );
    ctx.open(dialog);
  }

  async function openPermissions(initial = 0): Promise<void> {
    let data = await loadSettings();
    const refresh = async () => {
      data = await loadSettings();
      dialog.render();
      ctx.open(dialog);
    };
    const rulesOf = (behavior: RuleBehavior) =>
      (["local", "project", "user"] as const).flatMap((scope) => {
        const list = (fileOf(data, scope).settings.permissions as Json | undefined)?.[behavior];
        return Array.isArray(list) ? list.map((rule: string) => ({ rule, scope })) : [];
      });
    const editPermissions = async (scope: AgentUiSettingsScope, edit: (permissions: Json) => void) => {
      const fresh = await loadSettings();
      const permissions = { ...((fileOf(fresh, scope).settings.permissions as Json | undefined) ?? {}) };
      edit(permissions);
      await writeSettings(scope, { permissions });
    };
    const addRule = (behavior: RuleBehavior, initialRule = "") =>
      ctx.open(
        formDialog(
          tr("chat.add_a_rule", { kind: behavior }),
          tr("chat.enter_a_tool_name_or_tool"),
          [
            { name: "rule", label: tr("chat.permission_rule"), value: initialRule, placeholder: "Bash(npm run *)" },
            { name: "scope", label: tr("chat.where_do_you_want_to_save"), value: "local", options: (["local", "project", "user"] as const).map((s) => ({ label: `${SCOPE_LABEL[s]} · ${shortenHome(fileOf(data, s).path)}`, value: s })) },
          ],
          tr("chat.add_rule"),
          (values) => {
            const rule = values.rule?.trim();
            if (!rule) return;
            void editPermissions(values.scope as AgentUiSettingsScope, (p) => {
              const list: string[] = Array.isArray(p[behavior]) ? [...p[behavior]] : [];
              if (!list.includes(rule)) list.push(rule);
              p[behavior] = list;
            })
              .then(() => ctx.toast(tr("chat.added_to", { kind: behavior, rule })))
              .then(refresh)
              .catch(ctx.error);
          },
          () => ctx.open(dialog),
        ),
      );
    const removeRule = (behavior: RuleBehavior, rule: string, scope: AgentUiSettingsScope) =>
      ctx.open(
        choiceDialog(
          tr("chat.delete_this_rule_from", { kind: behavior }),
          `${rule} · ${SCOPE_LABEL[scope]}`,
          [
            {
              label: tr("chat.delete"),
              run: () =>
                void editPermissions(scope, (p) => {
                  p[behavior] = (Array.isArray(p[behavior]) ? p[behavior] : []).filter((r: string) => r !== rule);
                  if (!p[behavior].length) delete p[behavior];
                })
                  .then(refresh)
                  .catch(ctx.error),
            },
            { label: tr("chat.cancel"), run: () => ctx.open(dialog) },
          ],
          () => ctx.open(dialog),
        ),
      );
    const ruleTab = (behavior: RuleBehavior): Tab => ({
      name: behavior[0]!.toUpperCase() + behavior.slice(1),
      hint: tr("chat.enter_to_add_or_delete_esc"),
      rows: () => [{ label: tr("chat.new_rule"), value: "", action: true }, ...rulesOf(behavior).map((r) => ({ label: r.rule, value: `${r.scope}\u0000${r.rule}`, meta: SCOPE_LABEL[r.scope] }))],
      choose: (row) => {
        if (!row.value) addRule(behavior);
        else {
          const [scope, rule] = row.value.split("\u0000") as [AgentUiSettingsScope, string];
          removeRule(behavior, rule, scope);
        }
      },
      key: (event, row) => {
        if ((event.key === "Backspace" || event.key === "Delete") && row?.value) {
          const [scope, rule] = row.value.split("\u0000") as [AgentUiSettingsScope, string];
          removeRule(behavior, rule, scope);
          return true;
        }
        return false;
      },
    });
    const denials = () =>
      ctx.transcript.items.filter((item): item is Extract<typeof item, { kind: "tool" }> => item.kind === "tool" && !!(item as Json).denied).reverse();
    const ruleFor = (name: string, input: Json): string => {
      if (name === "Bash" && typeof input.command === "string") return `Bash(${input.command.trim().split(/\s+/)[0]} *)`;
      if (typeof input.file_path === "string") return `${name}(${input.file_path})`;
      if (name === "WebFetch" && typeof input.url === "string") {
        try {
          return `WebFetch(domain:${new URL(input.url).hostname})`;
        } catch {
          return name;
        }
      }
      return name;
    };
    const dialog = panelDialog(
      tr("chat.permissions"),
      [
        ruleTab("allow"),
        ruleTab("ask"),
        ruleTab("deny"),
        {
          name: tr("chat.working_folders"),
          hint: tr("chat.enter_to_add_or_remove_esc"),
          rows: () => {
            const rows: Row[] = [{ label: tr("chat.add_folder"), value: "", action: true }, { label: cwd(), value: "\u0001", meta: tr("chat.folder_opened_first") }];
            for (const dir of data.added_directories) rows.push({ label: dir, value: `session\u0000${dir}`, meta: tr("chat.this_session") });
            for (const scope of ["local", "project", "user"] as const) {
              const dirs = (fileOf(data, scope).settings.permissions as Json | undefined)?.additionalDirectories;
              if (Array.isArray(dirs)) for (const dir of dirs) rows.push({ label: String(dir), value: `${scope}\u0000${dir}`, meta: SCOPE_LABEL[scope] });
            }
            return rows;
          },
          choose: (row) => {
            if (!row.value) {
              addDirectory("", () => ctx.open(dialog), refresh);
              return;
            }
            if (row.value === "\u0001" || row.value.startsWith("session\u0000")) return;
            const [scope, dir] = row.value.split("\u0000") as [AgentUiSettingsScope, string];
            ctx.open(
              choiceDialog(
                tr("chat.remove_this_folder"),
                `${dir} · ${SCOPE_LABEL[scope]}`,
                [
                  {
                    label: tr("chat.remove_2"),
                    run: () =>
                      void editPermissions(scope, (p) => {
                        p.additionalDirectories = (Array.isArray(p.additionalDirectories) ? p.additionalDirectories : []).filter((d: string) => d !== dir);
                        if (!p.additionalDirectories.length) delete p.additionalDirectories;
                      })
                        .then(refresh)
                        .catch(ctx.error),
                  },
                  { label: tr("chat.cancel"), run: () => ctx.open(dialog) },
                ],
                () => ctx.open(dialog),
              ),
            );
          },
        },
        {
          name: tr("chat.recently_denied"),
          hint: tr("chat.enter_to_add_an_allow_rule"),
          rows: () =>
            denials().map((tool) => ({
              label: `${toolDisplayName(tool.name)}(${toolSummary(tool.name, tool.input, cwd())})`,
              value: tool.id,
              detail: String((tool as Json).denied),
            })),
          choose: (row) => {
            const tool = denials().find((t) => t.id === row.value);
            if (tool) addRule("allow", ruleFor(tool.name, tool.input));
          },
        },
      ],
      { initial, description: (t) => (t < 3 ? tr("chat.checked_in_this_order_deny_ask") : t === 3 ? tr("chat.claude_can_read_and_edit_files") : tr("chat.tools_that_a_rule_or_auto")), onClose: close },
    );
    ctx.open(dialog);
  }

  const remembers = (): boolean => agentCan(ctx.state(), "settings");

  function addDirectory(initial: string, back: () => void, after: () => Promise<void> | void = () => {}): void {
    const ask = (path: string) =>
      ctx.open(
        choiceDialog(
          tr("chat.add_a_working_folder"),
          remembers() ? tr("chat.claude_code_will_be_able_to", { path }) : tr("chat.agent_will_be_able_to_read", { agent: agentDisplayName(ctx.state()?.agent), path }),
          [
            { label: tr("chat.add_for_this_session_only"), run: () => run(path, false) },
            ...(remembers() ? [{ label: tr("chat.add_and_use_in_future_sessions"), hint: tr("chat.this_folder_only_me"), run: () => run(path, true) }] : []),
            { label: tr("chat.cancel"), hint: "(Esc)", run: back },
          ],
          back,
        ),
      );
    const run = (path: string, remember: boolean) =>
      void ctx
        .call(AGENT_UI_METHODS.addDir, { path, remember })
        .then((result) => ctx.toast(tr(remember ? "chat.folder_added_and_kept" : "chat.folder_added", { path: String((result as Json).path) })))
        .then(after)
        .then(() => {
          if (back === close) close();
        })
        .catch(ctx.error);
    if (initial) ask(initial);
    else
      ctx.open(
        formDialog(tr("chat.add_a_working_folder"), tr("chat.enter_a_folder_path"), [{ name: "path", label: tr("chat.folder"), placeholder: "../other-project" }], tr("chat.next_2"), (v) => v.path?.trim() && ask(v.path.trim()), back),
      );
  }

  async function openMemory(): Promise<void> {
    let data = await loadSettings();
    const dialog = panelDialog(
      tr("chat.claude_md_and_instructions"),
      [
        {
          name: tr("chat.claude_md_and_instructions"),
          hint: tr("chat.enter_to_open_esc_to_close"),
          rows: () => [
            { label: tr("chat.auto_memory"), value: "\u0001", check: effective(data, "autoMemoryEnabled").value !== false, meta: shown(effective(data, "autoMemoryEnabled").value) },
            ...data.memory.filter((file) => file.writable || file.scope === "managed").map((file) => ({ label: MEMORY_LABEL[file.scope], value: file.path, meta: shortenHome(file.path), detail: memoryDetail(file) })),
          ],
          choose: (row) => {
            if (row.value === "\u0001") {
              const own = getPath(fileOf(data, "user").settings, "autoMemoryEnabled");
              void writeSettings("user", { autoMemoryEnabled: own === false ? true : false })
                .then(async () => {
                  data = await loadSettings();
                  dialog.render();
                })
                .catch(ctx.error);
              return;
            }
            const file = data.memory.find((f) => f.path === row.value)!;
            void editFile(MEMORY_LABEL[file.scope], file.path, file.writable, "", () => ctx.open(dialog));
          },
        },
      ],
      { description: () => tr("chat.files_claude_reads_each_time_a"), onClose: close },
    );
    ctx.open(dialog);
  }

  async function editFile(title: string, path: string, writable: boolean, template: string, back: () => void): Promise<void> {
    const file = (await ctx.call(AGENT_UI_METHODS.readFile, { path })) as unknown as { exists: boolean; content: string };
    ctx.open(
      fileEditorDialog(title, path, file.exists ? file.content : template, file.exists, writable, (text) => {
        void ctx
          .call(AGENT_UI_METHODS.writeFile, { path, content: text })
          .then(() => ctx.toast(tr("chat.saved_2", { path: shortenHome(path) })))
          .then(back)
          .catch(ctx.error);
      }, back),
    );
  }

  async function initMessage(): Promise<Json | null> {
    const history = (await ctx.call(AGENT_UI_METHODS.history)) as unknown as { messages: { message: Json }[] };
    let init: Json | null = null;
    for (const entry of history.messages ?? []) if (entry.message?.type === "system" && entry.message?.subtype === "init") init = entry.message;
    return init;
  }

  async function togglePlugin(name: string, enabled: boolean): Promise<Json[] | null> {
    const data = await loadSettings();
    const current = { ...((fileOf(data, "user").settings.enabledPlugins as Json | undefined) ?? {}) };
    current[name] = enabled;
    const written = (await writeSettings("user", { enabledPlugins: current })) as { plugins?: Json[] | null };
    await ctx.reloadCommands();
    ctx.toast(tr(enabled ? "settings.turned_on" : "settings.turned_off", { name }));
    return written.plugins ?? null;
  }

  async function openPlugins(args: string): Promise<void> {
    const [sub, ...rest] = args.split(/\s+/).filter(Boolean);
    const target = rest.join(" ");
    if ((sub === "enable" || sub === "disable") && target) {
      await togglePlugin(target, sub === "enable");
      return;
    }
    if (sub && sub !== "list") {
      ctx.toast(tr("chat.plugin_isnt_available_in_handler", { sub }));
      return;
    }
    let data = await loadSettings();
    let loaded: Json[] = ((await initMessage())?.plugins as Json[] | undefined) ?? [];
    const enabledMap = (): Map<string, { enabled: boolean; scope: AgentUiSettingsScope }> => {
      const map = new Map<string, { enabled: boolean; scope: AgentUiSettingsScope }>();
      for (const scope of ["user", "project", "local"] as const) {
        const plugins = fileOf(data, scope).settings.enabledPlugins as Json | undefined;
        if (plugins && typeof plugins === "object") for (const [name, value] of Object.entries(plugins)) map.set(name, { enabled: value === true, scope });
      }
      return map;
    };
    const dialog = panelDialog(
      tr("chat.plugins"),
      [
        {
          name: tr("chat.installed"),
          hint: tr("chat.enter_to_turn_on_or_off"),
          rows: () => {
            const map = enabledMap();
            const keyOf = (p: Json) => String(p.source ?? p.name);
            const keys = new Set([...map.keys(), ...loaded.map(keyOf)]);
            return [...keys].sort().map((key) => {
              const setting = map.get(key);
              const plugin = loaded.find((p) => keyOf(p) === key);
              const builtin = !setting && plugin && !plugin.source;
              return {
                label: key,
                value: builtin ? `\u0001${key}` : key,
                check: setting ? setting.enabled : !!plugin,
                meta: [builtin ? tr("chat.built_in") : setting ? SCOPE_LABEL[setting.scope] : "", plugin ? tr("chat.on") : tr("chat.off")].filter(Boolean).join(" · "),
                detail: plugin?.path && plugin.path !== "builtin" ? shortenHome(String(plugin.path)) : undefined,
              };
            });
          },
          choose: (row) => {
            if (row.value.startsWith("\u0001")) {
              ctx.toast(tr("chat.built_in_plugins_cant_be_turned"));
              return;
            }
            void togglePlugin(row.value, !row.check)
              .then(async (plugins) => {
                data = await loadSettings();
                if (plugins) loaded = plugins;
                dialog.render();
              })
              .catch(ctx.error);
          },
          key: (event, row) => {
            if (event.key !== " " || !row) return false;
            dialog.handleKey(new KeyboardEvent("keydown", { key: "Enter" }));
            return true;
          },
        },
      ],
      { description: () => tr("chat.saved_to", { path: shortenHome(fileOf(data, "user").path) }), onClose: close },
    );
    ctx.open(dialog);
  }

  async function openDiff(): Promise<void> {
    let result: Json;
    try {
      result = (await ctx.call("ext.git.workdiff", { root: cwd() })) as Json;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.toast(/no uncommitted changes/.test(message) ? tr("chat.no_uncommitted_changes") : /not a git repository/.test(message) ? tr("chat.not_a_git_repository") : message);
      return;
    }
    const files = parseDiff(String(result.diff ?? ""));
    const added = files.reduce((n, f) => n + f.added, 0);
    const removed = files.reduce((n, f) => n + f.removed, 0);
    const list = listDialog(
      tr("chat.uncommitted_changes_file", { count: files.length, added, removed }),
      files.map((f, i) => ({ label: f.path, meta: `+${f.added} −${f.removed}`, value: String(i) })),
      {
        hint: tr("chat.enter_to_view_esc_to_close"),
        onChoose: (value) => {
          const file = files[Number(value)]!;
          const element = el("div", "ag-dialog ag-manage");
          element.tabIndex = -1;
          const box = el("div", "ag-manage-diff");
          box.appendChild(renderDiff(file.hunks, true));
          element.append(el("div", "ag-dialog-title", `${file.path} · +${file.added} −${file.removed}`), box, el("div", "ag-hint", tr("chat.to_browse_esc_to_go_back")));
          ctx.open({
            element,
            focus: () => element.focus(),
            handleKey: (event) => {
              if (event.key === "Escape" || event.key === "Enter") ctx.open(list);
              else if (event.key === "ArrowDown" || event.key === "ArrowUp") box.scrollBy({ top: event.key === "ArrowDown" ? 60 : -60 });
              else return false;
              return true;
            },
          });
        },
        onClose: close,
      },
    );
    ctx.open(list);
  }

  function showBtw(): void {
    if (!lastBtw) return;
    const element = el("div", "ag-dialog ag-manage ag-btw");
    element.tabIndex = -1;
    element.append(el("div", "ag-dialog-title", "/btw"), el("div", "ag-btw-question", lastBtw.question));
    if (lastBtw.error) element.appendChild(el("div", "ag-dialog-reason", lastBtw.error));
    else if (lastBtw.answer === null) {
      const waiting = el("div", "ag-dialog-desc");
      waiting.append(spinner(), document.createTextNode(` ${tr("chat.answering")}`));
      element.appendChild(waiting);
    } else {
      const answer = el("div", "ag-md ag-btw-answer");
      answer.appendChild(safeMarkdown(lastBtw.answer));
      element.appendChild(answer);
    }
    element.appendChild(el("div", "ag-hint", tr("chat.this_isnt_added_to_the_conversation")));
    ctx.open({
      element,
      focus: () => element.focus(),
      handleKey: (event) => {
        if (event.key === "Escape" || event.key === "Enter" || event.key === " ") {
          close();
          return true;
        }
        return false;
      },
    });
  }

  function btw(question: string): void {
    if (!question) {
      if (lastBtw) showBtw();
      else ctx.toast(tr("chat.enter_it_as_btw_question"));
      return;
    }
    const current = { question, answer: null as string | null, error: null as string | null };
    lastBtw = current;
    showBtw();
    void ctx
      .call(AGENT_UI_METHODS.btw, { question })
      .then((result) => (current.answer = String((result as Json).answer ?? "")))
      .catch((error) => (current.error = error instanceof Error ? error.message : String(error)))
      .then(() => {
        if (lastBtw === current && document.contains(ctx.scrollElement)) showBtw();
      });
  }

  async function openStatusLine(args: string): Promise<void> {
    const data = await loadSettings();
    if (args && !["delete", "clear", "remove"].includes(args)) {
      const settingsFile = fileOf(data, "user").path;
      const dir = folderOf(settingsFile);
      void passMessage({ paneId: ctx.paneId, text: `Configure my Claude Code status line: ${args}\nWrite the script in ${dir}/ and set statusLine in ${settingsFile}.` }, (message) => ctx.call(AGENT_UI_METHODS.send, { text: message.text, images: message.images })).catch(ctx.error);
      return;
    }
    const current = (fileOf(data, "user").settings.statusLine as Json | undefined) ?? {};
    const save = (statusLine: Json | null) =>
      void writeSettings("user", { statusLine })
        .then(() => {
          close();
          ctx.refreshStatusLine();
          ctx.toast(statusLine ? tr("chat.status_line_changed") : tr("chat.status_line_deleted"));
        })
        .catch(ctx.error);
    if (args) {
      if (current.command) save(null);
      else ctx.toast(tr("chat.no_status_line_is_set"));
      return;
    }
    ctx.open(
      formDialog(
        tr("chat.status_line"),
        tr("chat.the_command_receives_session_details_as", { path: shortenHome(fileOf(data, "user").path) }),
        [
          { name: "command", label: tr("chat.command"), value: String(current.command ?? ""), placeholder: "~/.claude/statusline.sh" },
          { name: "padding", label: tr("chat.padding_characters_optional"), value: current.padding !== undefined ? String(current.padding) : "" },
          { name: "refresh", label: tr("chat.refresh_interval_seconds_optional"), value: current.refreshInterval ? String(current.refreshInterval) : "" },
        ],
        tr("chat.save"),
        (values) => {
          const command = values.command?.trim();
          if (!command) return;
          const refresh = Number(values.refresh);
          const next: Json = { ...current, type: "command", command };
          if (refresh > 0) next.refreshInterval = refresh;
          else delete next.refreshInterval;
          if (values.padding?.trim() && Number.isFinite(Number(values.padding))) next.padding = Number(values.padding);
          else delete next.padding;
          save(next);
        },
        close,
        current.command ? [{ label: tr("chat.delete"), run: () => save(null) }] : [],
      ),
    );
  }

  const SCROLL_KEY = "handler.agent.scrollSpeed";
  const readSpeed = (): number => {
    try {
      const value = Number(prefs.getItem(SCROLL_KEY));
      return value >= 1 && value <= 10 ? value : 1;
    } catch {
      return 1;
    }
  };
  ctx.scrollElement.addEventListener(
    "wheel",
    (event) => {
      const speed = readSpeed();
      if (speed === 1 || event.ctrlKey) return;
      event.preventDefault();
      ctx.scrollElement.scrollBy({ top: event.deltaY * speed, left: event.deltaX });
    },
    { passive: false },
  );

  function openScrollSpeed(args: string): void {
    const save = (value: number) => {
      try {
        prefs.setItem(SCROLL_KEY, String(value));
      } catch {
        void 0;
      }
    };
    const direct = Number(args);
    if (args && direct >= 1 && direct <= 10) {
      save(direct);
      ctx.toast(tr("chat.scroll_speed_changed_to", { speed: direct }));
      return;
    }
    const element = el("div", "ag-dialog ag-manage");
    element.tabIndex = -1;
    const value = el("span", "ag-choice-hint", String(readSpeed()));
    const slider = el("input", "ag-manage-slider");
    slider.type = "range";
    slider.min = "1";
    slider.max = "10";
    slider.step = "1";
    slider.value = String(readSpeed());
    slider.addEventListener("input", () => {
      value.textContent = slider.value;
      save(Number(slider.value));
    });
    const row = el("div", "ag-manage-slider-row");
    row.append(el("span", undefined, tr("chat.slower")), slider, el("span", undefined, tr("chat.faster")), value);
    element.append(el("div", "ag-dialog-title", tr("chat.scroll_speed")), el("div", "ag-dialog-desc", tr("chat.scroll_speed_for_this_pane_adjust")), row, el("div", "ag-hint", tr("chat.to_change_esc_to_close")));
    ctx.open({
      element,
      focus: () => element.focus(),
      handleKey: (event) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          slider.value = String(Math.max(1, Math.min(10, Number(slider.value) + (event.key === "ArrowRight" ? 1 : -1))));
          slider.dispatchEvent(new Event("input"));
          return true;
        }
        if (event.key === "Escape" || event.key === "Enter") {
          close();
          return true;
        }
        return false;
      },
    });
  }

  async function changeDirectory(path: string): Promise<void> {
    const run = (target: string) => {
      close();
      void moveSession(ctx.paneId, target, (ctx.state()?.background ?? []).map((task) => task.name));
    };
    if (path) run(path);
    else ctx.open(formDialog(tr("chat.change_working_folder"), tr("chat.current_folder", { cwd: cwd() }), [{ name: "path", label: tr("chat.folder"), placeholder: "../other-project" }], tr("chat.go"), (v) => v.path?.trim() && run(v.path.trim()), close));
  }

  let mcp: { panel: McpPanel; dialog: Dialog; message: HTMLElement } | null = null;

  function mcpOf(): NonNullable<typeof mcp> {
    if (mcp) return mcp;
    const element = el("div", "ag-dialog ag-mcp");
    element.tabIndex = -1;
    const list = el("div", "ag-mcp-list");
    const message = el("div", "ag-mcp-message");
    message.setAttribute("role", "status");
    const closeButton = el("button", "ag-dialog-close", "×");
    closeButton.type = "button";
    closeButton.title = tr("chat.close_esc");
    closeButton.setAttribute("aria-label", tr("chat.close"));
    element.append(closeButton, el("div", "ag-dialog-title", tr("mcp.servers")), list, message, el("div", "ag-hint", tr("chat.esc_to_close")));
    const say = (text: string, tone: "plain" | "bad") => {
      if (element.isConnected) {
        message.textContent = text;
        message.classList.toggle("bad", tone === "bad");
      } else if (tone === "bad") ctx.error(new Error(text));
      else ctx.toast(text);
    };
    const panel = new McpPanel({
      request: (method, params) => ctx.bridge.request(method, params),
      place: () => ({ pane_id: ctx.paneId }),
      open: (url) => {
        ctx.bridge.openExternal(url);
        return true;
      },
      copy: (text) => {
        ctx.bridge.writeClipboard(text);
        say(tr("chat.copied"), "plain");
      },
      say: (text, tone) => say(text, tone),
      more: ({ status }) => [status === "unapproved" || status === "rejected" ? button(tr("mcp.allow_in_settings"), () => openSettingsPage("mcp", cwd())) : null],
      changed: () => {
        panel.keepFocus(list);
        const top = list.scrollTop;
        list.replaceChildren(...panel.nodes());
        list.scrollTop = top;
        panel.restoreFocus(list);
      },
    });
    closeButton.addEventListener("click", close);
    const rows = () => [...list.querySelectorAll<HTMLElement>(".st-row-main")];
    const made = {
      panel,
      message,
      dialog: {
        element,
        closesOutside: true,
        focus: () => (rows()[0] ?? element).focus(),
        handleKey(event: KeyboardEvent) {
          if (event.key === "Escape") close();
          else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            const all = rows();
            const at = all.findIndex((row) => row.closest(".st-item")!.contains(document.activeElement));
            all[Math.max(0, Math.min(all.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
          } else return false;
          return true;
        },
      },
    };
    mcp = made;
    return made;
  }

  function openMcp(args: string): void {
    const { panel, dialog, message } = mcpOf();
    if (args) return void panel.desk.command(args);
    message.textContent = "";
    ctx.open(dialog);
    void panel.desk.load();
  }

  const FILE_KINDS: Record<string, string> = { settings: tr("chat.file_settings"), mcp: "MCP", hooks: tr("chat.file_hooks"), permissions: tr("chat.file_permissions") };

  async function openFiles(only: string | null): Promise<void> {
    const { memory, configs = [] } = await loadSettings();
    const agent = agentDisplayName(ctx.state()?.agent);
    const place = (exists: boolean, path: string) => `${shortenHome(path)}${exists ? "" : ` · ${tr("chat.not_made_yet")}`}`;
    const wanted = configs.filter(({ kind }) => only === null || kind === only);
    const shownConfigs = wanted.length > 0 ? wanted : only === "memory" ? [] : configs;
    const rows: Row[] = [
      ...(only === null || only === "memory" ? memory.map((file) => ({ label: MEMORY_LABEL[file.scope], value: file.path, meta: place(file.exists, file.path) })) : []),
      ...shownConfigs.map((file) => ({ label: `${FILE_KINDS[file.kind]} · ${MEMORY_LABEL[file.scope]}`, value: file.path, meta: place(file.exists, file.path) })),
    ];
    const title = tr("chat.agents_files", { agent });
    const dialog = panelDialog(title, [{ name: title, hint: tr("chat.enter_to_open_esc_to_close"), rows: () => rows, choose: (row) => guard(editFile(row.label, row.value, true, "", () => ctx.open(dialog))) }], { description: () => tr("chat.agents_files_detail", { agent }), onClose: close });
    ctx.open(dialog);
  }

  const FILES_FOR: Record<string, string | null> = { config: null, settings: null, permissions: "permissions", "allowed-tools": "permissions", memory: "memory", hooks: "hooks", mcp: "mcp" };

  const guard = (promise: Promise<void> | void) => void Promise.resolve(promise).catch(ctx.error);

  return {
    run(name, args) {
      const byFile = name === "mcp" ? !agentCan(ctx.state(), "mcp") : !agentCan(ctx.state(), "settings");
      if (byFile && name in FILES_FOR) {
        guard(openFiles(FILES_FOR[name]!));
        return true;
      }
      switch (name) {
        case "config":
        case "settings":
          guard(openConfig(args));
          return true;
        case "permissions":
        case "allowed-tools":
          guard(openPermissions());
          return true;
        case "memory":
          guard(openMemory());
          return true;
        case "hooks":
          openSettingsPage("hooks", cwd());
          return true;
        case "plugin":
          guard(openPlugins(args));
          return true;
        case "skills":
          openSettingsPage("skills", cwd());
          return true;
        case "mcp":
          openMcp(args);
          return true;
        case "add-dir":
          addDirectory(args, close);
          return true;
        case "cd":
          guard(changeDirectory(args));
          return true;
        case "diff":
          guard(openDiff());
          return true;
        case "btw":
          btw(args);
          return true;
        case "statusline":
          guard(openStatusLine(args));
          return true;
        case "keybindings":
          guard(
            loadSettings().then((data) =>
              editFile(tr("chat.keyboard_shortcuts"), data.keybindings.path, true, `{\n  "$schema": "https://www.schemastore.org/claude-code-keybindings.json",\n  "$docs": "https://code.claude.com/docs/en/keybindings",\n  "bindings": []\n}\n`, () => {
                close();
                ctx.reloadKeybindings();
              }),
            ),
          );
          return true;
        case "scroll-speed":
          openScrollSpeed(args);
          return true;
        default:
          return false;
      }
    },
    async accountRows() {
      const result = (await ctx.call(AGENT_UI_METHODS.control, { op: "accountInfo", args: [] })) as unknown as { result: Json | null };
      const account = result.result ?? {};
      const rows: [string, string][] = [];
      if (account.email) rows.push([tr("chat.account"), String(account.email)]);
      if (account.organization) rows.push([tr("chat.organization"), String(account.organization)]);
      if (account.subscriptionType) rows.push([tr("chat.plan"), String(account.subscriptionType)]);
      if (account.tokenSource || account.apiKeySource) rows.push([tr("chat.sign_in_method"), String(account.tokenSource ?? account.apiKeySource)]);
      if (account.apiProvider) rows.push([tr("chat.api_provider"), String(account.apiProvider)]);
      return rows;
    },
    dispose: () => mcp?.panel.close(),
  };
}
