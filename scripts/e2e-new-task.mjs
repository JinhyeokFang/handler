import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { shotRoot, testEnv } from "./test-env.mjs";

const env = await testEnv("dev-clone-task");
const cwd = realpathSync(env.work("work"));
const repo = realpathSync(env.work("repo"));
const trees = env.work("trees");
const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args]);
git("init", "-q", "-b", "main");
writeFileSync(join(repo, "a.txt"), "a\n");
git("add", "a.txt");
git("commit", "-qm", "init");
writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, projects: Object.fromEntries([cwd, repo, realpathSync(trees)].map((path) => [path, { hasTrustDialogAccepted: true }])) }));
writeFileSync(join(env.configDir, "config.toml"), `onboarding = false\n\n[worktrees]\ndirectory = "${trees}"\n`);
const { startMockAnthropic } = await import("./mock-anthropic.mjs");
const mock = await startMockAnthropic();
Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", GIT_CEILING_DIRECTORIES: env.configDir });
const shots = shotRoot;
mkdirSync(shots, { recursive: true });

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};
const until = async (label, test, ms = 30000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const value = await test();
    if (value) return value;
  }
  throw new Error(`timed out: ${label}`);
};
const agents = async () => (await env.requestOnce("pane.list", {})).panes.filter((p) => p.kind === "agent");
const seen = (marker) => mock.requests.some((r) => r.main && r.tail.some((t) => t.includes(marker)));

const app = await env.launch();
try {
  const page = await app.firstWindow();
  page.on("pageerror", (error) => check("window errors", false, error.message));
  await page.waitForSelector("#panes", { timeout: 20000 });
  await env.requestOnce("workspace.create", { cwd, label: "시험 팀", focus: true });
  await env.requestOnce("tab.create", { cwd: repo, focus: false });
  await page.waitForSelector(".pane.focused .xterm-screen");
  await page.waitForTimeout(1500);
  const openDialog = async () => {
    await page.keyboard.press("Control+b");
    await page.keyboard.press("c");
    await page.waitForSelector(".launcher");
    await page.keyboard.press("n");
    await page.waitForSelector(".task-folder.selected");
  };
  await openDialog();
  check("the current folder is chosen", (await page.getAttribute(".task-folder.selected", "title")) === cwd);
  check("worktree can't be turned on outside a git repository", await page.isDisabled(".task-worktree input"));
  await page.keyboard.type("새 작업 t1");
  for (const scheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: scheme });
    await sleep(300);
    await page.screenshot({ path: join(shots, `handler-dev-clone-task-${scheme}.png`) });
  }
  await page.keyboard.press("Enter");
  await until("the first instruction reaches the model", async () => seen("새 작업 t1"));
  check("it opens in the chosen folder", (await agents()).some((p) => p.cwd === cwd));

  await openDialog();
  await page.keyboard.type("트리 작업 t2");
  await page.fill('.task-search input', repo);
  await until("the repository is chosen", async () => (await page.getAttribute(".task-folder.selected", "title").catch(() => null)) === repo);
  await page.check(".task-worktree input");
  await page.fill(".task-branch", "task/t2");
  await page.screenshot({ path: join(shots, "handler-dev-clone-task-worktree.png") });
  await page.keyboard.press("Enter");
  await until("the first instruction reaches the model in a worktree", async () => seen("트리 작업 t2"));
  const tree = join(realpathSync(trees), "repo", "task-t2");
  check("worktree folder and pane", existsSync(join(tree, "a.txt")) && (await agents()).some((p) => realpathSync(p.cwd) === tree));
} catch (error) {
  check("ran to the end", false, error.message);
} finally {
  await env.stop();
  mock.close();
}
console.log(failed === 0 ? "all passed" : `failed ${failed}`);
process.exit(failed === 0 ? 0 : 1);
