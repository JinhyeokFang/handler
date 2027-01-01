import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ICON_NAMES, isLockedText, parseTheme } from "@handler/shared/theme-file";
import { colorsOf, terminalOf } from "./compile.js";
import { hardToRead, readColor } from "./contrast.js";

const root = process.cwd();
const source = (...path: string[]) => readFileSync(join(root, "packages", ...path), "utf8");
const renderer = (...path: string[]) => source("app", "src", "renderer", ...path);

function tableOf(text: string, start: string): string[] {
  const from = text.indexOf(start);
  return [...text.slice(from, text.indexOf("\n};", from)).matchAll(/^ {2}(\w+):/gm)].map((found) => found[1]!);
}

test("the pixel theme has a picture for every icon", () => {
  const folder = join(root, "examples", "plugins", "pixel-quest");
  const { look, problems } = parseTheme(readFileSync(join(folder, "theme.toml"), "utf8"), (file) => file, (file) => existsSync(join(folder, file)));
  const statuses = ["blocked", "working", "done", "limit", "idle", "unknown"];
  const names = new Set([...tableOf(renderer("icons.ts"), "const PICTURES"), ...tableOf(renderer("kit", "icons.ts"), "const PATHS"), ...tableOf(renderer("panes", "agent", "icons.ts"), "const PATHS")]);
  const icons = [...names].filter((name) => !statuses.includes(name)).sort();
  assert.deepEqual([...ICON_NAMES].sort(), icons);
  assert.deepEqual(icons.filter((name) => !look.icons[name]), []);
  assert.deepEqual(problems, []);
});

test("the example themes lean on no class name of the app", () => {
  for (const name of ["pixel-quest", "paper"]) {
    const folder = join(root, "examples", "plugins", name);
    assert.deepEqual(parseTheme(readFileSync(join(folder, "theme.toml"), "utf8"), (file) => file).look.css, [], name);
    assert.equal(existsSync(join(folder, "style.css")), false, name);
  }
});

test("the example themes have nothing hard to read", () => {
  for (const name of ["pixel-quest", "paper", "deep-sea"]) {
    const { look } = parseTheme(readFileSync(join(root, "examples", "plugins", name, "theme.toml"), "utf8"), (file) => file);
    assert.deepEqual(hardToRead(look, colorsOf(look), terminalOf(look, readColor), readColor).map(({ section, key, ratio }) => `${section}.${key} ${ratio.toFixed(1)}`), [], name);
  }
});

test("a theme cannot change a word of any approval window", () => {
  const dialogs = renderer("panes", "agent", "dialogs.ts").split(/^(?=(?:export )?function )/m);
  const approvals = dialogs.filter((text) => /"ag-dialog ag-(permission|trust|plan)"/.test(text) || /^(export )?function (questionFor|fields|permissionPreview)\b/.test(text));
  assert.ok(approvals.length >= 10);
  const keys = [...approvals, source("shared", "src", "talk", "consent.ts")].flatMap((text) => [...text.matchAll(/\btr\("([^"]+)"/g)].map((found) => found[1]!));
  assert.ok(keys.includes("chat.decline") && keys.includes("chat.start_ask_before_each_edit"));
  assert.deepEqual(keys.filter((key) => !isLockedText(key)), []);
});

test("nor a word of the approvals other agents and the terminal view ask with", () => {
  const providers = ["codex-link.ts", "acp-link.ts", "pi-link.ts"].flatMap((file) => source("daemon", "src", "agent", "providers", file).split("\n"));
  const asked = providers.filter((line) => /kind: "(allow|allow_always|deny|stop)"|(toolName|title): tr\(|requestApproval|const place = params/.test(line));
  const agents = asked.flatMap((line) => [...line.matchAll(/\btr\("([^"]+)"/g)].map((found) => found[1]!));
  for (const key of ["agent.deny", "agent.deny_and_stop", "agent.no", "agent.more_permissions", "agent.wants_to_connect"]) assert.ok(agents.includes(key), key);
  assert.deepEqual([...new Set(agents)].filter((key) => !isLockedText(key)), []);
  const questions = ["chat.next", "chat.no_answer", "chat.review_answers", "chat.send_answers", "chat.type_your_own", "chat.sdk_getting", "chat.sdk_terms"];
  const terminal = [...source("tui", "src", "talk", "ask.ts").matchAll(/\btr\("([^"]+)"/g)].map((found) => found[1]!);
  assert.ok(terminal.includes("tui.deny"));
  assert.deepEqual([...new Set(terminal)].filter((key) => !questions.includes(key) && !isLockedText(key)), []);
});
