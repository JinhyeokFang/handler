import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { farMachine } from "./far-machine.mjs";
import { shotRoot, testEnv } from "./test-env.mjs";

const herdrAt = process.argv.find((arg) => arg.startsWith("--herdr="))?.slice("--herdr=".length) ?? null;
const shots = process.argv.find((arg) => arg.startsWith("--shots="))?.slice("--shots=".length) ?? shotRoot;
mkdirSync(shots, { recursive: true });
const env = await testEnv("e2e-far");
const far = farMachine("homebox", herdrAt ? { program: "herdr", herdr: herdrAt } : {});
const PLACE = "0123abcd";
const PROFILE = `${PLACE}${"0".repeat(24)}`;
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : ` — ${String(detail).slice(0, 500)}`}`);
};
const until = async (look, ready, ms = 20_000) => {
  let got;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    got = await look().catch((error) => error.message);
    if (ready(got)) return got;
  }
  return got;
};

try {
  writeFileSync(join(env.home, ".zshrc"), `export PATH='${far.dir}':$PATH\nPROMPT='mac $ '\n`);
  writeFileSync(join(env.configDir, "endpoints.json"), JSON.stringify({ version: 1, ssh: [{ id: PROFILE, label: "집 서버", target: "homebox", session: "default", enabled: true }], selected_profile: null }));
  await far.serve();
  far.run(["workspace", "create", "--label", "먼 팀"]);
  writeFileSync(join(far.work, "note.md"), "# 먼 컴퓨터의 글\n\n이 글은 상대 컴퓨터에만 있습니다.\n");
  const app = await env.launch({ env: { PATH: `${far.dir}:${process.env.PATH}` } });
  const page = await app.firstWindow();
  await page.waitForSelector(".workspace-item");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
  const text = (paneId) => page.evaluate((id) => window.__handlerDebug.screenText(id) ?? "", paneId);
  const shot = (name) => page.screenshot({ path: join(shots, `far-${herdrAt ? "herdr-" : ""}${name}.png`) });
  const focused = () => page.evaluate(() => document.querySelector(".pane.focused")?.dataset.paneId ?? "");

  const farTeam = page.locator(`.workspace-item[data-workspace-id^="${PLACE}~"]`).first();
  await until(() => farTeam.innerText(), (got) => got?.includes("먼 팀"));
  const list = await page.locator(".workspace-list").innerText();
  check("S1 the sidebar shows workspaces of both computers", list.includes("집 서버") && list.includes("먼 팀") && (await page.locator(".workspace-item:not(.far)").count()) >= 1, list);
  const here = await until(focused, (id) => id && !id.includes("~"));
  await shot("1-sidebar");
  await farTeam.click();
  const there = await until(focused, (id) => id.startsWith(`${PLACE}~`));
  check("S1 a click opens it in the same window", there.startsWith(`${PLACE}~`) && (await app.windows()).length === 1, there);
  check("S1 the tab bar shows which computer it is", (await page.locator(".tab-machine").innerText().catch(() => "")) === "집 서버");
  await until(() => text(there), (got) => got.trim().length > 0);
  await page.keyboard.type("echo far-$((40+2)) $HOME");
  await page.keyboard.press("Enter");
  const ran = await until(() => text(there), (got) => /far-42 /.test(got));
  check("S1 a typed command runs on the other computer", ran.replace(/\n/g, "").includes(far.home), ran);
  await shot("2-opened");

  const box = await page.locator("#panes").boundingBox();
  const hereTeam = page.locator(".workspace-item:not(.far)").first();
  const from = await hereTeam.boundingBox();
  await page.mouse.move(from.x + 40, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 60, from.y + from.height / 2 + 4, { steps: 4 });
  await sleep(200);
  await page.mouse.move(box.x + box.width - 60, box.y + box.height / 2, { steps: 12 });
  await sleep(200);
  await page.mouse.up();
  const tiles = await until(() => page.locator("[data-tile-tab]").evaluateAll((all) => all.map((each) => each.dataset.tileTab)), (got) => got.length === 2);
  check("S2 panes of two computers sit side by side", tiles.length === 2 && tiles.some((id) => id.startsWith(PLACE)) && tiles.some((id) => !id.includes("~")), JSON.stringify(tiles));
  const type = async (paneId, line) => {
    await page.locator(`.pane[data-pane-id="${paneId}"] .xterm-screen`).click();
    await until(focused, (id) => id === paneId);
    await sleep(150);
    await page.keyboard.type(line);
    await page.keyboard.press("Enter");
  };
  await type(here, "echo mac-$((50+1)) $HOME");
  await type(there, "echo far-$((50+2)) $HOME");
  const [mine, theirs] = [await until(() => text(here), (got) => /mac-51 /.test(got)), await until(() => text(there), (got) => /far-52 /.test(got))];
  check("S2 each runs on its own computer", mine.replace(/\n/g, "").includes(env.home) && !mine.includes("far-52") && theirs.replace(/\n/g, "").includes(far.home) && !theirs.includes("mac-51"), `${mine}\n---\n${theirs}`);
  await shot("3-side-by-side");

  await type(there, "for i in 1 2 3 4 5 6 7 8 9; do echo tick-$i; sleep 1; done; echo ticks-done");
  await until(() => text(there), (got) => got.includes("tick-1"));
  far.cut();
  const cut = await until(() => page.locator(".machine-item").innerText(), (got) => got.includes("다시 연결하는 중"));
  check("S3 a lost connection is marked on that computer", cut.includes("다시 연결하는 중") && (await page.locator(".workspace-item.far.offline").count()) === 1, cut);
  await type(here, "echo still-$((60+1))");
  check("S3 panes of this Mac keep running meanwhile", (await until(() => text(here), (got) => /still-61/.test(got))).includes("still-61"));
  await shot("4-cut");
  far.mend();
  const back = await until(() => page.locator(".machine-item").innerText(), (got) => !got.includes("다시"), 60_000);
  check("S3 it reconnects by itself", !back.includes("다시"), back);
  const went = await until(() => text(there), (got) => /tick-9\s+ticks-done/.test(got), 30_000);
  check("S3 the other computer's command ran meanwhile", /tick-9\s+ticks-done/.test(went), went);
  await type(there, "echo again-$((70+1))");
  check("S3 the reconnected pane takes typing again", (await until(() => text(there), (got) => /again-71/.test(got))).includes("again-71"));
  await shot("5-back");

  writeFileSync(join(env.configDir, "endpoints.json"), JSON.stringify({ version: 1, ssh: [], selected_profile: null }));
  check("removing it from the list leaves only this Mac", (await until(() => page.locator(".workspace-item.far, .machine-item").count(), (got) => got === 0)) === 0);
  const errors = readFileSync(join(env.configDir, "errors.jsonl"), { encoding: "utf8", flag: "a+" });
  if (errors.trim()) console.log(`error log: ${errors.slice(0, 800)}`);
} catch (error) {
  failed += 1;
  console.log(`✗ the test stopped — ${error.stack}`);
} finally {
  await env.stop();
  const { left, folder } = await far.stop();
  check("no test ssh process or key is left", left.length === 0 && !folder, JSON.stringify({ left, folder }));
}
process.exit(failed > 0 ? 1 : 0);
