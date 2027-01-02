import { tr } from "@handler/shared/i18n";
import type { PluginPartProps } from "@handler/shared/plugin-api";
import { on } from "./patch.js";

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: (Node | string | null | undefined | false)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") el.className = String(value);
    else if (key === "style" && typeof value === "object") Object.assign(el.style, value);
    else if (key.startsWith("on") && typeof value === "function") on(el, key.slice(2).toLowerCase() as keyof HTMLElementEventMap, value as (event: Event) => void);
    else if (key === "dataset" && typeof value === "object") Object.assign(el.dataset, value);
    else el.setAttribute(key, String(value));
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child);
  }
  return el;
}

export interface Layer {
  element: HTMLElement;
  handleKey(event: KeyboardEvent): boolean;
  close(): void;
  modal: boolean;
  carried: boolean;
  kind: string;
  focus?: () => void;
}

const stack: Layer[] = [];
let root: HTMLElement;
let onChange: () => void = () => {};
let left: HTMLElement | null = null;

export function initLayers(container: HTMLElement, changed: () => void): void {
  root = container;
  onChange = changed;
}

export function topLayer(): Layer | undefined {
  return stack[stack.length - 1];
}

export function hasModal(): boolean {
  return stack.some((l) => l.modal);
}

export function blocksHandover(): boolean {
  return stack.some((l) => l.modal && !l.carried);
}

export function focusLeft(within: Element | null | undefined): boolean {
  const element = left;
  if (stack.length === 0) left = null;
  if (!element?.isConnected || !within?.contains(element) || element.closest(".ag-composer, .xterm")) return false;
  element.focus({ preventScroll: true });
  return document.activeElement === element;
}

export function layerOfKind(kind: string): Layer | undefined {
  return stack.find((l) => l.kind === kind);
}

export function pushLayer(spec: { element: HTMLElement; handleKey?: (event: KeyboardEvent) => boolean; onClose?: () => void; focus?: () => void; modal?: boolean; carried?: boolean; kind: string; backdrop?: boolean; dismissOnBackdrop?: boolean }): Layer {
  const wrapper = spec.backdrop === false ? spec.element : h("div", { class: "layer-backdrop" }, spec.element);
  const layer: Layer = {
    element: wrapper,
    modal: spec.modal ?? true,
    carried: spec.carried ?? false,
    kind: spec.kind,
    focus: spec.focus,
    handleKey: spec.handleKey ?? (() => false),
    close() {
      const index = stack.indexOf(layer);
      if (index < 0) return;
      stack.splice(index, 1);
      wrapper.remove();
      spec.onClose?.();
      onChange();
    },
  };
  if (spec.backdrop !== false && spec.dismissOnBackdrop !== false) {
    wrapper.addEventListener("mousedown", (event) => {
      if (event.target === wrapper) layer.close();
    });
  }
  if (stack.length === 0 && document.activeElement !== document.body) left = document.activeElement as HTMLElement | null;
  stack.push(layer);
  root.appendChild(wrapper);
  onChange();
  return layer;
}

export function closeAllLayers(): void {
  for (const layer of [...stack].reverse()) layer.close();
}

export interface TextField {
  element: HTMLInputElement;
  value(): string;
  handleKey(event: KeyboardEvent): boolean;
}

let killRing = "";

export function textField(initial: string, placeholder = ""): TextField {
  const input = h("input", { class: "text-field", type: "text", spellcheck: "false", placeholder }) as HTMLInputElement;
  input.value = initial;
  const word = (dir: -1 | 1, from: number): number => {
    const v = input.value;
    let i = from;
    if (dir < 0) {
      while (i > 0 && /\s/.test(v[i - 1]!)) i--;
      while (i > 0 && !/\s/.test(v[i - 1]!)) i--;
    } else {
      while (i < v.length && /\s/.test(v[i]!)) i++;
      while (i < v.length && !/\s/.test(v[i]!)) i++;
    }
    return i;
  };
  const set = (value: string, cursor: number) => {
    input.value = value;
    input.setSelectionRange(cursor, cursor);
  };
  const handleKey = (event: KeyboardEvent): boolean => {
    if (event.isComposing) return false;
    const pos = input.selectionStart ?? input.value.length;
    const v = input.value;
    if (event.ctrlKey && !event.altKey && !event.metaKey) {
      switch (event.code) {
        case "KeyA":
          input.setSelectionRange(0, 0);
          return true;
        case "KeyE":
          input.setSelectionRange(v.length, v.length);
          return true;
        case "KeyU":
          killRing = v.slice(0, pos);
          set(v.slice(pos), 0);
          return true;
        case "KeyK":
          killRing = v.slice(pos);
          set(v.slice(0, pos), pos);
          return true;
        case "KeyW": {
          const start = word(-1, pos);
          killRing = v.slice(start, pos);
          set(v.slice(0, start) + v.slice(pos), start);
          return true;
        }
        case "KeyY":
          set(v.slice(0, pos) + killRing + v.slice(pos), pos + killRing.length);
          return true;
        case "KeyB":
          input.setSelectionRange(Math.max(0, pos - 1), Math.max(0, pos - 1));
          return true;
        case "KeyF":
          input.setSelectionRange(Math.min(v.length, pos + 1), Math.min(v.length, pos + 1));
          return true;
        case "KeyD":
          set(v.slice(0, pos) + v.slice(pos + 1), pos);
          return true;
        case "KeyH":
          if (pos > 0) set(v.slice(0, pos - 1) + v.slice(pos), pos - 1);
          return true;
      }
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey) {
      switch (event.code) {
        case "KeyB": {
          const p = word(-1, pos);
          input.setSelectionRange(p, p);
          return true;
        }
        case "KeyF": {
          const p = word(1, pos);
          input.setSelectionRange(p, p);
          return true;
        }
        case "KeyD": {
          const end = word(1, pos);
          killRing = v.slice(pos, end);
          set(v.slice(0, pos) + v.slice(end), pos);
          return true;
        }
        case "Backspace": {
          const start = word(-1, pos);
          killRing = v.slice(start, pos);
          set(v.slice(0, start) + v.slice(pos), start);
          return true;
        }
      }
    }
    return false;
  };
  input.addEventListener("keydown", (event) => {
    if (handleKey(event)) {
      event.preventDefault();
      event.stopPropagation();
    }
  });
  return { element: input, value: () => input.value, handleKey };
}

export function promptDialog(title: string, initial: string, onSubmit: (value: string) => void, opts: { placeholder?: string; submitLabel?: string } = {}): Layer {
  const field = textField(initial, opts.placeholder ?? "");
  const submit = () => {
    const value = field.value();
    layer.close();
    onSubmit(value);
  };
  const label = opts.submitLabel ?? "save";
  const cancel = h("button", { class: "dialog-button", title: "esc" }, tr("window.cancel"));
  const ok = h("button", { class: "dialog-button primary", title: "↵" }, label.charAt(0).toUpperCase() + label.slice(1));
  cancel.addEventListener("click", () => layer.close());
  ok.addEventListener("click", submit);
  const panel = h(
    "div",
    { class: "dialog prompt-dialog" },
    h("div", { class: "dialog-title" }, title.charAt(0).toUpperCase() + title.slice(1)),
    field.element,
    h("div", { class: "dialog-hint" }, tr("window.press_c_to_clear")),
    h("div", { class: "dialog-buttons" }, cancel, ok),
  );
  const layer = pushLayer({
    element: panel,
    kind: "prompt",
    handleKey(event) {
      if (event.isComposing) return false;
      if (event.key === "Escape") {
        layer.close();
        return true;
      }
      if (event.key === "Enter") {
        submit();
        return true;
      }
      if (event.ctrlKey && event.code === "KeyC") {
        field.element.value = "";
        return true;
      }
      return false;
    },
  });
  requestAnimationFrame(() => {
    field.element.focus();
    field.element.setSelectionRange(field.element.value.length, field.element.value.length);
  });
  return layer;
}

export function confirmDialog(title: string, detail: string, onConfirm: () => void, confirmLabel = tr("window.close")): void {
  void window.handler.confirm(title, detail, confirmLabel).then((ok) => {
    if (ok) onConfirm();
  });
}

export interface MenuItem {
  label: string;
  action?: () => void;
  separator?: boolean;
  disabled?: boolean;
  checked?: boolean;
}

export function contextMenu(x: number, y: number, given: MenuItem[]): void {
  const items = filterMenu(given);
  void window.handler.contextMenu(items.map((i) => ({ label: i.label, separator: i.separator, disabled: i.disabled, checked: i.checked })), x, y).then((index) => {
    if (index >= 0) items[index]?.action?.();
  });
}

export type Corner = "top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right";

let toastRoot: HTMLElement;
let dressToast: (toast: HTMLElement, props: PluginPartProps["toast"]) => HTMLElement = (toast) => toast;
let filterMenu: (items: MenuItem[]) => MenuItem[] = (items) => items;

export function dressLayers(given: { toast: typeof dressToast; menu: typeof filterMenu }): void {
  dressToast = given.toast;
  filterMenu = given.menu;
}

export function initToasts(container: HTMLElement): void {
  toastRoot = container;
}

export function showToast(options: { title: string; body?: string | null; position: Corner; kind?: "copy" | "finished" | "request" | "info"; durationMs?: number; action?: string; onClick?: () => void }): void {
  let column = toastRoot.querySelector<HTMLElement>(`.toast-column.${options.position}`);
  if (!column) {
    column = h("div", { class: `toast-column ${options.position}` });
    toastRoot.appendChild(column);
  }
  const marker = h("span", { class: `toast-marker ${options.kind ?? "info"}` });
  const toast = h(
    "div",
    { class: `toast ${options.kind ?? "info"}${options.onClick ? " clickable" : ""}` },
    marker,
    h("div", { class: "toast-text" }, h("div", { class: "toast-title" }, options.title), options.body ? h("div", { class: "toast-body" }, options.body) : null),
    options.action ? h("span", { class: "toast-action" }, options.action) : null,
  );
  const close = () => shown.remove();
  const open = options.onClick
    ? () => {
        close();
        options.onClick!();
      }
    : null;
  if (open) toast.addEventListener("click", open);
  const shown = dressToast(toast, { title: options.title, body: options.body ?? null, kind: options.kind ?? "info", open, close });
  if (options.position.startsWith("top")) column.appendChild(shown);
  else column.prepend(shown);
  setTimeout(close, options.durationMs ?? 4000);
}
