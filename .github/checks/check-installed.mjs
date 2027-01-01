import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values: given } = parseArgs({ options: { app: { type: "string" }, cli: { type: "string" }, name: { type: "string" } } });
const windows = process.platform === "win32";
const shots = join("out", "ci");
mkdirSync(shots, { recursive: true });
let port = 20_000 + Math.floor(Math.random() * 20_000);
const LIMIT_MS = 4 * 60_000;
let wrong = 0;
setTimeout(() => {
  console.log(`FAILED  ${given.name} took longer than ${LIMIT_MS / 60_000} minutes`);
  process.exit(1);
}, LIMIT_MS).unref();
const check = (label, ok, detail = "") => {
  if (!ok) wrong += 1;
  console.log(`${ok ? "ok" : "FAILED"}  ${label}${detail ? `  ${detail}` : ""}`);
};

const env = { ...process.env, HANDLER_UI_LANGUAGE: "en" };
function cli(...args) {
  const { status, stdout, stderr, error } = spawnSync(given.cli, args, { encoding: "utf8", env, timeout: 15_000 });
  return { status, text: `${stdout ?? ""}${stderr ?? ""}${error?.message ?? ""}`.trim() };
}

const version = cli("--version");
check("handler --version", version.status === 0 && /^handler \d+\.\d+\.\d+/.test(version.text), version.text);

const config = process.env.HANDLER_CONFIG_DIR;
mkdirSync(config, { recursive: true });
writeFileSync(join(config, "config.toml"), 'onboarding = false\n[ui.toast]\ndelivery = "system"\n');

async function open(language) {
  port += 1;
  const started = spawn(given.app, [`--remote-debugging-port=${port}`], { env: { ...env, HANDLER_UI_LANGUAGE: language }, stdio: ["ignore", "inherit", "inherit"] });
  const ended = new Promise((resolve) => started.once("exit", resolve));
  let browser = null;
  for (let tries = 0; tries < 120 && !browser; tries += 1) {
    await sleep(500);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null);
  }
  if (!browser) throw new Error("the app did not open a window in a minute");
  const page = browser.contexts()[0].pages()[0] ?? (await browser.contexts()[0].waitForEvent("page"));
  const app = {
    async close() {
      const closing = page.evaluate(() => window.handler.detach()).catch(() => undefined);
      await Promise.race([closing, sleep(5_000)]);
      await Promise.race([ended, sleep(15_000)]);
      check("the app quits when its window closes", started.exitCode !== null || started.signalCode !== null);
    },
  };
  page.on("pageerror", (error) => check("no page error", false, error.message));
  page.on("console", (message) => message.type() === "error" && console.log(`page: ${message.text()}`));
  await page.waitForSelector(".pane .xterm-screen", { timeout: 60_000 }).catch(() => undefined);
  return { app, page };
}

function desktop(name) {
  const file = join(shots, `${given.name}-${name}.png`);
  try {
    if (windows) execFileSync("powershell.exe", ["-NoProfile", "-Command", `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; [System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $i.Save('${file}')`]);
    else execFileSync("import", ["-window", "root", file]);
  } catch (error) {
    console.log(`no desktop picture: ${error.message.split("\n")[0]}`);
  }
}

const panes = () => JSON.parse(cli("pane", "list").text).result.panes;
async function readUntil(pane, text) {
  let seen = "";
  for (let tries = 0; tries < 60; tries += 1) {
    seen = cli("pane", "read", pane, "--source", "recent", "--lines", "60").text;
    if (seen.includes(text)) return true;
    await sleep(500);
  }
  console.log(seen);
  return false;
}

const first = await open("en");
await sleep(3000);
check("window with a terminal pane", (await first.page.locator(".pane .xterm-screen").count()) > 0);
await first.page.locator(".pane .xterm-screen").first().click().catch((error) => check("click the pane", false, error.message.split("\n")[0]));
await first.page.keyboard.type(windows ? 'echo "made-$(6*7)"' : "echo made-$((6*7))");
await first.page.keyboard.press("Enter");
const pane = panes()[0]?.pane_id;
check("a typed command runs", pane !== undefined && (await readUntil(pane, "made-42")), pane);
await sleep(500);
await first.page.screenshot({ path: join(shots, `${given.name}-page.png`) });
desktop("desktop");
const menus = await first.page.locator("#title-bar .title-menu").allTextContents();
check("menus are in the title bar", menus.length === 5, menus.join(" "));
const { page } = first;
if (!windows) {
  await page.evaluate(() => window.handler.request("stay_awake.set", { on: true })).catch((error) => console.log(`NOT CHECKED  stay awake could not be turned on here: ${error.message.split("\n")[0]}`));
  await sleep(1000);
  console.log(`stay awake: ${JSON.stringify(await page.evaluate(() => window.handler.request("stay_awake.get")))} ${spawnSync("systemd-inhibit", ["--list", "--no-legend"], { encoding: "utf8" }).stdout.split("\n").filter((line) => line.includes("Handler")).join("")}`);
  await page.evaluate(() => window.handler.request("stay_awake.set", { on: false })).catch(() => undefined);
}
const run = async (text) => {
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
};
const copy = (text) => page.evaluate((value) => window.handler.writeClipboard(value), text);
const copied = () => page.evaluate(() => window.handler.readClipboard());
await page.keyboard.insertText("echo 한글-확인");
await page.keyboard.press("Enter");
check("Korean text reaches the shell", await readUntil(pane, "\n한글-확인"));
await copy("echo pasted-one");
await page.keyboard.press("Control+Shift+V");
await sleep(500);
await page.keyboard.press("Enter");
check("Ctrl+Shift+V pastes in a terminal", await readUntil(pane, "\npasted-one"));
if (windows) {
  await copy("echo pasted-two");
  await page.keyboard.press("Control+V");
  await sleep(500);
  await page.keyboard.press("Enter");
  check("Ctrl+V pastes in a terminal on Windows", await readUntil(pane, "\npasted-two"));
}
await run(windows ? "Start-Sleep 300" : "sleep 300");
await sleep(1000);
await page.keyboard.press("Control+C");
await sleep(500);
await run("echo stopped-ok");
check("Ctrl+C stops the running command", await readUntil(pane, "\nstopped-ok"));
const sent = cli("notification", "show", "Handler check", "--body", "한글 알림");
if (sent.status !== 0) console.log(sent.text);
const readNotices = () => (existsSync(join(config, "notifications.jsonl")) ? readFileSync(join(config, "notifications.jsonl"), "utf8") : "");
for (let tries = 0; tries < 40 && !/"source":"app".*Handler check/.test(readNotices()); tries += 1) await sleep(500);
const notices = readNotices();
if (windows) console.log(execFileSync("powershell.exe", ["-NoProfile", "-Command", "Get-StartApps | Where-Object Name -eq 'Handler' | Format-List; (Get-Service WpnUserService*, WpnService | Format-Table Name, Status | Out-String)"], { encoding: "utf8" }));
check("a system notification is shown", /"source":"app".*Handler check.*"shown"/.test(notices), notices.trim().split("\n").at(-1));
desktop("notification");
await page.keyboard.press("Control+Shift+A");
await sleep(300);
await page.keyboard.press("Control+Shift+C");
await sleep(500);
check("Ctrl+Shift+C copies the selection", (await copied()).includes("stopped-ok"));
await page.keyboard.press("Escape");

function pressForReal(keys) {
  if (windows) execFileSync("powershell.exe", ["-NoProfile", "-Command", `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${keys.windows}')`]);
  else execFileSync("xdotool", ["key", "--clearmodifiers", keys.linux]);
}
try {
  if (!windows) execFileSync("xdotool", ["search", "--onlyvisible", "--class", "handler", "windowfocus", "--sync"]);
  pressForReal({ windows: "^,", linux: "ctrl+comma" });
  check("Ctrl+comma opens Settings", Boolean(await page.waitForSelector("#set-view:not(.hidden)", { timeout: 10_000 }).catch(() => null)));
  await sleep(500);
  desktop("settings");
  pressForReal({ windows: "%0", linux: "alt+0" });
  check("Alt+0 opens the dashboard", Boolean(await page.waitForSelector("#dash-view:not(.hidden)", { timeout: 10_000 }).catch(() => null)));
  desktop("dashboard");
  await page.locator("#title-bar .title-menu").first().click();
  await sleep(1000);
  desktop("menu");
  pressForReal({ windows: "{ESC}", linux: "Escape" });
} catch (error) {
  check("real key presses", false, error.message.split("\n")[0]);
}
await first.app.close();
await sleep(1500);
check("the pane stays after the window closes", panes().some(({ pane_id }) => pane_id === pane));
const again = await open("ko");
await sleep(2000);
check("the window shows the same pane again", (await again.page.locator(`.pane[data-pane-id="${pane}"] .xterm-screen`).count()) > 0 && (await readUntil(pane, "made-42")));
await again.page.screenshot({ path: join(shots, `${given.name}-korean.png`) });
await again.page.evaluate(() => document.querySelector('[data-key="settings"]').click());
await sleep(1500);
await again.page.screenshot({ path: join(shots, `${given.name}-korean-settings.png`) });
await again.app.close();
console.log(wrong === 0 ? `${given.name}: all good` : `${given.name}: ${wrong} wrong`);
process.exit(wrong === 0 ? 0 : 1);
