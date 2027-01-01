import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { farMachine } from "./far-machine.mjs";
import { startMockAnthropic } from "./mock-anthropic.mjs";
import { shotRoot, testEnv } from "./test-env.mjs";

const claude = process.env.PATH.split(":").map((dir) => join(dir, "claude")).find((path) => existsSync(path));
if (!claude) throw new Error("claude is not on the PATH");
const shots = process.argv.find((arg) => arg.startsWith("--shots="))?.slice("--shots=".length) ?? shotRoot;
mkdirSync(shots, { recursive: true });
const env = await testEnv("e2e-far-claude");
const mock = await startMockAnthropic();
const far = farMachine("homebox", { env: { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" }, tools: { claude } });
const PLACE = "0123abcd";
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
  writeFileSync(join(env.configDir, "endpoints.json"), JSON.stringify({ version: 1, ssh: [{ id: `${PLACE}${"0".repeat(24)}`, label: "집 서버", target: "homebox", session: "default", enabled: true }], selected_profile: null }));
  writeFileSync(join(far.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [far.work]: { hasTrustDialogAccepted: true } } }));
  writeFileSync(join(far.work, "note.md"), "# 먼 컴퓨터의 글\n\n상대 컴퓨터에만 있는 글입니다.\n");
  writeFileSync(join(far.work, "dot.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
  mkdirSync(join(far.home, ".claude", "projects"), { recursive: true });
  await far.serve();
  far.run(["workspace", "create", "--label", "먼 팀", "--cwd", far.work]);
  const app = await env.launch();
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
  const shot = (name) => page.screenshot({ path: join(shots, `far-claude-${name}.png`) });
  const ask = (method, params) => page.evaluate(([name, given]) => window.handler.request(name, given), [method, params]);
  const team = page.locator(`.workspace-item[data-workspace-id^="${PLACE}~"]`).first();
  await until(() => team.innerText(), (got) => got?.includes("먼 팀"));
  await team.click();

  const cwd = `/집-서버:${far.work}`;
  const opened = await ask("agent.ui.open", { placement: "tab", cwd, focus: true, model: "haiku", permission_mode: "acceptEdits" });
  const pane = opened.pane.pane_id;
  check("a Claude conversation opens on the other computer", pane.startsWith(`${PLACE}~`), pane);
  const root = `.pane-agent[data-pane-id="${pane}"]`;
  const status = async () => (await ask("agent.ui.history", { pane_id: pane })).state.status;
  await until(status, (got) => got === "idle", 40_000);
  const say = async (text) => {
    const before = mock.requests.filter((request) => request.main).length;
    await page.click(`${root} .ag-input`);
    await page.keyboard.type(text);
    await page.keyboard.press("Enter");
    await until(async () => mock.requests.filter((request) => request.main).length, (count) => count > before);
    await until(status, (got) => got === "idle", 40_000);
  };
  await say("Bash 도구로 pwd 를 실행해");
  const talk = await until(() => page.locator(root).innerText(), (got) => got.includes("pwd"));
  const results = mock.requests.flatMap((request) => request.tail).join("\n");
  check("the conversation runs in the other computer's folder", results.includes(far.work.slice(-20)) && talk.includes("Bash 도구로"), `${results.slice(-300)}\n${talk.slice(-300)}`);
  await say("`note.md` 와 `dot.png` 이라고 '`note.md` 와 `dot.png`' 만 말해");
  const link = page.locator(`${root} .ag-answer a, ${root} a`, { hasText: "note.md" }).last();
  await link.waitFor();
  await shot("1-talk");
  await link.click();
  const viewed = await until(() => page.locator("body").innerText(), (got) => got.includes("상대 컴퓨터에만 있는 글입니다"));
  check("clicking a file the conversation wrote opens the other computer's text", viewed.includes("상대 컴퓨터에만 있는 글입니다"));
  await shot("2-file");
  await page.keyboard.press("Escape");
  const picture = await page.evaluate((path) => window.handler.readFileData(path), `${cwd}/dot.png`);
  check("a picture on the other computer is read", picture?.media_type === "image/png" && Buffer.from(picture.data, "base64").equals(readFileSync(join(far.work, "dot.png"))));
  const kept = join(env.work("sent"), "보낼 글.txt");
  writeFileSync(kept, "이 맥의 글");
  const [sent] = await page.evaluate(([id, path]) => window.handler.sendFiles(id, [path]), [pane, kept]);
  check("a file on this Mac is sent to the other computer", sent.startsWith("/집-서버:/") && readFileSync(sent.slice("/집-서버:".length), "utf8") === "이 맥의 글", sent);
  const git = await page.evaluate((path) => window.handler.runStatus("pwd", 5, { workspace_id: null, tab_id: null, pane_id: path.pane, pane_cwd: path.cwd }), { pane, cwd });
  check("the status line command runs on the other computer", git?.endsWith(far.work.slice(-20)), git);

  await page.locator('[data-key="dashboard"]').click();
  const board = await until(() => page.locator("#dash-view").innerText(), (got) => got.includes("먼 팀 · 집 서버"));
  check("the dashboard shows it with the computer's name", board.includes("먼 팀 · 집 서버"), board);
  await shot("3-dashboard");
  await page.locator('[data-key="dashboard"]').click();
  await page.locator(".sidebar-search").click();
  const find = async () => {
    await page.locator(".search-panel input.text-field").fill("");
    await page.locator(".search-panel input.text-field").fill("도구로");
    await sleep(1500);
    return page.locator("body").innerText();
  };
  const found = await until(find, (got) => got.includes("집-서버:/"), 60_000);
  check("search finds conversations on the other computer too", found.includes("집-서버:/"), JSON.stringify(await ask("ext.conversation.search", { query: "도구로", limit: 40, hits: 1 })));
  await shot("4-search");
  await page.keyboard.press("Escape");

  far.cut();
  await until(() => page.locator(".machine-item").innerText(), (got) => got.includes("다시"));
  far.mend();
  await until(() => page.locator(".machine-item").innerText(), (got) => !got.includes("다시"), 60_000);
  await team.click();
  await page.locator(`.tab-item[data-tab-id="${opened.pane.tab_id}"]`).click();
  await until(status, (got) => got === "idle");
  await say("숫자 7 만 답해");
  const after = await until(() => page.locator(root).innerText(), (got) => /숫자 7 만 답해[\s\S]*\b7\b/.test(got));
  check("the same conversation continues after a lost connection", after.includes("Bash 도구로") && /숫자 7 만 답해[\s\S]*\b7\b/.test(after), after.slice(-300));
  await shot("5-back");
  check("no errors in the window", errors.length === 0, errors.join(" | "));
} catch (error) {
  failed += 1;
  console.log(`✗ the test stopped — ${error.stack}`);
} finally {
  await env.stop();
  const { left, folder } = await far.stop();
  check("no test ssh process or key is left", left.length === 0 && !folder, JSON.stringify({ left, folder }));
}
process.exit(failed > 0 ? 1 : 0);
