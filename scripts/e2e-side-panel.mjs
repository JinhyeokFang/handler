import { _electron as electron } from "playwright";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { guardedShared, shotRoot } from "./test-env.mjs";
import { ownHome } from "./own-home.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const configDir = join(root, ".tmp", "dpe");
rmSync(configDir, { recursive: true, force: true });
mkdirSync(configDir, { recursive: true });
process.env.HANDLER_CONFIG_DIR = configDir;
process.env.HANDLER_BIN_PATH = join(root, ".tmp", "handler-dp");
ownHome(join(configDir, "home"));
mkdirSync(process.env.HOME, { recursive: true });
const { requestOnce } = await guardedShared();

const appDir = join(root, "packages", "app");
const shotDir = shotRoot;
const fixture = join(configDir, "fixture");
mkdirSync(fixture, { recursive: true });
writeFileSync(join(fixture, "handler-plugin.toml"), 'id = "test.windows"\nname = "Windows"\nversion = "0.1.0"\nplatforms = ["macos", "linux"]\n\n[app]\nscript = "app.js"\n\n[[panes]]\nid = "cover"\ntitle = "Cover"\nplacement = "overlay"\n\n[[panes]]\nid = "box"\ntitle = "Box"\nplacement = "popup"\nwidth = 60\nheight = 20\n');
writeFileSync(join(fixture, "app.js"), `export function activate(api) {
  const view = (ctx) => {
    const element = api.ui.h("div", { tabIndex: 0 }, "fixture");
    const handleKey = (event) => event.key === "q" && (ctx.close(), true);
    element.addEventListener("keydown", handleKey);
    return { element, focus: () => element.focus(), handleKey, dispose: () => element.remove() };
  };
  for (const id of ["cover", "box"]) api.registerView(id, view);
}
`);
const results = [];
let history = null;
const log = (label, value) => console.log(`${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  log(ok ? "ok" : "FAIL", `${name}${detail ? ` (${detail})` : ""}`);
};

async function shot(page, name) {
  const path = join(shotDir, `handler-dev-plugin-${name}.png`);
  await page.screenshot({ path });
  log("screenshot", path);
}

async function snapshot() {
  return (await requestOnce("session.snapshot")).snapshot;
}

async function barText(page, paneId) {
  return page.locator(`.pane[data-pane-id="${paneId}"] .pl-toolbar`).first().textContent();
}

const app = await electron.launch({ args: ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", appDir], env: { ...process.env } });
writeFileSync(join(configDir, "electron.pid"), `${app.process().pid}\n`);
try {
const page = await app.firstWindow();
await page.waitForSelector(".pane .xterm-screen", { timeout: 20_000 });
await sleep(1000);

await requestOnce("plugin.link", { path: fixture });
let snap = await snapshot();
const pane = snap.focused_pane_id;
const tab = snap.focused_tab_id;

history = join(configDir, "plugins", "config", "handler.side", "history", tab.replace(":", "-"));
rmSync(history, { recursive: true, force: true });
mkdirSync(join(history, "snap"), { recursive: true });
const image = join(history, "snap", "1-shot.png");
copyFileSync(join(appDir, "assets", "icon.png"), image);
const v1 = join(history, "snap", "2-note.txt");
const v2 = join(history, "snap", "3-note.txt");
const diff = join(history, "snap", "4-change.diff");
writeFileSync(v1, "첫 줄\n둘째 줄\n");
writeFileSync(v2, "첫 줄\n둘째 줄 고침\n셋째 줄\n");
writeFileSync(diff, "@@ -1,2 +1,2 @@\n 첫 줄\n-둘째 줄\n+둘째 줄 고침\n");
const entries = [
  { t: "2026-12-13 10:00:00", src: "/tmp/shot.png", name: "shot.png", snap: image, kind: "image", png: image, n: 1 },
  { t: "2026-12-13 10:01:00", src: "/tmp/note.txt", name: "note.txt", snap: v1, kind: "text", n: 2 },
  { t: "2026-12-13 10:02:00", src: "/tmp/note.txt", name: "note.txt", snap: v2, kind: "text", n: 3 },
  { t: "2026-12-13 10:03:00", src: "/tmp/change.diff", name: "change.diff", snap: diff, kind: "diff", n: 4 },
];
writeFileSync(join(history, "index.jsonl"), entries.map((e) => JSON.stringify(e)).join("\n") + "\n");

const side = (await requestOnce("plugin.pane.open", { plugin_id: "handler.side", entrypoint: "side", placement: "split", target_pane_id: pane, direction: "right" })).plugin_pane.pane.pane_id;
await requestOnce("pane.rename", { pane_id: side, label: "사이드" }).catch(() => undefined);
await page.waitForSelector(`.pane[data-pane-id="${side}"] .pl-toolbar`, { timeout: 10_000 });
await sleep(1500);
snap = await snapshot();
check("P-001 the side pane opens on the right without the focus", snap.focused_pane_id === pane && snap.layouts.find((l) => l.tab_id === tab).panes.length === 2);
let bar = await barText(page, side);
check("newest item in the side panel (4/4 change.diff)", bar.includes("4 / 4") && bar.includes("change.diff"), bar);
await shot(page, "side-diff");

await page.click(`.pane[data-pane-id="${side}"] .pl-root`);
await page.keyboard.press("ArrowLeft");
await sleep(800);
bar = await barText(page, side);
check("← previous item (3/4 note.txt version 2/2)", bar.includes("3 / 4") && bar.includes("버전 2/2"), bar);
await page.keyboard.press("d");
await sleep(1500);
const diffText = await page.locator(`.pane[data-pane-id="${side}"] .pl-pre`).first().textContent();
check("d shows what changed since the previous version", diffText.includes("고침"), diffText.slice(0, 80));
await page.keyboard.press("ArrowLeft");
await page.keyboard.press("ArrowLeft");
await sleep(1500);
bar = await barText(page, side);
check("picture item (1/4 shot.png)", bar.includes("1 / 4"), bar);
check("the picture is drawn", (await page.locator(`.pane[data-pane-id="${side}"] img.pl-image`).count()) === 1);
await shot(page, "side-image");
await page.keyboard.press("ArrowLeft");
await sleep(300);
const notice = await page.locator(`.pane[data-pane-id="${side}"] .pl-notice`).textContent();
check("notice at the first item", notice.includes("첫 항목입니다"), notice);

writeFileSync(join(history, "nav"), `next ${Date.now()}\n`);
await sleep(1500);
bar = await barText(page, side);
check("P-008 next item (nav file)", bar.includes("2 / 4"), bar);
const extra = { t: "2026-12-13 10:04:00", src: "/tmp/new.txt", name: "new.txt", snap: v1, kind: "text", n: 5 };
writeFileSync(join(history, "index.jsonl"), entries.concat([extra]).map((e) => JSON.stringify(e)).join("\n") + "\n");
await sleep(1500);
bar = await barText(page, side);
check("a new record shows that item (5/5)", bar.includes("5 / 5") && bar.includes("new.txt"), bar);

await requestOnce("pane.focus", { pane_id: pane });
await requestOnce("plugin.pane.open", { plugin_id: "test.windows", entrypoint: "cover" });
const listed = async () => (await snapshot()).panes.find((p) => p.plugin?.plugin_id === "test.windows");
for (let i = 0; i < 40 && !(await listed()); i += 1) await sleep(250);
snap = await snapshot();
check("P-014 a plugin screen covers the current pane", Boolean(await listed()) && snap.layouts.find((l) => l.tab_id === tab).zoomed);
await sleep(800);
await shot(page, "overlay");
await page.keyboard.press("q");
await sleep(800);
snap = await snapshot();
check("P-014·P-103 q returns to the original pane and zoom", !snap.panes.some((p) => p.plugin?.plugin_id === "test.windows") && snap.focused_pane_id === pane && !snap.layouts.find((l) => l.tab_id === tab).zoomed);

await requestOnce("plugin.pane.open", { plugin_id: "test.windows", entrypoint: "box" });
await sleep(1500);
const busy = await requestOnce("plugin.pane.open", { plugin_id: "test.windows", entrypoint: "box" }).then(() => "ok", (err) => err.code ?? String(err));
check("P-102 only one popup", busy === "ui_busy", busy);
await shot(page, "popup");
await page.keyboard.press("Escape");
await page.keyboard.press("q");
await sleep(800);
const closed = await requestOnce("popup.close").then(() => "open", (err) => err.code ?? String(err));
check("q closes the popup", closed === "popup_not_open", closed);

} finally {
  await app.close().catch(() => undefined);
  await requestOnce("server.stop").catch(() => undefined);
}
if (history) rmSync(history, { recursive: true, force: true });
log("result", `${results.filter((r) => r.ok).length}/${results.length} ok`);
