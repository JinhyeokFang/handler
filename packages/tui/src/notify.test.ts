import assert from "node:assert/strict";
import { test } from "node:test";
import { notification } from "./notify.js";

test("each terminal gets the notice it understands, and the others get none", () => {
  const message = "\x1b]9;done: ws · 1\x1b\\";
  for (const env of [{ TERM_PROGRAM: "ghostty" }, { TERM_PROGRAM: "iTerm.app" }, { TERM_PROGRAM: "WezTerm" }, { TERM: "xterm-ghostty" }, { TERM: "wezterm" }]) assert.equal(notification("done", "ws · 1", env), message, JSON.stringify(env));
  const titled = "\x1b]99;i=1:d=0;done\x1b\\\x1b]99;i=1:p=body;ws · 1\x1b\\";
  for (const env of [{ KITTY_WINDOW_ID: "1" }, { TERM: "xterm-kitty" }]) assert.equal(notification("done", "ws · 1", env), titled, JSON.stringify(env));
  assert.equal(notification("done", "", { TERM: "xterm-kitty" }), "\x1b]99;;done\x1b\\");
  for (const env of [{}, { TERM: "xterm-256color" }, { TERM_PROGRAM: "Apple_Terminal", TERM: "xterm-256color" }]) assert.equal(notification("done", "ws · 1", env), "");
});

test("a notice passes through tmux, never rings and cannot carry codes of its own", () => {
  assert.equal(notification("hi", "", { TERM_PROGRAM: "ghostty", TMUX: "/tmp/tmux,1,0" }), "\x1bPtmux;\x1b\x1b]9;hi\x1b\x1b\\\x1b\\");
  assert.equal(notification("a\n\tb\x1b]52;c;x\x07", "c\x9c\x9d", { TERM: "xterm-ghostty" }), "\x1b]9;a  b]52;c;x: c\x1b\\");
});
