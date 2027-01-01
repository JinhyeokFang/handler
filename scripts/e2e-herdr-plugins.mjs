import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { root, shotRoot, testEnv } from "./test-env.mjs";

const env = await testEnv("e2e-herdr-plugins");
const { requestOnce } = env.shared;
const PLUGIN = "example.fixture";
const bindings = [
  ["prefix+i", "plugin_action", `${PLUGIN}.dump`],
  ["prefix+o", "plugin_action", "another.own.open"],
  ["prefix+y", "popup", 'printf "%s\\n" "$HANDLER_ACTIVE_PANE_ID$HERDR_ACTIVE_PANE_ID" > "$HOME/popup-key.txt"'],
];
writeFileSync(join(env.configDir, "config.toml"), `onboarding = false\n${bindings.map(([key, type, command]) => `\n[[keys.command]]\nkey = "${key}"\ntype = "${type}"\ncommand = '${command}'\n`).join("")}`);
writeFileSync(join(env.home, ".zshrc"), "PS1='$ '\n");
const plugin = env.work("plugin");
cpSync(join(root, "scripts", "fixtures", "herdr-plugin"), plugin, { recursive: true });
const state = join(env.configDir, "state", "plugins", PLUGIN);

let wrong = 0;
const check = (label, ok, detail = "") => {
  if (!ok) wrong += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${label}${detail && !ok ? ` (${detail})` : ""}`);
};
const until = async (read, ms = 6000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const value = await read();
    if (value) return value;
  }
  return null;
};

const app = await env.launch();

await app.evaluate(({ ipcMain }) => {

  ipcMain.removeHandler("handler:context-menu");

  ipcMain.handle("handler:context-menu", () => -1);

});
await app.evaluate(({ app: electronApp, BrowserWindow, shell }) => {
  globalThis.openedOutside = [];
  shell.openExternal = async (url) => void globalThis.openedOutside.push(url);
  electronApp.setActivationPolicy("accessory");
  for (const window of BrowserWindow.getAllWindows()) window.blur();
});
const page = await app.firstWindow();
page.setDefaultTimeout(8000);
page.on("console", (message) => message.type() === "error" && console.log("console", message.text().slice(0, 300)));
await page.waitForSelector(".pane .xterm-screen", { timeout: 20_000 });
await sleep(800);
await requestOnce("plugin.link", { path: plugin });
const snapshot = async () => (await requestOnce("session.snapshot")).snapshot;
const shell = (await snapshot()).focused_pane_id;
const read = async (paneId) => (await requestOnce("pane.read", { pane_id: paneId, source: "visible" })).read.text;
const shot = async (name) => {
  const path = join(shotRoot, `herdr-plugins-${name}.png`);
  await page.screenshot({ path });
  console.log(`screenshot: ${path}`);
};

try {
  await page.click(".pane .xterm-screen");
  await requestOnce("plugin.pane.open", { plugin_id: PLUGIN, entrypoint: "picker" });
  await page.waitForSelector(".popup-frame .xterm-screen");
  await sleep(700);
  const dump = readdirSync(join(state, "dumps")).filter((name) => name.startsWith("pane~picker")).map((name) => env.readJson(join(state, "dumps", name))).at(-1);
  const bottom = await page.evaluate(() => {
    const frame = document.querySelector(".popup-frame").getBoundingClientRect();
    const screen = document.querySelector(".popup-frame .xterm-screen").getBoundingClientRect();
    return { rows: getComputedStyle(document.querySelector(".popup-frame .xterm-screen")).height, over: screen.bottom - frame.bottom };
  });
  check("the last row of the popup isn't cut off", bottom.over <= 0, JSON.stringify(bottom));
  check("the popup gets the same number of rows as its window", dump.size[1] === 12, JSON.stringify(dump.size));
  await page.keyboard.type("ab");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowUp");
  await sleep(500);
  await shot("popup");
  await page.keyboard.press("q");
  check("the popup closes when its program ends", (await until(async () => (await page.locator(".popup-frame").count()) === 0)) !== null);
  await sleep(300);
  await page.keyboard.type("echo back-$((40+2))");
  await page.keyboard.press("Enter");
  check("typing goes to the pane behind after closing", (await until(async () => (await read(shell)).includes("back-42"))) !== null);
  await shot("after-popup");

  await requestOnce("plugin.pane.open", { plugin_id: PLUGIN, entrypoint: "picture" });
  await page.waitForSelector(".popup-frame .terminal-images canvas");
  const heard = await until(() => existsSync(join(state, "picture.json")) && env.readJson(join(state, "picture.json")));
  check("it answers that pictures can be drawn", heard?.heard.includes("\x1b_Gi=31;OK\x1b\\"), JSON.stringify(heard));
  check("it answers the pixel size of the screen and characters", /\x1b\[4;\d+;\d+t/.test(heard?.heard ?? "") && /\x1b\[6;\d+;\d+t/.test(heard?.heard ?? ""), JSON.stringify(heard));
  await sleep(400);
  check("four pictures show", (await page.locator(".popup-frame .terminal-images canvas").count()) === 4, String(await page.locator(".popup-frame .terminal-images canvas").count()));
  await shot("picture");
  const middles = () => page.evaluate(() => [...document.querySelectorAll(".popup-frame .terminal-images canvas")].map((canvas) => (canvas.width > 60 && canvas.height > 40 ? [...canvas.getContext("2d").getImageData(60, 40, 1, 1).data].join() : "")));
  const white = "255,255,255,255";
  const before = await middles();
  await page.keyboard.press("p");
  check("only part of a picture changes", !before.includes(white) && (await until(async () => (await middles()).includes(white))) !== null, `${before.join(" ")} → ${(await middles()).join(" ")}`);
  await shot("picture-patch");
  await page.keyboard.press("d");
  check("only the deleted picture goes away", (await until(async () => (await page.locator(".popup-frame .terminal-images canvas").count()) === 3)) !== null);
  await page.keyboard.press("q");
  check("the picture screen closes", (await until(async () => (await page.locator(".popup-frame").count()) === 0)) !== null);

  await requestOnce("plugin.pane.open", { plugin_id: PLUGIN, entrypoint: "picture", placement: "split", focus: true });
  await page.waitForSelector(".pane .terminal-images canvas");
  await sleep(500);
  await page.reload();
  await page.waitForSelector(".pane .terminal-images canvas", { timeout: 15_000 });
  await sleep(700);
  check("pictures stay after reloading the window", (await page.locator(".pane .terminal-images canvas").count()) === 4, String(await page.locator(".pane .terminal-images canvas").count()));
  await shot("picture-reload");
  await page.locator(".pane .terminal-images canvas").first().evaluate((element) => element.closest(".pane")?.querySelector("textarea")?.focus());
  await page.keyboard.press("q");
  await until(async () => (await snapshot()).panes.length === 1);
  await sleep(400);

  await page.click(".pane .xterm-screen");
  await page.keyboard.press("Control+b");
  await page.keyboard.press("i");
  check("a shortcut runs a plugin action", (await until(async () => (await requestOnce("plugin.log.list", {})).logs.some((log) => log.action_id === "dump" && log.status === "succeeded"))) !== null);
  await page.keyboard.press("Control+b");
  await page.keyboard.press("y");
  const active = await until(() => existsSync(join(env.home, "popup-key.txt")) && readFileSync(join(env.home, "popup-key.txt"), "utf8").trim());
  check("a popup shortcut command gets the ID of the pane behind", active === shell, String(active));
  await sleep(500);

  await requestOnce("pane.send_input", { pane_id: shell, text: "clear; echo https://github.com/a/b/issues/12", keys: ["Enter"] });
  await sleep(700);
  const row = (await read(shell)).split("\n").findIndex((line) => line.startsWith("https://"));
  const rows = (await requestOnce("pane.get", { pane_id: shell })).pane.scroll.viewport_rows;
  const box = await page.locator(".pane .xterm-screen").first().boundingBox();
  const spot = [box.x + 60, box.y + (row + 0.5) * (box.height / rows)];
  await page.mouse.move(spot[0] - 3, spot[1]);
  await page.mouse.move(...spot);
  await sleep(500);
  const clicked = async (key) => {
    const count = async () => (await requestOnce("plugin.log.list", { plugin_id: PLUGIN, limit: 200 })).logs.filter((log) => log.action_id === "open-link").length;
    const before = await count();
    await page.keyboard.down(key);
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.up(key);
    return until(async () => (await count()) > before, 2500);
  };
  check("a matching link pressed with Cmd goes to the plugin", await clicked("Meta"), JSON.stringify(await app.evaluate(() => globalThis.openedOutside)));
  await page.mouse.move(spot[0] + 30, spot[1]);
  await sleep(400);
  check("a matching link pressed with Ctrl goes to the plugin", await clicked("Control"));
  await page.keyboard.press("Escape");

  const same = env.work("same");
  cpSync(join(root, "scripts", "fixtures", "herdr-plugin"), same, { recursive: true });
  const manifest = join(same, "herdr-plugin.toml");
  writeFileSync(manifest, readFileSync(manifest, "utf8").replace(`id = "${PLUGIN}"`, 'id = "another.own"').replace('id = "dump"', 'id = "open"'));
  const earlier = env.work("earlier");
  writeFileSync(join(earlier, "handler-plugin.toml"), 'id = "another.own"\nname = "Own"\nversion = "0.1.0"\n\n[[actions]]\nid = "open"\ntitle = "Open"\ncontexts = ["global"]\ncommand = ["false"]\n');
  await requestOnce("plugin.link", { path: earlier });
  await requestOnce("plugin.unlink", { plugin_id: "another.own" });
  await requestOnce("plugin.link", { path: same });
  await sleep(1200);
  await page.click(".pane .xterm-screen");
  await page.keyboard.press("Control+b");
  await page.keyboard.press("o");
  check("a herdr plugin runs its own command even with the ID of a Handler plugin", (await until(async () => (await requestOnce("plugin.log.list", { plugin_id: "another.own" })).logs.some((log) => log.action_id === "open" && log.status === "succeeded"))) !== null && (await page.locator(".popup-frame").count()) === 0);

  await page.getByText("설정", { exact: true }).first().click();
  await page.locator('.settings-tab[data-page="plugins"]').click();
  const line = page.locator(".st-row", { hasText: "Herdr Fixture" }).last();
  await line.waitFor();
  await line.scrollIntoViewIfNeeded();
  await shot("settings-on");
  await line.locator("button, input, [role=switch]").last().click();
  check("turning it off in the settings turns off the plugin", (await until(async () => (await requestOnce("plugin.list", { plugin_id: PLUGIN })).plugins[0]?.enabled === false)) !== null);
  await sleep(400);
  await shot("settings-off");
  await line.locator("button, input, [role=switch]").last().click();
  check("it turns on again", (await until(async () => (await requestOnce("plugin.list", { plugin_id: PLUGIN })).plugins[0]?.enabled === true)) !== null);
} catch (error) {
  check("ran to the end", false, String(error?.message ?? error).split("\n")[0]);
  await shot("fail").catch(() => undefined);
} finally {
  await env.stop();
}
process.exit(wrong === 0 ? 0 : 1);
