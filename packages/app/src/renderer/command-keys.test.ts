import { test } from "node:test";
import assert from "node:assert/strict";
import { commandPress, readAsCommand, type KeyPlace, type KeyPress } from "./command-keys.js";

const TERMINAL: KeyPlace = { terminal: true, typing: false, chat: false, selected: false };
const CHAT: KeyPlace = { terminal: false, typing: true, chat: true, selected: false };
const EDITOR: KeyPlace = { terminal: false, typing: true, chat: false, selected: false };

function read(keys: string, place: KeyPlace, os: "windows" | "linux" | "macos" = "windows"): string | null {
  const parts = keys.split("+");
  const code = parts.pop()!;
  const found = commandPress({ code, key: code.replace(/^Key/, "").toLowerCase(), ctrlKey: parts.includes("ctrl"), altKey: parts.includes("alt"), shiftKey: parts.includes("shift"), metaKey: parts.includes("cmd") }, place, os);
  return found && [found.ctrlKey && "ctrl", found.altKey && "alt", found.shiftKey && "shift", found.metaKey && "cmd", found.code].filter(Boolean).join("+");
}

test("a terminal keeps every plain Ctrl key on Linux", () => {
  for (const key of ["KeyA", "KeyC", "KeyD", "KeyF", "KeyR", "KeyS", "KeyV", "KeyX", "KeyZ"]) assert.equal(read(`ctrl+${key}`, { ...TERMINAL, selected: true }, "linux"), null, key);
});

test("a terminal on Windows pastes with Ctrl+V and copies with Ctrl+C only when text is selected", () => {
  assert.equal(read("ctrl+KeyV", TERMINAL), "cmd+KeyV");
  assert.equal(read("ctrl+KeyC", TERMINAL), null);
  assert.equal(read("ctrl+KeyC", { ...TERMINAL, selected: true }), "cmd+KeyC");
});

test("Ctrl+Shift does the editing keys in a terminal", () => {
  for (const os of ["windows", "linux"] as const) for (const key of ["KeyC", "KeyV", "KeyA", "KeyF"]) assert.equal(read(`ctrl+shift+${key}`, TERMINAL, os), `cmd+${key}`);
  assert.equal(read("ctrl+shift+ArrowUp", TERMINAL), "alt+cmd+ArrowUp");
  assert.equal(read("ctrl+shift+KeyT", TERMINAL), null);
});

test("a conversation keeps the Claude keys and takes the editing keys", () => {
  for (const key of ["KeyC", "KeyD", "KeyG", "KeyJ", "KeyK", "KeyO", "KeyR", "KeyS", "KeyT", "KeyU", "KeyX"]) assert.equal(read(`ctrl+${key}`, CHAT), null, key);
  for (const key of ["KeyA", "KeyF", "KeyV", "KeyZ", "Enter"]) assert.equal(read(`ctrl+${key}`, CHAT), `cmd+${key}`, key);
  assert.equal(read("ctrl+KeyC", { ...CHAT, selected: true }), "cmd+KeyC");
  assert.equal(read("ctrl+shift+Enter", CHAT), "shift+cmd+Enter");
  assert.equal(read("alt+ArrowUp", CHAT), "alt+cmd+ArrowUp");
});

test("an editor saves with Ctrl+S and redoes with Ctrl+Y", () => {
  assert.equal(read("ctrl+KeyS", EDITOR), "cmd+KeyS");
  assert.equal(read("ctrl+KeyY", EDITOR), "shift+cmd+KeyZ");
  assert.equal(read("ctrl+alt+KeyF", EDITOR), "alt+cmd+KeyF");
  assert.equal(read("alt+ArrowUp", EDITOR), null);
  assert.equal(read("ctrl+Backspace", EDITOR), null);
});

class BrowserKey {
  constructor(private readonly press: KeyPress) {}
  get code() { return this.press.code; }
  get key() { return this.press.key; }
  get ctrlKey() { return this.press.ctrlKey; }
  get altKey() { return this.press.altKey; }
  get shiftKey() { return this.press.shiftKey; }
  get metaKey() { return this.press.metaKey; }
  getModifierState() { return false; }
}

test("a browser event, whose values are getters, keeps its key after it is read", () => {
  const event = new BrowserKey({ code: "KeyV", key: "v", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });
  assert.equal(readAsCommand(event as unknown as KeyboardEvent, () => EDITOR, "windows"), true);
  assert.deepEqual([event.code, event.key, event.ctrlKey, event.metaKey], ["KeyV", "v", false, true]);
});

test("macOS and the Windows key are left alone", () => {
  assert.equal(read("ctrl+KeyV", EDITOR, "macos"), null);
  assert.equal(read("cmd+KeyV", EDITOR), null);
});
