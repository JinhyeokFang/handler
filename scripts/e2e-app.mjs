import { _electron as electron } from "playwright";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { requestOnce, daemonPidPath } from "@handler/shared";
import { borrowClipboard, pasteText, shotRoot, testEnv } from "./test-env.mjs";
const testenv = await testEnv("e2e-app", (process.argv[2] ?? "all") === "all" ? {} : { fresh: false, freshHome: false });

const appDir = fileURLToPath(new URL("../packages/app/", import.meta.url));
const shotDir = shotRoot;
const wrong = [];
const log = (label, value) => {
  if (value === false) wrong.push(label);
  console.log(`${value === false ? "FAIL: " : ""}${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
};

async function launch() {
  const app = await electron.launch({ args: ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", appDir], env: { ...process.env } });
  const page = await app.firstWindow();
  await page.waitForSelector(".pane.focused .xterm-screen", { timeout: 20_000 });
  await sleep(1500);
  return { app, page };
}

async function shot(page, name) {
  const path = join(shotDir, `handler-d1-${name}.png`);
  await page.screenshot({ path });
  log("screenshot", path);
}

async function readPane(paneId, lines = 40, source = "recent") {
  return (await requestOnce("pane.read", { pane_id: paneId, source, lines })).read.text;
}

async function waitText(paneId, needle, timeoutMs = 10_000, source = "recent") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = await readPane(paneId, 80, source);
    if (text.includes(needle)) return true;
    await sleep(200);
  }
  return false;
}

async function typeInto(page, paneId, text) {
  await page.click(`.pane[data-pane-id="${paneId}"] .pane-body`);
  await sleep(200);
  await page.keyboard.type(text, { delay: 15 });
}

function childCommands(pid) {
  const out = execFileSync("ps", ["-ax", "-o", "pid=,ppid=,command="], { encoding: "utf8" });
  const rows = out.trim().split("\n").map((line) => {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
    return { pid: Number(m[1]), ppid: Number(m[2]), command: m[3] };
  });
  const result = [];
  const walk = (parent) => {
    for (const row of rows.filter((r) => r.ppid === parent)) {
      result.push(row.command);
      walk(row.pid);
    }
  };
  walk(pid);
  return result;
}

const phase = process.argv[2] ?? "all";

if (phase === "all" || phase === "top") {
  let { app, page } = await launch();
  await shot(page, "1-start");

  const { snapshot } = await requestOnce("session.snapshot");
  const left = snapshot.focused_pane_id;
  await page.click(`.pane[data-pane-id="${left}"] .pane-body`);
  await page.keyboard.press("Control+b");
  await page.keyboard.press("v");
  await page.waitForSelector(".launcher-row", { timeout: 5000 });
  await page.keyboard.press("t");
  await page.waitForSelector(".pane:nth-of-type(1)", { timeout: 5000 });
  await sleep(1500);
  const after = await requestOnce("session.snapshot");
  const right = after.snapshot.focused_pane_id;
  log("panes after split", after.snapshot.panes.map((p) => p.pane_id));

  await typeInto(page, left, "echo LEFT-$((20+1)); sleep 600; echo done\n");
  await typeInto(page, right, "echo RIGHT-$((40+2)) && top -s 2\n");
  log("left ran", await waitText(left, "LEFT-21"));
  const topShown = await waitText(right, "Processes:", 15_000, "visible");
  log("right shows top", topShown);
  if (!topShown) log("right visible text", (await readPane(right, 10, "visible")).slice(0, 400));
  await shot(page, "2-split");
  if (phase === "top") {
    await app.close();
    await requestOnce("server.stop");
    process.exit(0);
  }

  const sizes = (await requestOnce("session.snapshot")).snapshot.panes.map((p) => [p.pane_id, p.scroll?.viewport_rows]);
  log("pane rows", sizes);

  await app.close();
  const daemonPid = Number(readFileSync(daemonPidPath(), "utf8"));
  await sleep(500);
  log("daemon children after app quit", childCommands(daemonPid));

  ({ app, page } = await launch());
  await shot(page, "3-reopen");
  log("left still shows LEFT-21 after reopen", (await readPane(left)).includes("LEFT-21"));
  log("daemon children after reopen", childCommands(daemonPid));

  await page.click(`.pane[data-pane-id="${right}"] .pane-body`);
  await page.keyboard.press("q");
  await sleep(600);
  await page.keyboard.type("clear\n", { delay: 10 });
  await sleep(500);
  await page.keyboard.type("echo ", { delay: 10 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "ㅎ", selectionStart: 1, selectionEnd: 1 });
  await cdp.send("Input.imeSetComposition", { text: "하", selectionStart: 1, selectionEnd: 1 });
  await cdp.send("Input.imeSetComposition", { text: "한", selectionStart: 1, selectionEnd: 1 });
  await cdp.send("Input.insertText", { text: "한" });
  await cdp.send("Input.imeSetComposition", { text: "ㄱ", selectionStart: 1, selectionEnd: 1 });
  await cdp.send("Input.imeSetComposition", { text: "그", selectionStart: 1, selectionEnd: 1 });
  await cdp.send("Input.imeSetComposition", { text: "글", selectionStart: 1, selectionEnd: 1 });
  await cdp.send("Input.insertText", { text: "글" });
  await page.keyboard.type("-IME\n", { delay: 10 });
  log("IME Hangul echoed", await waitText(right, "한글-IME"));

  await pasteText(app, "echo PASTE-$((3+4))");
  await page.keyboard.press("Enter");
  log("Cmd+V pasted and ran", await waitText(right, "PASTE-7"));

  const box = await page.locator(`.pane[data-pane-id="${right}"] .xterm-screen`).boundingBox();
  const copied = await borrowClipboard(async () => {
    await page.mouse.move(box.x + 4, box.y + 8);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 10, box.y + 8, { steps: 8 });
    await page.mouse.up();
    await app.evaluate(({ clipboard }) => clipboard.writeText(""));
    await page.keyboard.press("Meta+C");
    await sleep(300);
    return app.evaluate(({ clipboard }) => clipboard.readText());
  });
  log("Cmd+C copied", copied);
  await shot(page, "4-ime-clipboard");

  await page.click(`.pane[data-pane-id="${right}"] .pane-body`);
  await page.keyboard.type("clear; claude\n", { delay: 10 });
  log("claude pane view shown", await page.waitForSelector(`.pane[data-pane-id="${right}"] .pane-agent`, { timeout: 15_000 }).then(() => true, () => false));
  await sleep(10_000);
  await shot(page, "5-claude-trust");
  if ((await readPane(right, 30, "visible")).includes("trust this folder")) {
    await page.keyboard.press("Enter");
    await sleep(8_000);
  }
  await shot(page, "5-claude");
  log("claude screen", (await readPane(right, 30)).split("\n").filter((l) => l.trim()).slice(-12).join(" | "));
  log("claude running", childCommands(daemonPid).some((c) => /(^|\/)claude(\s|$)/.test(c)));
  await page.keyboard.press("Control+C");
  await sleep(400);
  await page.keyboard.press("Control+C");
  await sleep(2000);
  log("claude exited", !childCommands(daemonPid).some((c) => /(^|\/)claude(\s|$)/.test(c)));
  await shot(page, "6-after-claude");

  await app.close();
  await requestOnce("server.stop");
  await sleep(1000);
  let alive = true;
  try {
    process.kill(daemonPid, 0);
  } catch {
    alive = false;
  }
  log("test daemon stopped", !alive);
}
if (wrong.length > 0) process.exit(1);
