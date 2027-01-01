import { _electron as electron } from "playwright";
import { build } from "esbuild";
import { approvalCss } from "../packages/app/approval-css-plugin.mjs";
import { locales, localesDir } from "../packages/app/locales-plugin.mjs";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { guardedShared, shotRoot } from "./test-env.mjs";
import { ownHome } from "./own-home.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const shotDir = shotRoot;
const base = join(root, ".tmp", "dev-term");
const configDir = join(base, "cfg");
const home = join(base, "home");
const work = join(base, "work");
for (const key of Object.keys(process.env)) if (/^(HANDLER?_|HERDR_|CLAUDE)/.test(key)) delete process.env[key];
for (const dir of [configDir, home, work]) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
}
ownHome(home);
process.env.HANDLER_CONFIG_DIR = configDir;
process.env.SHELL = "/bin/zsh";
writeFileSync(join(home, ".zshrc"), "PROMPT='$ '\nunsetopt PROMPT_SP PROMPT_CR\n");
const shared = await guardedShared();
for (const path of [homedir(), process.env.HANDLER_CONFIG_DIR, shared.apiSocketPath(), shared.clientSocketPath()]) {
  if (!resolve(path).startsWith(base + sep)) {
    console.error(`test stopped: ${path} is outside ${base}`);
    process.exit(2);
  }
}
const { requestOnce } = shared;

const appDir = join(base, "app");
const dist = join(appDir, "dist");
mkdirSync(dist, { recursive: true });
const src = join(root, "packages", "app", "src");
await Promise.all([
  build({ entryPoints: [join(src, "main/main.ts")], outfile: join(dist, "main.js"), bundle: true, platform: "node", format: "esm", target: "node22", external: ["electron", "@handler/daemon"] }),
  build({ entryPoints: [join(src, "preload/window.ts")], outfile: join(dist, "window.cjs"), bundle: true, platform: "node", format: "cjs", target: "node22", external: ["electron"] }),
  build({ entryPoints: [join(src, "renderer/app.ts")], outfile: join(dist, "renderer.js"), plugins: [locales, approvalCss], bundle: true, platform: "browser", format: "iife", external: ["font-finder", "util"], target: "chrome130", loader: { ".css": "css" } }),
]);
cpSync(join(src, "renderer/index.html"), join(dist, "index.html"));
cpSync(localesDir, join(dist, "locales"), { recursive: true });
cpSync(join(root, "packages/app/assets"), join(appDir, "assets"), { recursive: true });
writeFileSync(
  join(appDir, "entry.mjs"),
  `import { app, clipboard, shell } from "electron";
app.setActivationPolicy("accessory");
globalThis.__t = { copied: [], opened: [], external: [], steals: 0 };
clipboard.writeText = (text) => void globalThis.__t.copied.push(text);
clipboard.readText = () => globalThis.__t.copied.at(-1) ?? "";
shell.openPath = async (path) => { globalThis.__t.opened.push(path); return ""; };
shell.openExternal = async (url) => void globalThis.__t.external.push(url);
app.focus = () => { globalThis.__t.steals++; };
app.getApplicationNameForProtocol = (url) => (url.startsWith("vscode:") ? "Visual Studio Code" : "");
await import("./dist/main.js");
`,
);

const only = process.argv.slice(2);
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "ok" : "FAIL"}: ${name}${detail === "" ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
};
const until = async (probe, ms = 15_000) => {
  const deadline = Date.now() + ms;
  let value = await probe();
  while (!value && Date.now() < deadline) {
    await sleep(80);
    value = await probe();
  }
  return value;
};

const repo = join(work, "repo");
mkdirSync(join(repo, "sub", "deep"), { recursive: true });
execFileSync("git", ["init", "-q", repo]);
writeFileSync(join(repo, "sub", "a.ts"), "a\n");
writeFileSync(join(repo, "root.md"), "r\n");
writeFileSync(join(repo, "sub", "두 칸 이름.txt"), "k\n");
writeFileSync(join(repo, "sub", "터미널칸.txt"), "k\n");

process.env.HANDLER_BIN_PATH = join(base, "handler-term");
writeFileSync(process.env.HANDLER_BIN_PATH, `#!/bin/sh\nexec node "${join(root, "packages/cli/dist/main.js")}" "$@"\n`, { mode: 0o755 });

let app;
let page;
const seen = () => app.evaluate(() => globalThis.__t);
const snapshot = async () => (await requestOnce("session.snapshot")).snapshot;
const focusedPane = async () => (await snapshot()).focused_pane_id;
const text = (pane) => page.evaluate((id) => window.__handlerDebug.screenText(id), pane);
const selection = (pane) => page.evaluate((id) => window.__handlerDebug.selection(id), pane);
const shot = async (name) => {
  const path = join(shotDir, `handler-d13-${name}.png`);
  await page.screenshot({ path });
  console.log(`picture: ${path}`);
};
const run = async (pane, command, wait) => {
  await requestOnce("pane.send_text", { pane_id: pane, text: `${command}\r` });
  if (wait) return until(async () => (await text(pane))?.includes(wait));
};
let marker = 0;
const settle = async (pane, command) => {
  const mark = `done${++marker}`;
  await requestOnce("pane.send_text", { pane_id: pane, text: `${command}; echo do''ne${marker}\r` });
  const ok = await until(async () => (await text(pane))?.split("\n").some((line) => line === mark));
  if (!ok) throw new Error(`the command didn't end: ${command}\n${await text(pane)}`);
};
const cellPoint = async (pane, needle, offset = 1) =>
  page.evaluate(
    ({ id, needle, offset }) => {
      const info = window.__handlerDebug.bufferInfo(id);
      const lines = window.__handlerDebug.screenText(id).split("\n");
      const row = lines.findLastIndex((line) => line.includes(needle));
      if (row < 0) return null;
      const before = lines[row].slice(0, lines[row].indexOf(needle) + offset);
      const width = [...before].reduce((sum, ch) => sum + (/[\u1100-\u11ff\u3000-\u9fff\uac00-\ud7a3\uff00-\uff60]/.test(ch) ? 2 : 1), 0);
      const rect = document.querySelector(`.pane[data-pane-id="${id}"] .xterm-screen`).getBoundingClientRect();
      return { x: rect.left + ((width + 0.5) * rect.width) / info.cols, y: rect.top + ((row + 0.5) * rect.height) / info.rows };
    },
    { id: pane, needle, offset },
  );
const clickAt = async (pane, needle, { meta = true, offset = 1 } = {}) => {
  const point = await cellPoint(pane, needle, offset);
  if (!point) throw new Error(`not on the screen: ${needle}`);
  await page.mouse.move(point.x - 3, point.y);
  await page.mouse.move(point.x, point.y);
  await sleep(500);
  if (meta) await page.keyboard.down("Meta");
  await page.mouse.down();
  await page.mouse.up();
  if (meta) await page.keyboard.up("Meta");
};

const sections = {
  async osc52(pane) {
    await settle(pane, `printf '\\033]52;c;%s\\a' "$(printf '한글 copy' | base64)"`);
    check("A-03 text sent with OSC 52 goes to the clipboard", Boolean(await until(async () => (await seen()).copied.at(-1) === "한글 copy", 5000)), (await seen()).copied);
    await shot("a03-osc52");
    const count = (await seen()).copied.length;
    await settle(pane, `printf '\\033]52;c;?\\a\\033]52;c;%%%%\\a'`);
    await sleep(300);
    check("A-03 a read request (?) and broken values don't change the clipboard", (await seen()).copied.length === count);
    const tab = await requestOnce("tab.create", { focus: true });
    const other = tab.root_pane?.pane_id ?? tab.pane?.pane_id ?? (await focusedPane());
    await until(async () => (await text(other))?.includes("$"));
    await run(pane, `printf '\\033]52;;%s\\a' "$(printf hidden | base64)"`);
    check("A-03 programs in hidden tabs can copy too", Boolean(await until(async () => (await seen()).copied.at(-1) === "hidden", 8000)), { pane, other });
    await requestOnce("pane.close", { pane_id: other });
    await until(async () => (await focusedPane()) === pane);
    const before = (await seen()).copied.length;
    await page.reload();
    await page.waitForSelector(".pane.focused .xterm-screen");
    await until(async () => (await text(pane))?.includes("$"));
    await sleep(500);
    check("A-03 reloading the window doesn't repeat an old copy", (await seen()).copied.length === before);
  },

  async drop(pane) {
    const files = [join(work, "plain.txt"), join(work, "두 칸.png"), join(work, "it's.txt")];
    for (const file of files) writeFileSync(file, "x");
    const cdp = await page.context().newCDPSession(page);
    const drag = async (target, list) => {
      const box = await page.locator(`.pane[data-pane-id="${target}"] .pane-terminal`).boundingBox();
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2, data: { items: [], files: list, dragOperationsMask: 1 } };
      await cdp.send("Input.dispatchDragEvent", { type: "dragEnter", ...at });
      await cdp.send("Input.dispatchDragEvent", { type: "dragOver", ...at });
      await sleep(150);
      const marked = await page.evaluate((id) => document.querySelector(`.pane[data-pane-id="${id}"] .pane-terminal`).classList.contains("dragging"), target);
      if (list.length > 1) await shot("a04-dragging");
      await cdp.send("Input.dispatchDragEvent", { type: "drop", ...at });
      return marked;
    };
    await settle(pane, "clear");
    await requestOnce("pane.send_text", { pane_id: pane, text: "printf '<%s>\\n' " });
    await until(async () => (await text(pane))?.includes("printf"));
    const marked = await drag(pane, files);
    await until(async () => (await text(pane)).replace(/\n/g, "").includes("it'"));
    await shot("a04-dropped");
    await page.keyboard.press("Enter");
    const flat = async () => (await text(pane)).replace(/\n/g, "");
    const all = await until(async () => (await Promise.all(files.map(async (file) => (await flat()).normalize("NFC").includes(`<${file}>`)))).every(Boolean), 8000);
    check("A-04 dropping three files inserts quoted paths that the shell reads back", Boolean(all), await text(pane));
    check("A-04 the pane is marked while dragging", marked);

    const thumbDir = join(work, "TemporaryItems", "NSIRD_screencaptureui_ab");
    mkdirSync(thumbDir, { recursive: true });
    const thumb = join(thumbDir, "Shot 1.png");
    writeFileSync(thumb, "thumb-bytes");
    await settle(pane, "clear");
    await requestOnce("pane.send_text", { pane_id: pane, text: "cat " });
    await drag(pane, [thumb]);
    await until(async () => (await flat()).includes("handler-drop-"));
    rmSync(thumb);
    await page.keyboard.press("Enter");
    check("A-04 a screenshot preview inserts the path of a copy that stays readable", Boolean(await until(async () => (await flat()).includes("thumb-bytes"), 8000)), await text(pane));

    await settle(pane, "clear");
    await requestOnce("pane.send_text", { pane_id: pane, text: "cat " });
    await page.evaluate((id) => {
      const data = new DataTransfer();
      data.items.add(new File(["web-image"], "from web.png", { type: "image/png" }));
      document.querySelector(`.pane[data-pane-id="${id}"] .pane-terminal`).dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
    }, pane);
    await until(async () => (await flat()).includes("handler-drop-"));
    await page.keyboard.press("Enter");
    check("A-04 a picture without a path (dragged from a browser) gets a copy's path too", Boolean(await until(async () => (await flat()).includes("web-image"), 8000)));

    await settle(pane, "clear");
    const right = (await requestOnce("pane.split", { target_pane_id: pane, direction: "right", focus: true })).pane.pane_id;
    await until(async () => (await text(right))?.includes("$"));
    await drag(pane, [files[0]]);
    check("A-04 dropping on a pane moves the focus there", Boolean(await until(async () => (await focusedPane()) === pane, 8000)));
    await requestOnce("pane.close", { pane_id: right });
    await until(async () => (await snapshot()).panes.length === 1, 5000);
    await sleep(500);
    check("A-04 the text goes to the remaining pane when the next one closes", await page.evaluate((id) => document.querySelector(`.pane[data-pane-id="${id}"]`)?.contains(document.activeElement) ?? false, pane));
    await page.keyboard.press("Control+c");
    await sleep(300);
  },

  async find(pane) {
    await settle(pane, "clear; for i in {1..400}; do echo \"row $i\"; done; echo 'Needle 하나'; for i in {1..200}; do echo \"mid $i\"; done; echo 'needle 둘'; for i in {1..100}; do echo \"end $i\"; done");
    const count = () => page.textContent(".terminal-find-count").catch(() => null);
    const waitCount = (value) => until(async () => (await count()) === value, 5000);
    await page.keyboard.press("Meta+f");
    check("A-05 Cmd+F opens the find bar ready for typing", await page.evaluate(() => document.activeElement?.classList.contains("terminal-find-input") ?? false));
    await page.keyboard.type("needle");
    check("A-05 it finds 2 in past output in any case and picks the latest", Boolean(await waitCount("2/2")), { count: await count(), selection: await selection(pane) });
    await shot("a05-find");
    await page.keyboard.press("Enter");
    await waitCount("1/2");
    check("A-05 Enter goes to the previous (upper) result and the screen follows", (await count()) === "1/2" && (await selection(pane)) === "Needle" && (await text(pane)).includes("Needle 하나"), await count());
    await page.keyboard.press("Shift+Enter");
    check("A-05 Shift+Enter goes to the next (lower) result", Boolean(await waitCount("2/2")) && (await selection(pane)) === "needle");
    await page.click(".terminal-find-button[title^='이전']");
    const up = await waitCount("1/2");
    await page.click(".terminal-find-button[title^='다음']");
    check("A-05 the arrow buttons go back and forth", Boolean(up) && Boolean(await waitCount("2/2")));
    await page.click(".terminal-find-button[title='대소문자 구분']");
    check("A-05 matching case leaves only 1", Boolean(await waitCount("1/1")), await count());
    await shot("a05-find-case");
    await page.click(".terminal-find-button[title='대소문자 구분']");
    await page.fill(".terminal-find-input", "하나");
    check("A-05 it finds Hangul", Boolean(await waitCount("1/1")) && (await selection(pane)) === "하나", await selection(pane));
    await page.fill(".terminal-find-input", "nowhere");
    check("A-05 a missing word shows 0", Boolean(await waitCount("0")), await count());
    await page.fill(".terminal-find-input", "needle");
    await waitCount("2/2");
    await run(pane, "echo another needle");
    check("A-05 output that appears meanwhile is counted", Boolean(await until(async () => /\/4$/.test(await count()), 5000)), await count());
    await page.keyboard.press("Escape");
    check("A-05 Esc closes it and returns the focus to the terminal", (await page.$(".terminal-find")) === null && (await page.evaluate(() => Boolean(document.activeElement?.closest(".xterm")))));
    await page.keyboard.press("Meta+f");
    check("A-05 reopening keeps the last search", (await page.inputValue(".terminal-find-input")) === "needle" && Boolean(await until(async () => /\/4$/.test(await count()), 5000)));
    await page.keyboard.press("Escape");

    await settle(pane, "clear; seq -f '%.0f 11' 1 9000");
    await page.keyboard.press("Meta+f");
    const started = Date.now();
    await page.keyboard.press("1");
    const many = await until(async () => /5000\+/.test(await count()), 10_000);
    check("A-05 many matches in 9,000 lines don't stop it", Boolean(many), `${Date.now() - started}ms, ${await count()}`);
    await page.keyboard.press("Escape");

    await settle(pane, "clear; echo copymode-word");
    await page.keyboard.press("Control+b");
    await page.keyboard.press("[");
    await page.keyboard.press("/");
    await page.keyboard.type("copymode");
    await page.keyboard.press("Enter");
    const bar = await until(async () => /\d+\/\d+/.exec((await page.textContent("#modebar")) ?? "")?.[0], 5000);
    check("A-05 / in copy mode still works", Boolean(bar), bar);
    await page.keyboard.press("q");
    await page.keyboard.press("q");
  },

  async selectAll(pane) {
    await settle(pane, "clear; printf 'first line\\n한글 줄\\n'");
    await page.keyboard.press("Meta+a");
    const picked = await selection(pane);
    check("A-06 Cmd+A selects all terminal text without empty lines", picked.includes("first line\n한글 줄") && !/\n\s*$/.test(picked), JSON.stringify(picked).slice(-120));
    await shot("a06-select-all");
    const copies = (await seen()).copied.length;
    await app.evaluate(({ Menu }) => {
      const edit = Menu.getApplicationMenu().items.find((item) => item.label === "편집").submenu.items;
      edit.find((item) => item.label === "복사").click();
    });
    await until(async () => (await seen()).copied.length > copies, 3000);
    check("A-06 Copy copies the selection", (await seen()).copied.at(-1) === picked);
    await page.keyboard.press("Meta+f");
    await page.keyboard.type("abc");
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((item) => item.label === "편집").submenu.items.find((item) => item.label === "모두 선택").click());
    await sleep(400);
    const range = await page.evaluate(() => [document.activeElement.selectionStart, document.activeElement.selectionEnd]);
    check("A-06 Select All in a text box selects only its text", range[0] === 0 && range[1] === 3, range);
    await page.keyboard.press("Escape");
  },

  async links(pane) {
    await settle(pane, `cd ${join(repo, "sub")}; clear`);
    await until(async () => (await snapshot()).panes.find((p) => p.pane_id === pane)?.foreground_cwd?.endsWith("/sub"), 10_000);
    await sleep(500);
    const last = async (kind, before) => until(async () => { const list = (await seen())[kind]; return list.length > before ? list.at(-1) : null; }, 6000);
    const expectOpen = async (name, printed, needle, kind, want, options) => {
      await settle(pane, `clear; ${printed}`);
      const before = (await seen())[kind].length;
      await clickAt(pane, needle, options);
      const got = await last(kind, before);
      check(name, got === want, got ?? "열리지 않음");
    };
    const sub = join(repo, "sub");
    const encoded = (path) => path.split("/").map(encodeURIComponent).join("/");
    await expectOpen("A-07 Cmd+click on an absolute path opens it", `echo "see ${sub}/a.ts."`, "/a.ts", "opened", `${sub}/a.ts`);
    await expectOpen("A-07 a relative path is found in the pane's folder", "echo 'x ./a.ts y'", "./a.ts", "opened", `${sub}/a.ts`);
    await expectOpen("A-07 path:line:column opens that place in the editor", "echo 'err a.ts:12:3: bad'", "a.ts:12", "external", `vscode://file${encoded(`${sub}/a.ts`)}:12:3`);
    await shot("a07-path-link");
    await expectOpen("A-07 a grep result (path:line:text) opens the line", "echo 'a.ts:7:const x'", "a.ts:7", "external", `vscode://file${encoded(`${sub}/a.ts`)}:7`);
    await expectOpen("A-07 a path counted from the top of the git repository opens", "echo 'M sub/a.ts'", "sub/a.ts", "opened", `${sub}/a.ts`);
    await expectOpen("A-07 a path in brackets opens", `echo 'at f (${sub}/a.ts:4:2)'`, "/a.ts:4", "external", `vscode://file${encoded(`${sub}/a.ts`)}:4:2`);
    await expectOpen("A-07 a quoted Hangul path with spaces opens", `echo "'두 칸 이름.txt'"`, "칸 이름", "opened", `${sub}/두 칸 이름.txt`);
    await expectOpen("A-07 a Hangul path with a particle opens", "echo '결과는 터미널칸.txt를 본다'", "터미널칸.txt", "opened", `${sub}/터미널칸.txt`);
    await expectOpen("A-07 an OSC 8 editor link opens", `printf '\\033]8;;vscode://file/x/y.ts:3\\033\\\\EDITLINK\\033]8;;\\033\\\\\\n'`, "EDITLINK", "external", "vscode://file/x/y.ts:3");
    await expectOpen("A-07 an editor link written as text opens", "echo 'go cursor://file/x/y.ts:3 now'", "cursor://", "external", "cursor://file/x/y.ts:3");
    await expectOpen("A-07 an OSC 8 file:// link opens", `printf '\\033]8;;file://host${encoded(`${sub}/a.ts`).replaceAll("%", "%%")}\\033\\\\FILELINK\\033]8;;\\033\\\\\\n'`, "FILELINK", "opened", `${sub}/a.ts`);
    await expectOpen("A-07 web addresses open as before", "echo 'go https://example.com/a?b=1 now'", "https://", "external", "https://example.com/a?b=1");
    const long = `${"x".repeat(60)} ${sub}/a.ts:9`;
    await requestOnce("pane.split", { target_pane_id: pane, direction: "right", focus: false }).then(async ({ pane: p }) => {
      await sleep(800);
      await expectOpen("A-07 a path over two rows opens", `echo '${long}'`, ".ts:9", "external", `vscode://file${encoded(`${sub}/a.ts`)}:9`, { offset: 1 });
      await requestOnce("pane.close", { pane_id: p.pane_id });
    });
    await settle(pane, "clear; echo 'plain a.ts here'; echo 'none zzz.ts'");
    const counts = async () => { const t = await seen(); return t.opened.length + t.external.length; };
    const before = await counts();
    await clickAt(pane, "a.ts here", { meta: false });
    await clickAt(pane, "zzz.ts");
    await sleep(500);
    check("A-07 without Cmd, or for a missing file, nothing opens", (await counts()) === before);
    const blocked = (await seen()).external.length;
    await page.evaluate(() => window.handler.openExternal("javascript:alert(1)"));
    await page.evaluate(() => window.handler.openExternal("ssh://host"));
    await sleep(300);
    check("A-07 addresses that aren't allowed don't open", (await seen()).external.length === blocked);
  },

  async option(pane) {
    const keys = join(work, "keys.mjs");
    writeFileSync(keys, "process.stdin.setRawMode(true); console.log('READY'); process.stdin.on('data', (d) => { console.log('hex ' + d.toString('hex')); if (d[0] === 3) process.exit(); });\n");
    const cdp = await page.context().newCDPSession(page);
    const optionB = async (location) => {
      const alt = { key: "Alt", code: location === 2 ? "AltRight" : "AltLeft", windowsVirtualKeyCode: 18, location };
      await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", modifiers: 1, ...alt });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", modifiers: 1, key: "∫", code: "KeyB", windowsVirtualKeyCode: 66, text: "∫", unmodifiedText: "b" });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", modifiers: 1, key: "∫", code: "KeyB", windowsVirtualKeyCode: 66 });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", modifiers: 0, ...alt });
    };
    await settle(pane, "clear");
    await run(pane, `${process.execPath} ${keys}`, "READY");
    const press = async (location) => {
      const count = ((await text(pane)).match(/hex /g) ?? []).length;
      await optionB(location);
      await until(async () => ((await text(pane)).match(/hex /g) ?? []).length > count, 5000);
      return (await text(pane)).match(/hex (\w+)/g)?.at(-1)?.slice(4);
    };
    const ALT = "1b62";
    const CHAR = Buffer.from("∫").toString("hex");
    check("A-21 the default off types characters as now", (await press(1)) === CHAR && (await press(2)) === CHAR);
    await page.keyboard.press("Control+b");
    await page.keyboard.press("s");
    await page.waitForSelector(".st-panel");
    await page.locator('.st-nav-item[data-page="handler"]').click();
    const optionChoice = (value) => page.locator(`.st-seg[aria-label="Option 키"] .st-seg-item[data-value="${value}"]`);
    await optionChoice("on").waitFor();
    const config = () => (existsSync(join(configDir, "config.toml")) ? readFileSync(join(configDir, "config.toml"), "utf8") : "");
    const before = config();
    await optionChoice("on").click();
    await page.locator('.st-seg[aria-label="Option 키"] .st-seg-item.on[data-value="on"]').waitFor();
    await shot("a21-settings");
    check("A-21 config.toml doesn't change before saving", config() === before);
    await page.locator(".st-footer .st-button.primary", { hasText: "변경 내용 보기" }).click();
    await page.locator(".st-footer .st-button.primary", { hasText: /^저장$/ }).click();
    const saved = await until(async () => config().includes('option_as_alt = "on"') && (await page.evaluate(() => window.handler.getConfig())).config.terminal.option_as_alt === "on", 5000);
    await optionChoice("on").waitFor();
    await page.keyboard.press("Escape");
    await page.waitForSelector(".st-panel", { state: "detached" });
    check("A-21 the choice in the settings is saved in config.toml", Boolean(saved), config().trim());
    await sleep(300);
    const on = [await press(1), await press(2)];
    check("A-21 on makes both Option keys Alt", on.every((v) => v === ALT), on);
    for (const [value, want] of [["left", [ALT, CHAR]], ["right", [CHAR, ALT]], ["off", [CHAR, CHAR]]]) {
      await page.evaluate((v) => window.handler.writeConfig("terminal", "option_as_alt", v), value);
      await until(async () => (await page.evaluate(() => window.handler.getConfig())).config.terminal.option_as_alt === value, 5000);
      await sleep(300);
      const got = [await press(1), await press(2)];
      check(`A-21 ${value} takes effect without a restart`, got.join() === want.join(), got);
    }
    await page.keyboard.press("Control+c");
  },
};

const watchdog = setTimeout(() => {
  console.error("test stopped: over 4 minutes");
  process.exit(3);
}, 240_000);
const started = Date.now();
try {
  await shared.ensureDaemon(60_000);
  app = await electron.launch({ args: ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", join(appDir, "entry.mjs")], cwd: work, env: { ...process.env } });
  page = await app.firstWindow();
  page.on("pageerror", (error) => check("no window errors", false, String(error)));
  await page.waitForSelector(".pane.focused .xterm-screen", { timeout: 60_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send("handler:window-focus", true));
  const pane = await focusedPane();
  await until(async () => (await text(pane))?.includes("$"), 30_000);
  console.log(`window ready in ${Date.now() - started}ms`);
  for (const [name, section] of Object.entries(sections)) {
    if (only.length > 0 && !only.includes(name)) continue;
    await page.click(`.pane[data-pane-id="${pane}"] .pane-body`);
    try {
      await section(pane);
    } catch (error) {
      check(`${name} ran to the end`, false, String(error.message ?? error).slice(0, 600));
      await shot(`fail-${name}`);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+c");
    }
  }
} finally {
  await app?.close().catch(() => undefined);
  await requestOnce("server.stop").catch(() => undefined);
  clearTimeout(watchdog);
}
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length} of ${results.length} ok, ${bad.length} FAIL (${Math.round((Date.now() - started) / 1000)}s)`);
process.exit(bad.length > 0 ? 1 : 0);
