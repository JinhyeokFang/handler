import { tr } from "@handler/shared/i18n";
type Stroke = { key: string; ctrl: boolean; alt: boolean; shift: boolean; meta: boolean };

const CONTEXTS = new Set(["Global", "Chat"]);

const DEFAULT_KEYS: Record<string, string[]> = {
  "app:exit": ["ctrl+d"],
  "app:toggleTodos": ["ctrl+t"],
  "app:toggleTranscript": ["ctrl+o"],
  "app:redraw": ["ctrl+l"],
  "history:search": ["ctrl+r"],
  "history:previous": ["up"],
  "history:next": ["down"],
  "chat:cancel": ["escape"],
  "chat:clearInput": ["ctrl+l"],
  "chat:clearScreen": [],
  "chat:killAgents": ["ctrl+x", "ctrl+k"],
  "chat:cycleMode": ["shift+tab"],
  "chat:modelPicker": ["meta+p"],
  "chat:thinkingToggle": ["meta+t"],
  "chat:submit": ["enter"],
  "chat:sendNow": ["ctrl+enter"],
  "chat:newline": ["ctrl+j"],
  "chat:undo": ["ctrl+_"],
  "chat:externalEditor": ["ctrl+g"],
  "chat:stash": ["ctrl+s"],
};

const RESERVED = new Set(["ctrl+c", "ctrl+d", "ctrl+m", "ctrl+[", "ctrl+i", "ctrl+h"]);

const KEY_NAMES: Record<string, string> = {
  esc: "escape",
  escape: "escape",
  return: "enter",
  enter: "enter",
  tab: "tab",
  space: " ",
  up: "arrowup",
  down: "arrowdown",
  left: "arrowleft",
  right: "arrowright",
  pageup: "pageup",
  pagedown: "pagedown",
  home: "home",
  end: "end",
  backspace: "backspace",
  delete: "delete",
};

function parseStroke(text: string): Stroke | null {
  const parts = text.trim().toLowerCase().split("+");
  if (parts.some((p) => !p)) return null;
  const stroke: Stroke = { key: "", ctrl: false, alt: false, shift: false, meta: false };
  for (const [i, part] of parts.entries()) {
    if (i < parts.length - 1) {
      if (part === "ctrl" || part === "control") stroke.ctrl = true;
      else if (part === "alt" || part === "opt" || part === "option" || part === "meta") stroke.alt = true;
      else if (part === "shift") stroke.shift = true;
      else if (part === "cmd" || part === "command" || part === "super" || part === "win") stroke.meta = true;
      else return null;
    } else stroke.key = KEY_NAMES[part] ?? part;
  }
  return stroke.key ? stroke : null;
}

function parseKeys(text: string): Stroke[] | null {
  const strokes = text.trim().split(/\s+/).map(parseStroke);
  return strokes.every((s): s is Stroke => s !== null) ? strokes : null;
}

function eventKey(event: KeyboardEvent): string {
  if (event.altKey && /^Key[A-Z]$/.test(event.code)) return event.code.slice(3).toLowerCase();
  if (event.altKey && /^Digit\d$/.test(event.code)) return event.code.slice(5);
  return event.key.toLowerCase();
}

function matches(stroke: Stroke, event: KeyboardEvent): boolean {
  const key = eventKey(event);
  const shiftInKey = stroke.key.length === 1 && !/[a-z0-9]/.test(stroke.key);
  return key === stroke.key && event.ctrlKey === stroke.ctrl && event.altKey === stroke.alt && event.metaKey === stroke.meta && (shiftInKey || event.shiftKey === stroke.shift);
}

function strokeName(stroke: Stroke): string {
  return [stroke.ctrl ? "ctrl" : "", stroke.alt ? "meta" : "", stroke.shift ? "shift" : "", stroke.meta ? "cmd" : "", stroke.key].filter(Boolean).join("+");
}

function synthetic(stroke: Stroke): KeyboardEvent {
  const named: Record<string, string> = { escape: "Escape", enter: "Enter", tab: "Tab", arrowup: "ArrowUp", arrowdown: "ArrowDown", arrowleft: "ArrowLeft", arrowright: "ArrowRight", pageup: "PageUp", pagedown: "PageDown", home: "Home", end: "End", backspace: "Backspace", delete: tr("chat.delete") };
  const key = named[stroke.key] ?? stroke.key;
  const code = /^[a-z]$/.test(stroke.key) ? `Key${stroke.key.toUpperCase()}` : /^\d$/.test(stroke.key) ? `Digit${stroke.key}` : key;
  const event = new KeyboardEvent("keydown", { key, code, ctrlKey: stroke.ctrl, altKey: stroke.alt, shiftKey: stroke.shift, metaKey: stroke.meta, bubbles: true, cancelable: true });
  Object.defineProperty(event, "handleKeybinding", { value: true });
  return event;
}

interface Binding {
  keys: Stroke[];
  action: string | null;
}

export interface KeybindingHost {
  readFile(): Promise<string | null>;
  target(): HTMLElement;
  enabled(): boolean;
  runCommand(name: string): void;
}

export class Keybindings {
  private bindings: Binding[] = [];
  private pending: { strokes: KeyboardEvent[]; at: number } | null = null;
  private readonly seen = new WeakSet<KeyboardEvent>();

  constructor(private readonly host: KeybindingHost) {}

  async reload(): Promise<string[]> {
    const warnings: string[] = [];
    const raw = await this.host.readFile().catch(() => null);
    const next: Binding[] = [];
    if (raw) {
      let parsed: { bindings?: { context?: string; bindings?: Record<string, string | null> }[] } = {};
      try {
        parsed = JSON.parse(raw);
      } catch (error) {
        warnings.push(`keybindings.json: ${(error as Error).message}`);
      }
      for (const block of Array.isArray(parsed.bindings) ? parsed.bindings : []) {
        if (!block || !CONTEXTS.has(String(block.context))) continue;
        for (const [text, action] of Object.entries(block.bindings ?? {})) {
          const keys = parseKeys(text);
          if (!keys) {
            warnings.push(tr("chat.keybindings_json_cant_be_used", { text }));
            continue;
          }
          if (keys.length === 1 && RESERVED.has(strokeName(keys[0]!))) {
            warnings.push(tr("chat.keybindings_json_is_used_for_something", { text }));
            continue;
          }
          if (action !== null && typeof action !== "string") continue;
          if (action !== null && !(action in DEFAULT_KEYS) && !action.startsWith("command:")) {
            warnings.push(tr("chat.keybindings_json_theres_no_action_named", { action }));
            continue;
          }
          next.push({ keys, action });
        }
      }
    }
    this.bindings = next;
    this.pending = null;
    return warnings;
  }

  get count(): number {
    return this.bindings.length;
  }

  handle(event: KeyboardEvent): boolean {
    if (event.type !== "keydown" || (event as unknown as { handleKeybinding?: boolean }).handleKeybinding || event.isComposing || event.keyCode === 229) return false;
    if (!this.bindings.length || !this.host.enabled()) return false;
    if (this.seen.has(event)) return true;
    if (["Control", "Shift", "Alt", "Meta"].includes(event.key)) return false;
    const now = Date.now();
    const prefix = this.pending && now - this.pending.at < 3000 ? this.pending.strokes : [];
    const sequence = [...prefix, event];
    const fits = (binding: Binding) => binding.keys.length >= sequence.length && sequence.every((e, i) => matches(binding.keys[i]!, e));
    const candidates = this.bindings.filter(fits);
    if (!candidates.length) {
      if (prefix.length) {
        this.pending = null;
        const target = this.host.target();
        for (const e of prefix) target.dispatchEvent(synthetic({ key: eventKey(e), ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey }));
        return this.handle(event);
      }
      return false;
    }
    const exact = candidates.find((b) => b.keys.length === sequence.length);
    this.seen.add(event);
    if (exact && candidates.length === 1) {
      this.pending = null;
      if (exact.action) this.run(exact.action);
      return true;
    }
    this.pending = { strokes: sequence, at: now };
    return true;
  }

  private run(action: string): void {
    if (action.startsWith("command:")) {
      this.host.runCommand(action.slice("command:".length));
      return;
    }
    if (action === "chat:undo") {
      this.host.target().focus();
      document.execCommand("undo");
      return;
    }
    const keys = DEFAULT_KEYS[action];
    if (!keys) return;
    const target = this.host.target();
    for (const text of keys) {
      const stroke = parseStroke(text);
      if (stroke) target.dispatchEvent(synthetic(stroke));
    }
  }
}
