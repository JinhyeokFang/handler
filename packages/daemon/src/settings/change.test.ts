import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { SettingsChange } from "@handler/shared";
import { applyChanges, planChanges } from "./change.js";
import { writeFiles } from "./files.js";
import { frontmatter } from "./frontmatter.js";
import { settingsMethods } from "./index.js";
import { readSnippets } from "./snippets.js";

const HOME = process.platform === "win32" ? "USERPROFILE" : "HOME";

const base = realpathSync(mkdtempSync(join(tmpdir(), "handler-settings-")));
const home = join(base, "home");
const cwd = join(base, "work");
const saved = { [HOME]: process.env[HOME], HANDLER_CONFIG_DIR: process.env.HANDLER_CONFIG_DIR };
process.env[HOME] = home;
process.env.HANDLER_CONFIG_DIR = join(base, "config");
assert.equal(homedir(), home);
mkdirSync(join(home, ".claude"), { recursive: true });
mkdirSync(cwd, { recursive: true });
after(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(base, { recursive: true, force: true });
});

const user = join(home, ".claude", "settings.json");
const setModel = (value: string): SettingsChange[] => [{ kind: "settings", scope: "user", ops: [{ op: "set", path: ["model"], value }] }];
const hashes = async (changes: SettingsChange[]) => Object.fromEntries((await planChanges(changes, cwd)).map((file) => [file.path, file.preview.hash]));
const failsWith = (pattern: RegExp) => (error: unknown) => pattern.test((error as Error).message);

test("saving settings keeps secrets, indentation and file mode, and the preview hides secrets", async () => {
  writeFileSync(user, '{\n    "env": {\n        "MY_TOKEN": "do-not-show"\n    },\n    "model": "opus"\n}\n');
  chmodSync(user, 0o600);
  const [plan] = await planChanges(setModel("sonnet"), cwd);
  assert.equal(`${plan!.preview.before}${plan!.preview.after}`.includes("do-not-show"), false);
  assert.equal(plan!.preview.reformats, false);
  await applyChanges(setModel("sonnet"), await hashes(setModel("sonnet")), cwd);
  assert.equal(readFileSync(user, "utf8"), '{\n    "env": {\n        "MY_TOKEN": "do-not-show"\n    },\n    "model": "sonnet"\n}\n');
  assert.equal(statSync(user).mode & 0o777, 0o600);
});

test("a file changed after the preview is left alone", async () => {
  writeFileSync(user, '{ "model": "opus" }\n');
  const expect = await hashes(setModel("sonnet"));
  writeFileSync(user, '{ "model": "haiku" }\n');
  await assert.rejects(applyChanges(setModel("sonnet"), expect, cwd), failsWith(/미리 본 뒤에 바뀌었습니다/));
  assert.equal(readFileSync(user, "utf8"), '{ "model": "haiku" }\n');
});

test("a broken settings file is never overwritten", async () => {
  writeFileSync(user, '{ "model": ');
  await assert.rejects(planChanges(setModel("sonnet"), cwd), failsWith(/고치지 않았습니다/));
  assert.equal(readFileSync(user, "utf8"), '{ "model": ');
  writeFileSync(user, "{}\n");
});

test("when one file cannot be written every file goes back", async () => {
  const first = join(cwd, "first.md");
  const blocked = join(cwd, "blocked.md");
  writeFileSync(first, "before\n");
  mkdirSync(join(blocked, "inside"), { recursive: true });
  await assert.rejects(
    writeFiles([
      { path: first, content: "after\n" },
      { path: blocked, content: "x\n" },
    ]),
  );
  assert.equal(readFileSync(first, "utf8"), "before\n");
  assert.equal(readdirSync(cwd).some((name) => name.includes(".handler-")), false);
});

test("a linked file is written where the link points", async () => {
  const real = join(base, "real.md");
  const link = join(cwd, "link.md");
  writeFileSync(real, "a\n");
  symlinkSync(real, link);
  await writeFiles([{ path: link, content: "b\n" }]);
  assert.equal(readFileSync(real, "utf8"), "b\n");
  assert.equal(realpathSync(link), real);
});

test("only settings, memory, rules, skills and snippets can be edited", async () => {
  const change = (path: string): SettingsChange[] => [{ kind: "file", path, content: "# 글\n", base: null }];
  for (const path of [join(home, ".claude", "CLAUDE.md"), join(home, ".claude", "rules", "a.md"), join(home, ".claude", "skills", "s", "SKILL.md"), join(cwd, ".claude", "agents", "a.md")]) assert.equal((await planChanges(change(path), cwd))[0]!.path, path);
  for (const path of [join(home, ".zshrc"), join(home, ".claude", "rules", "..", "..", "x.md"), join(home, ".claude", ".credentials.json"), join(home, ".claude", "settings.json"), join(base, "other.md")]) await assert.rejects(planChanges(change(path), cwd), failsWith(/고칠 수 있는 파일이 아닙니다/), path);
});

test("snippets are checked before they are saved", async () => {
  const path = join(base, "config", "snippets.json");
  const change = (snippets: unknown): SettingsChange[] => [{ kind: "file", path, content: JSON.stringify({ snippets }), base: null }];
  await assert.rejects(planChanges(change([{ name: "a b", text: "x" }]), cwd), failsWith(/공백/));
  await assert.rejects(
    planChanges(
      change([
        { name: "a", text: "x" },
        { name: "a", text: "y" },
      ]),
      cwd,
    ),
    failsWith(/두 번/),
  );
  assert.deepEqual(await readSnippets(), []);
  const good = change([{ name: "검토", text: "이 변경을 검토해" }]);
  await applyChanges(good, await hashes(good), cwd);
  assert.deepEqual(await readSnippets(), [{ name: "검토", text: "이 변경을 검토해" }]);
});

test("frontmatter reads quoted and multi line descriptions", () => {
  assert.deepEqual(frontmatter('---\nname: a\ndescription: >\n  first\n  second\nflag: "x: y"\n---\nbody\n'), { name: "a", description: "first second", flag: "x: y" });
  assert.deepEqual(frontmatter("no frontmatter"), {});
});

test("the overview lists skills with usage, hooks and trusted folders without secrets", async () => {
  const skill = join(home, ".claude", "skills", "demo");
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, "SKILL.md"), "---\nname: demo\ndescription: 시험 스킬\n---\n본문\n");
  writeFileSync(
    join(home, ".claude.json"),
    JSON.stringify({ skillUsage: { demo: { usageCount: 3, lastUsedAt: 1_700_000_000_000 } }, mcpServers: { local: { command: "node", env: { SECRET_KEY: "do-not-show" } } }, projects: { [cwd]: { hasTrustDialogAccepted: true, disabledMcpServers: ["local"] }, "/gone": { hasTrustDialogAccepted: true }, "/no": {} } }),
  );
  const methods = settingsMethods({ sessions: () => [], ended: () => false, claudeExecutable: () => null });
  const overview = (await methods["settings.overview"]!({ cwd }, undefined as never)) as unknown as { skills: { name: string; used_count: number | null; description: string | null }[]; trusted: { path: string; exists: boolean }[] };
  const demo = overview.skills.find((item) => item.name === "demo");
  assert.equal(demo?.used_count, 3);
  assert.equal(demo?.description, "시험 스킬");
  assert.deepEqual(overview.trusted.sort((a, b) => a.path.localeCompare(b.path)), [{ path: cwd, exists: true }, { path: "/gone", exists: false }].sort((a, b) => a.path.localeCompare(b.path)));
  assert.equal(JSON.stringify(overview).includes("do-not-show"), false);
  assert.equal(existsSync(join(cwd, ".claude")), false);
});
