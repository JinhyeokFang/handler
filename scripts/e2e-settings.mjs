import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { shotRoot, testEnv } from "./test-env.mjs";

const env = await testEnv("dev-settings-e2e");
const { home, configDir, requestOnce } = env;
if (await requestOnce("ping").then(() => true, () => false)) throw new Error("a daemon already uses the test socket");
const shotDir = shotRoot;
const work = env.work("work");
const claude = join(home, ".claude");
const write = (path, content) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`);
};
const SECRET = "do-not-show-this-1";
const userPath = join(claude, "settings.json");
const projectPath = join(work, ".claude", "settings.json");
const configPath = join(configDir, "config.toml");
const plugin = join(claude, "plugins", "cache", "market", "helper", "1.0.0");

write(userPath, {
  env: { MY_API_TOKEN: SECRET },
  model: "opus",
  permissions: { allow: ["Bash(ls *)"], deny: ["Read(./.env)"] },
  hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo first" }, { type: "command", command: "echo second" }] }] },
  enabledPlugins: { "helper@market": true },
});
chmodSync(userPath, 0o600);
write(join(claude, "CLAUDE.md"), "# 내 지침\n\n짧게 답한다.\n");
write(join(claude, "rules", "work.md"), "# 작업 규칙\n");
write(join(claude, "skills", "demo", "SKILL.md"), "---\nname: demo\ndescription: 시험 스킬\n---\n\n본문 한 줄\n");
write(join(claude, "skills", "other", "SKILL.md"), "---\nname: other\ndescription: 다른 스킬\n---\n");
write(join(claude, "plugins", "installed_plugins.json"), { version: 2, plugins: { "helper@market": [{ scope: "user", installPath: plugin, version: "1.0.0" }] } });
write(join(plugin, ".claude-plugin", "plugin.json"), { name: "helper", description: "시험 플러그인" });
write(join(plugin, "hooks", "hooks.json"), { hooks: { Stop: [{ hooks: [{ type: "command", command: "echo plugin" }] }] } });
write(join(home, ".claude.json"), {
  skillUsage: { demo: { usageCount: 4, lastUsedAt: Date.now() - 3600_000 } },
  mcpServers: { files: { command: "node", args: ["server.js"], env: { SERVER_TOKEN: SECRET } } },
  projects: { [work]: { hasTrustDialogAccepted: true } },
});
write(configPath, "# 내 설정\nonboarding = false\n\n[ui]\nfont_size = 14 # 크게\n\n[folders]\nscreenshots = \"~/screenshots\"\n");
const oldShot = join(home, "screenshots", "old.png");
write(oldShot, "x".repeat(2048));
utimesSync(oldShot, new Date(Date.now() - 40 * 86_400_000), new Date(Date.now() - 40 * 86_400_000));

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};
const json = (path) => JSON.parse(readFileSync(path, "utf8"));

const app = await env.launch({ colorScheme: null });
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.waitForSelector(".sidebar-dashboard", { timeout: 30_000 });
  await requestOnce("workspace.create", { label: "시험", focus: true, cwd: work });
  await sleep(1500);
  await app.evaluate(({ dialog }) => {
    globalThis.__asked = [];
    globalThis.__answer = 0;
    dialog.showMessageBox = async (...args) => {
      const options = args.at(-1);
      globalThis.__asked.push(options.message);
      return { response: globalThis.__answer, checkboxChecked: false };
    };
  });
  const answer = (value) => app.evaluate((_, next) => (globalThis.__answer = next), value);
  const asked = () => app.evaluate(() => globalThis.__asked.length);
  const openMenu = () =>
    app.evaluate(({ Menu, BrowserWindow }) => {
      const item = Menu.getApplicationMenu().items.flatMap((entry) => entry.submenu?.items ?? []).find((entry) => entry.label === "설정…");
      item.click(undefined, BrowserWindow.getAllWindows()[0]);
    });
  const nav = async (id) => {
    await page.locator(`.settings-tab[data-page="${id}"]`).click();
    await sleep(500);
  };
  const body = () => page.locator(".st-body").innerText();
  const shot = (name) => page.screenshot({ path: join(shotDir, `handler-settings-${name}.png`) });
  const review = async () => {
    await page.locator(".st-footer button", { hasText: "변경 내용 보기" }).click();
    await page.waitForSelector(".st-diff", { timeout: 5000 });
  };
  const save = async () => {
    await page.locator(".st-footer button", { hasText: /^저장$/ }).click();
    await page.waitForFunction(() => document.querySelector(".st-message")?.textContent.includes("저장했습니다"), null, { timeout: 8000 });
  };
  const control = (label) => page.locator(`.st-body [aria-label="${label}"]`);

  await openMenu();
  await page.waitForSelector(".settings-panel");
  await page.waitForSelector(".st-field", { timeout: 8000 });
  check("opened from the menu", true);
  const folders = page.locator('.st-folder [aria-label="폴더"]');
  if ((await folders.inputValue()) !== work) {
    await folders.selectOption("\u0000other");
    await page.locator(".prompt-dialog input").fill(work);
    await page.keyboard.press("Enter");
    await sleep(600);
  }
  check("folder chosen", (await folders.inputValue()) === work, await folders.inputValue());

  for (const id of ["claude", "permissions", "hooks", "skills", "mcp", "plugins", "docs", "snippets", "usage", "handler", "keys", "records", "storage", "config"]) {
    await nav(id);
    const overflow = await page.evaluate(() => {
      const box = document.querySelector(".st-body");
      return box.scrollWidth - box.clientWidth;
    });
    const text = await body();
    check(`${id} page`, text.length > 10 && overflow <= 0 && !text.includes(SECRET), `글 ${text.length}자, 가로 넘침 ${overflow}px`);
    await shot(id);
  }

  await nav("claude");
  await control("설정 검색").click();
  await page.keyboard.type("effort");
  await sleep(200);
  check("the search box keeps the focus", (await control("설정 검색").inputValue()) === "effort" && (await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))) === "설정 검색");
  await control("effort").last().selectOption("high");
  await sleep(200);
  check("the file stays the same before saving", json(userPath).effortLevel === undefined);
  await review();
  const preview = await body();
  check("the lines to change show", preview.includes('"effortLevel": "high"') && preview.includes(".claude/settings.json"));
  check("no secrets in the text to change", !preview.includes(SECRET));
  await shot("diff");
  await save();
  check("saved", json(userPath).effortLevel === "high");
  check("secrets and file permissions stay", json(userPath).env.MY_API_TOKEN === SECRET && (statSync(userPath).mode & 0o777) === 0o600);

  await nav("hooks");
  await page.locator(".st-row", { hasText: "echo first" }).hover();
  await page.locator(".st-row", { hasText: "echo first" }).getByRole("button", { name: "삭제" }).click();
  await page.getByRole("button", { name: "훅 추가" }).click();
  await control("명령").fill("echo added");
  await control("저장할 곳").selectOption("project");
  await page.locator(".st-body button", { hasText: /^추가$/ }).click();
  await sleep(200);
  check("plugin hooks show too", (await body()).includes("echo plugin"));
  await review();
  await save();
  check("only one hook is deleted", JSON.stringify(json(userPath).hooks) === JSON.stringify({ PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo second" }] }] }), JSON.stringify(json(userPath).hooks));
  check("a new hook goes to the chosen file", json(projectPath).hooks?.PreToolUse?.[0]?.hooks?.[0]?.command === "echo added");
  await control("훅 켜기").click();
  await review();
  await save();
  check("all hooks off", json(userPath).disableAllHooks === true);

  await nav("skills");
  check("the number of uses shows", (await page.locator(".st-row", { hasText: "/demo" }).innerText()).includes("4번"));
  await control("demo 켜고 끄기").selectOption("off");
  await page.locator(".st-row", { hasText: "/other" }).locator("button.st-row-main").click();
  await page.waitForSelector(".st-textarea.tall");
  const editor = page.locator(".st-textarea.tall");
  await editor.fill(`${await editor.inputValue()}\n더한 줄\n`);
  await review();
  await save();
  check("skill off", json(userPath).skillOverrides?.demo === "off");
  check("skill text edited", readFileSync(join(claude, "skills", "other", "SKILL.md"), "utf8").includes("더한 줄"));

  await nav("permissions");
  await control("추가할 규칙").fill("Bash(git status)");
  await page.locator(".st-add button", { hasText: "추가" }).first().click();
  await review();
  await save();
  check("allow rule added", JSON.stringify(json(userPath).permissions.allow) === JSON.stringify(["Bash(ls *)", "Bash(git status)"]));

  await nav("plugins");
  await control("helper@market 켜고 끄기").click();
  await review();
  await save();
  check("plugin off", json(userPath).enabledPlugins["helper@market"] === false);

  await nav("docs");
  await page.locator(".st-row", { hasText: ".claude/CLAUDE.md" }).first().locator("button.st-row-main").click();
  await page.waitForSelector(".st-textarea.tall");
  await page.locator(".st-textarea.tall").fill("# 내 지침\n\n짧고 정확하게 답한다.\n");
  await review();
  writeFileSync(join(claude, "CLAUDE.md"), "# 다른 곳에서 바꿈\n");
  await page.locator(".st-footer button", { hasText: /^저장$/ }).click();
  await page.waitForSelector(".st-message.bad", { timeout: 5000 });
  check("a file changed elsewhere isn't overwritten", readFileSync(join(claude, "CLAUDE.md"), "utf8") === "# 다른 곳에서 바꿈\n", await page.locator(".st-message").innerText());
  await page.locator(".st-footer button", { hasText: "모두 되돌리기" }).click();
  await sleep(400);
  check("undo all", (await page.locator(".st-count").count()) === 0);

  await nav("snippets");
  await page.getByRole("button", { name: "지시 추가" }).click();
  await control("이름").click();
  await page.keyboard.insertText("검토");
  await control("보낼 내용").click();
  await sleep(300);
  check("the focus stays when the text box is clicked after the name", (await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))) === "보낼 내용");
  await page.keyboard.insertText("이 변경을 검토해");
  await page.locator(".st-header h2").click();
  await sleep(300);
  await review();
  await save();
  check("snippets", (await requestOnce("settings.snippets")).snippets?.[0]?.name === "검토");

  await nav("handler");
  await control("터미널 글자 크기").fill("16");
  await page.keyboard.press("Enter");
  await control("선택하지 않은 칸 흐리게").click();
  await sleep(200);
  await review();
  await save();
  const config = readFileSync(configPath, "utf8");
  check("handler settings change and keep their comments", config.includes("font_size = 16 # 크게") && config.includes("dim_inactive_panes = ") && config.startsWith("# 내 설정"), config.replaceAll("\n", " ⏎ "));

  await nav("keys");
  await control("단축키 검색").fill("대시보드");
  await sleep(200);
  await page.locator(".st-field").first().getByRole("button", { name: "추가" }).click();
  await page.keyboard.press("Meta+Shift+9");
  await sleep(300);
  check("the pressed key is written", (await page.locator(".st-field").first().innerText()).includes("⇧⌘9"), await page.locator(".st-field").first().innerText());
  await review();
  await save();
  check("shortcut saved", /dashboard = /.test(readFileSync(configPath, "utf8")));

  await nav("config");
  const area = page.locator(".st-textarea.tall");
  await area.fill(`${await area.inputValue()}\n[ui.sound]\nenabled = "아니오"\n`);
  await page.locator(".st-header h2").click();
  await page.locator(".st-footer button", { hasText: "변경 내용 보기" }).click();
  await page.waitForSelector(".st-message.bad", { timeout: 5000 });
  check("a wrong config.toml isn't saved", !readFileSync(configPath, "utf8").includes("아니오"), await page.locator(".st-message").innerText());
  await answer(1);
  const before = await asked();
  await page.keyboard.press("Escape");
  await sleep(400);
  check("it asks before closing with unsaved changes", (await asked()) === before + 1 && (await page.locator(".settings-panel").count()) === 1);
  await answer(0);
  await page.keyboard.press("Escape");
  await sleep(400);
  check("discard and close", (await page.locator(".settings-panel").count()) === 0);

  await openMenu();
  await page.waitForSelector(".st-body > *");
  await nav("storage");
  await page.waitForFunction(() => document.querySelector(".st-body")?.textContent.includes("스크린샷과 녹화"), null, { timeout: 8000 });
  await answer(1);
  await page.locator(".st-card", { hasText: "스크린샷과 녹화" }).getByRole("button").click();
  await sleep(300);
  check("it asks before moving to the trash, and canceling keeps the file", existsSync(oldShot));

  await nav("handler");
  check("there is no light or dark choice (dark only)", (await page.locator('.st-seg[aria-label="밝기"]').count()) === 0 && (await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)) === "dark");
  for (const id of ["claude", "hooks", "skills", "keys", "usage"]) {
    await nav(id);
    await shot(`dark-${id}`);
  }
  await page.keyboard.press("Escape");
  await sleep(300);
  check("no window errors", errors.length === 0, errors.slice(0, 3).join(" | "));
} finally {
  await env.stop();
}
console.log(failed === 0 ? "result: all ok" : `result: ${failed} FAIL`);
process.exitCode = failed === 0 ? 0 : 1;
