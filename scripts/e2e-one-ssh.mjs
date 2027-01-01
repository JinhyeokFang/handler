import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { secondMachine } from "./second-machine.mjs";
import { shotRoot, testEnv } from "./test-env.mjs";

const shared = process.argv.includes("--shared");
const shots = process.argv.find((arg) => arg.startsWith("--shots="))?.slice("--shots=".length) ?? shotRoot;
mkdirSync(shots, { recursive: true });
const env = await testEnv(shared ? "e2e-shared-ssh" : "e2e-one-ssh");
const far = secondMachine("homebox");
process.env.HANDLER_SSH_PROGRAM = far.program;
if (!shared) process.env.HANDLER_SSH_RELAY = "1";
const way = shared ? "shared" : "one";
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : ` — ${String(detail).slice(0, 800)}`}`);
};
const until = async (look, ready, ms = 20_000) => {
  let got;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    got = await Promise.resolve().then(look).catch((error) => error.message);
    if (ready(got)) return got;
  }
  return got;
};
const signIns = () => far.calls().length;

const noted = join(env.configDir, "opened.json");
const hook = pathToFileURL(join(import.meta.dirname, "note-window.mjs"));

async function openRemote() {
  const child = spawn(env.bin, ["--remote", "homebox"], { env: { ...process.env, NODE_OPTIONS: `--import=${hook}`, TEST_NOTED_WINDOW: noted }, stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => (said += text));
  const ended = new Promise((resolve) => child.once("exit", resolve));
  await until(() => said, (text) => /attached to|error:/.test(text) || child.exitCode !== null);
  return { child, ended, said: () => said };
}

async function inWindow(app) {
  const page = await app.firstWindow();
  await page.waitForSelector(".workspace-item");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
  const text = (paneId) => page.evaluate((id) => window.__handlerDebug.screenText(id) ?? "", paneId);
  const focused = () => page.evaluate(() => document.querySelector(".pane.focused")?.dataset.paneId ?? "");
  const type = async (paneId, line) => {
    await page.locator(`.pane[data-pane-id="${paneId}"] .xterm-screen`).click();
    await until(focused, (id) => id === paneId);
    await sleep(150);
    await page.keyboard.type(line);
    await page.keyboard.press("Enter");
  };
  return { page, text, focused, type, shot: (name) => page.screenshot({ path: join(shots, `${way}-${name}.png`) }) };
}

try {
  writeFileSync(join(env.home, ".zshrc"), "PROMPT='mac $ '\n");
  await far.serve();
  far.run(["workspace", "create", "--label", "먼 팀"]);

  const remote = await openRemote();
  check("S1 handler --remote attaches", /attached to homebox/.test(remote.said()), remote.said());
  if (!shared) check("S1 it signs in once", signIns() === 1, JSON.stringify(far.calls()));
  const opened = JSON.parse(readFileSync(noted, "utf8"));
  check("S1 the window is given the other computer's socket", opened.HANDLER_REMOTE === "homebox" && opened.HANDLER_SOCKET_PATH.includes("handler-remote-"), JSON.stringify(opened));
  const before = signIns();
  process.env.HANDLER_SOCKET_PATH = opened.HANDLER_SOCKET_PATH;
  process.env.HANDLER_CONFIG_DIR = "";
  const only = await env.launch({ env: { HANDLER_REMOTE: "homebox" } });
  {
    const { page, text, focused, type, shot } = await inWindow(only);
    const list = await until(() => page.locator(".workspace-list").innerText(), (got) => got.includes("먼 팀"));
    check("S1 the other computer's workspaces are shown", list.includes("먼 팀"), list);
    await page.locator(".workspace-item", { hasText: "먼 팀" }).click();
    const pane = await until(focused, (id) => id !== "");
    await until(() => text(pane), (got) => got.trim() !== "");
    await type(pane, "echo remote-$((40+2)) $HOME");
    const ran = await until(() => text(pane), (got) => /remote-42 \S/.test(got));
    check("S1 a typed command runs there", ran.replace(/\n/g, "").includes(far.home), ran);
    await shot("1-remote");
  }
  if (!shared) check("S1 using the window signs in no more", signIns() === before, signIns() - before);
  await only.close();
  delete process.env.HANDLER_SOCKET_PATH;
  process.env.HANDLER_CONFIG_DIR = env.configDir;
  remote.child.kill("SIGINT");
  check("S1 Ctrl+C ends it", (await Promise.race([remote.ended, sleep(5_000, "late")])) === 0);
  check("S1 its sockets are gone", !existsSync(opened.HANDLER_SOCKET_PATH));

  const again = await openRemote();
  far.cut();
  const code = await Promise.race([again.ended, sleep(10_000, "late")]);
  check("S3 handler --remote says the connection was lost and ends", shared ? code === 0 : code === 1 && /끊겼습니다/.test(again.said()), `${code} ${again.said()}`);
  console.log(`  ${again.said().trim().split("\n").at(-1)}`);
  const down = await openRemote();
  await Promise.race([down.ended, sleep(10_000)]);
  check("S3 while it is out of reach, the reason is told", shared ? /unreachable/i.test(down.said()) : /닿지 않습니다/.test(down.said()), down.said());
  far.mend();
  if (!shared) {
    for (const [said, wanted] of [["No ED25519 host key is known for homebox and you have requested strict checking.\nHost key verification failed.", /처음 연결하는 컴퓨터/], ["me@homebox: Permission denied (publickey).", /로그인하지 못했습니다/]]) {
      far.deny(said);
      const refused = await openRemote();
      await Promise.race([refused.ended, sleep(10_000)]);
      check(`3 ${said.split("\n").at(-1)} is told in plain words`, wanted.test(refused.said()), refused.said());
      console.log(`  ${refused.said().trim()}`);
    }
    far.allow();
  }

  const app = await env.launch();
  const { page, text, focused, type, shot } = await inWindow(app);
  const here = await until(focused, (id) => id !== "" && !id.includes("~"));
  const add = spawn(env.bin, ["machine", "add", "homebox", "--label", "집 서버"], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  let added = "";
  for (const stream of [add.stdout, add.stderr]) stream.setEncoding("utf8").on("data", (each) => (added += each));
  far.forgetCalls();
  check("S2 handler machine add saves it", (await new Promise((resolve) => add.once("exit", resolve))) === 0, added);
  const adding = far.calls().length;
  const farTeam = page.locator(".workspace-item.far").first();
  await until(() => farTeam.innerText({ timeout: 500 }), (got) => got?.includes("먼 팀"));
  const list = await page.locator(".workspace-list").innerText();
  check("S2 workspaces of both computers are in one window", list.includes("집 서버") && list.includes("먼 팀") && (await page.locator(".workspace-item:not(.far)").count()) >= 1, list);
  await farTeam.click();
  const there = await until(focused, (id) => id.includes("~"));
  await until(() => text(there), (got) => got.trim() !== "");
  await type(there, "echo far-$((40+3)) $HOME");
  const ran = await until(() => text(there), (got) => /far-43 \S/.test(got));
  check("S2 a typed command runs on the other computer", ran.replace(/\n/g, "").includes(far.home), ran);
  await shot("2-both");
  await type(there, "for i in 1 2 3 4 5 6 7 8 9; do echo tick-$i; sleep 1; done; echo ticks-done");
  await until(() => text(there), (got) => got.includes("tick-2"));
  const joined = far.calls().slice(adding);
  if (!shared) check("S2 the window signs in once for everything", joined.length === 1, JSON.stringify(joined));
  console.log(`  ssh started: ${adding} for machine add, ${joined.length} for the window`);

  far.cut();
  const cut = await until(() => page.locator(".machine-item").innerText(), (got) => got.includes("다시 연결하는 중"));
  const title = await page.locator(".machine-item").getAttribute("title");
  check("S3 the lost connection is shown on that computer", cut.includes("다시 연결하는 중") && (await page.locator(".workspace-item.far.offline").count()) === 1, cut);
  console.log(`  ${JSON.stringify(title)}`);
  const why = await until(() => page.locator(".machine-item").getAttribute("title"), (got) => (shared ? /unreachable/i : /닿지 않습니다/).test(got));
  check("S3 and why", (shared ? /unreachable/i : /닿지 않습니다/).test(why), why);
  await page.locator(".machine-state").click();
  await sleep(300);
  await shot("3-cut");
  far.mend();
  const back = await until(() => page.locator(".machine-item").innerText(), (got) => !got.includes("다시"), 60_000);
  check("S3 it connects again by itself", !back.includes("다시"), back);
  const went = await until(() => text(there), (got) => /tick-9\s[^]*ticks-done/.test(got), 30_000);
  check("S3 what ran meanwhile is there", /tick-9\s[^]*ticks-done/.test(went), went);
  await type(there, "echo again-$((70+1))");
  check("S3 the same pane takes typing again", (await until(() => text(there), (got) => /again-71/.test(got))).includes("again-71"));
  check("S3 this Mac's pane was not touched", here !== "" && !(await text(here)).includes("again-71"));
  await shot("4-back");
  const errors = readFileSync(join(env.configDir, "errors.jsonl"), { encoding: "utf8", flag: "a+" });
  if (errors.trim()) console.log(`error log: ${errors.slice(0, 800)}`);
} catch (error) {
  failed += 1;
  console.log(`✗ the test stopped — ${error.stack}`);
} finally {
  delete process.env.HANDLER_SOCKET_PATH;
  process.env.HANDLER_CONFIG_DIR = env.configDir;
  delete process.env.HANDLER_SSH_PROGRAM;
  await env.stop();
  const { left, folder } = await far.stop();
  check("nothing of the test is left", left.length === 0 && !folder, JSON.stringify({ left, folder }));
}
process.exit(failed > 0 ? 1 : 0);
