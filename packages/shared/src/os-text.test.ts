import { test } from "node:test";
import assert from "node:assert/strict";
import { osNameOf } from "./os-name.js";
import { keySigns, messagesFor } from "./os-text.js";

test("the system is named from what Node and the page report", () => {
  assert.deepEqual(["darwin", "MacIntel", "win32", "Win32", "linux", "Linux x86_64"].map(osNameOf), ["macos", "macos", "windows", "windows", "linux", "linux"]);
});

test("macOS keeps its key signs", () => {
  assert.equal(keySigns("Save (⌘S)", "macos"), "Save (⌘S)");
});

test("other systems spell the keys out", () => {
  const spelled: [string, string][] = [
    ["Save (⌘S)", "Save (Ctrl+S)"],
    ["Replace (⌥⌘F)", "Replace (Ctrl+Alt+F)"],
    ["⇧⌘Enter", "Ctrl+Shift+Enter"],
    ["⇧Enter · ⌥Enter · \\ Enter · ⌃J", "Shift+Enter · Alt+Enter · \\ Enter · Ctrl+J"],
    ["⌃X ⌃K", "Ctrl+X Ctrl+K"],
    ["n / R / ⌘⌫", "n / R / Ctrl+Backspace"],
    ["⌥⌘↑ · ⌥⌘↓", "Alt+↑ · Alt+↓"],
    ["⌘0", "Alt+0"],
    ["⌘,", "Ctrl+,"],
    ["⌦", "Delete"],
    ["Click to open here, or ⌘-click", "Click to open here, or Ctrl-click"],
    ["add ⇧ to copy it", "add Shift to copy it"],
    ["⌃S로 되살리기", "Ctrl+S로 되살리기"],
    ["⌘을 누르고", "Ctrl을 누르고"],
  ];
  for (const [mac, other] of spelled) assert.equal(keySigns(mac, "windows"), other);
});

test("a message can be worded for one system or for every system but macOS", () => {
  const messages = { "a": "Finder", "a@windows": "Explorer", "a@other": "file manager", "b": "⌘S" };
  assert.deepEqual(messagesFor(messages, "macos"), { a: "Finder", b: "⌘S" });
  assert.deepEqual(messagesFor(messages, "windows"), { a: "Explorer", b: "Ctrl+S" });
  assert.deepEqual(messagesFor(messages, "linux"), { a: "file manager", b: "Ctrl+S" });
});
