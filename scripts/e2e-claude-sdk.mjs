import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startMockAnthropic } from "./mock-anthropic.mjs";
import { root, shotRoot, testEnv } from "./test-env.mjs";

if (existsSync(join(root, "node_modules", "@anthropic-ai"))) {
  console.log("Skipped: the Agent SDK is in node_modules. Run this in a separate clone after deleting node_modules/@anthropic-ai");
  process.exit(0);
}

const env = await testEnv("e2e-claude-sdk");
const { requestOnce } = env;
const mock = await startMockAnthropic();
let reachable = false;
const npm = createServer(async (request, response) => {
  if (!reachable) return void response.writeHead(503).end();
  const answer = await fetch(`https://registry.npmjs.org${request.url}`);
  response.writeHead(answer.status).end(Buffer.from(await answer.arrayBuffer()));
});
await new Promise((done) => npm.listen(0, "127.0.0.1", done));
Object.assign(process.env, { HANDLER_NPM_REGISTRY: `http://127.0.0.1:${npm.address().port}`, ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
const work = env.work("work");
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: { [work]: { hasTrustDialogAccepted: true } }, customApiKeyResponses: { approved: ["sk-mock"], rejected: [] } }));
const broken = process.argv[2] === "broken";
const entry = () => join(env.home, ".local", "share", "handler", "claude-agent-sdk", JSON.parse(readFileSync(join(root, "packages", "daemon", "package.json"), "utf8")).devDependencies["@anthropic-ai/claude-agent-sdk"], "sdk.mjs");
if (broken) {
  mkdirSync(dirname(entry()), { recursive: true });
  writeFileSync(entry(), "export const = ;");
}
const shots = join(shotRoot, broken ? "claude-sdk-broken" : "claude-sdk");
mkdirSync(shots, { recursive: true });

let failed = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"}: ${label}${!ok && detail ? ` — ${JSON.stringify(detail)}` : ""}`);
};
const until = async (read, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
    const value = await read();
    if (value) return value;
  }
  return null;
};

const app = await env.launch();
await app.evaluate(({ app: electronApp, BrowserWindow }) => {
  electronApp.setActivationPolicy("accessory");
  for (const window of BrowserWindow.getAllWindows()) window.blur();
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  await page.waitForSelector(".pane .xterm-screen", { timeout: 20_000 });
  const shell = (await requestOnce("session.snapshot")).snapshot.focused_pane_id;
  await requestOnce("pane.send_text", { pane_id: shell, text: "echo from-$((40+2))" });
  await requestOnce("pane.send_keys", { pane_id: shell, keys: ["Enter"] });
  check("a command runs in a terminal pane", !!(await until(async () => JSON.stringify(await requestOnce("pane.read", { pane_id: shell, source: "recent", lines: 50 })).includes("from-42"))));
  await page.screenshot({ path: join(shots, "terminal.png") });

  const { pane } = await requestOnce("agent.ui.open", { placement: "tab", cwd: work, focus: true });
  const box = page.locator(`.pane[data-pane-id="${pane.pane_id}"] .ag-exited`);
  await box.waitFor();
  check("the Claude pane shows the reason and a download button", (await box.textContent()).includes("Agent SDK") && (await box.locator("button", { hasText: "받기" }).count()) === 1, await box.textContent());
  await page.screenshot({ path: join(shots, "missing.png") });

  await box.locator("button", { hasText: "받기" }).click();
  if (broken) await until(async () => (await box.textContent()).includes("503"));
  await box.locator("button", { hasText: "다시 받기" }).waitFor();
  check("a failed download shows the reason and a button to try again", (await box.textContent()).includes("503"), await box.textContent());
  await page.screenshot({ path: join(shots, "failed.png") });

  reachable = true;
  await box.locator("button", { hasText: "다시 받기" }).click();
  const started = await until(async () => ["idle", "working"].includes((await requestOnce("agent.ui.history", { pane_id: pane.pane_id })).state.status), 60_000);
  check("after the download the conversation starts in the same pane", !!started && (await box.count()) === 0);
  check("the SDK is placed in its folder", existsSync(join(env.home, ".local", "share", "handler", "claude-agent-sdk")));
  await requestOnce("agent.ui.send", { pane_id: pane.pane_id, text: "안녕", images: [] });
  check("an answer arrives", !!(await until(async () => (await requestOnce("agent.ui.history", { pane_id: pane.pane_id })).messages.some(({ message }) => message.type === "assistant"), 60_000)));
  await page.screenshot({ path: join(shots, "ready.png") });
} catch (error) {
  check("ran to the end", false, String(error?.message ?? error).split("\n")[0]);
} finally {
  await env.stop();
  npm.close();
  mock.close();
}
process.exit(failed ? 1 : 0);
