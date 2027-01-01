import { tr } from "@handler/shared/i18n";
import { shortenHome } from "../kit/call.js";
import { bridge } from "../bridge.js";
import { ICONS, iconElement } from "../icons.js";
import { h } from "../layers.js";

type Child = Node | string | null | undefined | false;

export interface Option<T extends string = string> {
  value: T;
  label: string;
  title?: string;
}

export function button(label: string, onClick: () => void, options: { primary?: boolean; danger?: boolean; disabled?: boolean; title?: string } = {}): HTMLButtonElement {
  return h("button", { type: "button", class: `st-button${options.primary ? " primary" : ""}${options.danger ? " danger" : ""}`, title: options.title, disabled: options.disabled ? "" : null, onclick: onClick }, label);
}

export function toggle(on: boolean, label: string, onChange: (on: boolean) => void, disabled = false): HTMLButtonElement {
  return h("button", { type: "button", class: `st-switch${on ? " on" : ""}`, role: "switch", "aria-checked": String(on), "aria-label": label, disabled: disabled ? "" : null, onclick: () => onChange(!on) }, h("span", { class: "st-switch-knob" }));
}

export function segmented<T extends string>(options: Option<T>[], current: T | null, onChange: (value: T) => void, label = ""): HTMLElement {
  return h(
    "div",
    { class: "st-seg", role: "radiogroup", "aria-label": label },
    ...options.map((option) => h("button", { type: "button", role: "radio", "aria-checked": String(option.value === current), class: `st-seg-item${option.value === current ? " on" : ""}`, title: option.title, dataset: { value: option.value }, onclick: () => onChange(option.value) }, option.label)),
  );
}

export function select<T extends string>(options: Option<T>[], current: T | null, onChange: (value: T) => void, label: string, disabled = false): HTMLSelectElement {
  const element = h("select", { class: "st-select", "aria-label": label, disabled: disabled ? "" : null }, ...options.map((option) => h("option", { value: option.value }, option.label)));
  if (current !== null) element.value = current;
  element.addEventListener("change", () => onChange(element.value as T));
  return element;
}

export function input(value: string, onCommit: (value: string) => void, options: { placeholder?: string; mono?: boolean; label?: string; width?: number; list?: string } = {}): HTMLInputElement {
  const element = h("input", {
    class: `st-input${options.mono ? " mono" : ""}`,
    type: "text",
    spellcheck: "false",
    placeholder: options.placeholder,
    "aria-label": options.label,
    list: options.list,
    style: options.width ? { width: `${options.width}px` } : null,
  });
  element.value = value;
  let last = value;
  const commit = () => {
    if (element.value === last) return;
    last = element.value;
    onCommit(element.value);
  };
  element.addEventListener("change", commit);
  element.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) commit();
  });
  return element;
}

export function textArea(value: string, onInput: (value: string) => void, options: { readOnly?: boolean; label?: string; rows?: number; placeholder?: string } = {}): HTMLTextAreaElement {
  const element = h("textarea", { class: "st-textarea", spellcheck: "false", readonly: options.readOnly ? "" : null, "aria-label": options.label, rows: options.rows ?? null, placeholder: options.placeholder });
  element.value = value;
  element.addEventListener("input", () => onInput(element.value));
  return element;
}

export function pathLine(path: string, prefix = tr("settings.saved_to")): HTMLElement {
  return h("div", { class: "st-path", title: path }, h("span", {}, `${prefix} `), h("code", {}, shortenHome(path)));
}

export function badge(text: string, tone: "plain" | "good" | "warn" | "bad" | "accent" = "plain", title?: string): HTMLElement {
  return h("span", { class: `st-badge ${tone}`, title }, text);
}

export function note(text: string, tone: "plain" | "warn" | "bad" = "plain"): HTMLElement {
  return h("div", { class: `st-note ${tone}` }, text);
}

export function section(title: string | null, ...children: Child[]): HTMLElement {
  return h("section", { class: "st-section" }, title ? h("h3", {}, title) : null, ...children);
}

export function card(...children: Child[]): HTMLElement {
  return h("div", { class: "st-card" }, ...children);
}

export function field(label: string, help: Child, control: Child, changed = false): HTMLElement {
  return h("div", { class: `st-field${changed ? " changed" : ""}` }, h("div", { class: "st-field-text" }, h("div", { class: "st-field-label" }, label), help ? h("div", { class: "st-field-help" }, help) : null), h("div", { class: "st-field-control" }, control));
}

export function empty(text: string): HTMLElement {
  return h("div", { class: "st-empty" }, text);
}

export function searchBox(value: string, placeholder: string, onInput: (value: string) => void): HTMLElement {
  const element = h("input", { class: "st-search-input", type: "text", spellcheck: "false", placeholder, "aria-label": placeholder, dataset: { search: "" } });
  element.value = value;
  element.addEventListener("input", () => onInput(element.value));
  return h("div", { class: "st-search" }, iconElement(ICONS.search), element);
}

export function backButton(label: string, onClick: () => void): HTMLButtonElement {
  return h("button", { type: "button", class: "st-back", onclick: onClick }, iconElement(ICONS.chevronLeft), label);
}

export function openFileButton(path: string): HTMLButtonElement {
  return button(tr("settings.open_in_another_app"), () => void bridge.openPath(path, null, null), { title: shortenHome(path) });
}

export function ago(at: number): string {
  const minutes = Math.floor((Date.now() - at) / 60_000);
  if (minutes < 1) return tr("settings.just_now");
  if (minutes < 60) return tr("settings.m_ago", { minutes });
  if (minutes < 1440) return tr("settings.h_ago", { hours: Math.floor(minutes / 60) });
  return tr("settings.d_ago", { days: Math.floor(minutes / 1440) });
}

export function bytes(size: number): string {
  if (size < 1024) return `${size}B`;
  if (size < 1024 ** 2) return `${(size / 1024).toFixed(0)}KB`;
  if (size < 1024 ** 3) return `${(size / 1024 ** 2).toFixed(1)}MB`;
  return `${(size / 1024 ** 3).toFixed(2)}GB`;
}
