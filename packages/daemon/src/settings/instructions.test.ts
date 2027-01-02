import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isEditable, listDocs, listNestedDocs, memoryFiles } from "./files.js";
import { importsIn } from "./instructions.js";
import { options, setOptions } from "../options.js";

const HOME = process.platform === "win32" ? "USERPROFILE" : "HOME";

const base = realpathSync(mkdtempSync(join(tmpdir(), "handler-instructions-")));
const home = join(base, "home");
const repo = join(home, "work", "repo");
const cwd = join(repo, "app");
const saved = process.env[HOME];
process.env[HOME] = home;
assert.equal(homedir(), home);
after(() => {
  if (saved === undefined) delete process.env[HOME];
  else process.env[HOME] = saved;
  rmSync(base, { recursive: true, force: true });
});

function put(path: string, text = "글\n"): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

test("imports skip code, comments and plain mentions", () => {
  const text = [
    "@a.md 와 @docs/my\\ notes.md 그리고 (@no.md)",
    "`@code.md` ``@code2.md`` someone@mail.md",
    "```sh",
    "@fence.md",
    "```",
    "<!-- @comment.md -->",
    "~~~~",
    "```",
    "@tilde.md",
    "~~~~",
    "- @~/shared.md",
    "문장 안의 ```mermaid 는 그대로 두고 @after.md",
    "@part.md#section @/abs/x.md @/net/host/x.md",
  ].join("\n");
  assert.deepEqual(importsIn(text, "/repo/CLAUDE.md"), ["/repo/a.md", "/repo/docs/my notes.md", join(home, "shared.md"), "/repo/after.md", "/repo/part.md", "/abs/x.md"]);
});

test("the list follows parents, imports, nested folders and rule folders", async () => {
  mkdirSync(join(repo, ".git"), { recursive: true });
  put(join(home, ".claude", "CLAUDE.md"), "@extra.md\n");
  put(join(home, ".claude", "extra.md"));
  put(join(home, ".claude", "rules", "deep", "one.md"));
  put(join(home, "work", "CLAUDE.md"));
  put(join(repo, "CLAUDE.local.md"));
  put(join(repo, ".claude", "rules", "team.md"));
  put(join(cwd, "CLAUDE.md"), "@l1.md @data.json @missing.md\n");
  put(join(cwd, "AGENTS.md"));
  put(join(cwd, "data.json"), "{}");
  put(join(cwd, "l1.md"), "@l2.md @CLAUDE.md\n");
  put(join(cwd, "l2.md"), "@l3.md\n");
  put(join(cwd, "l3.md"), "@l4.md\n");
  put(join(cwd, "l4.md"), "@l5.md\n");
  put(join(cwd, "l5.md"));
  put(join(cwd, "secret.txt"));
  symlinkSync(join(cwd, "secret.txt"), join(cwd, "link.md"));
  put(join(cwd, "src", "CLAUDE.md"), "@../link.md\n");
  put(join(cwd, "src", ".claude", "rules", "x.md"));
  put(join(cwd, "node_modules", "pkg", "CLAUDE.md"));
  put(join(cwd, ".claude", "worktrees", "w", "CLAUDE.md"));
  put(join(cwd, "other.md"));
  put(join(home, ".claude", "settings.json"), JSON.stringify({ claudeMdExcludes: ["**/work/CLAUDE.md"] }));

  const { docs: nested, partial } = await listNestedDocs(cwd);
  const docs = [...(await listDocs(cwd)), ...nested];
  const of = (group: string) => docs.filter((doc) => doc.group === group).map((doc) => doc.path.slice(home.length + 1));
  assert.equal(partial, false);
  assert.deepEqual(of("rules"), [".claude/rules/deep/one.md"]);
  assert.deepEqual(of("parent"), ["work/CLAUDE.md", "work/repo/CLAUDE.local.md", "work/repo/.claude/rules/team.md"]);
  assert.deepEqual(of("project"), ["work/repo/app/CLAUDE.md"]);
  assert.deepEqual(of("import"), [".claude/extra.md", "work/repo/app/l1.md", "work/repo/app/data.json", "work/repo/app/l2.md", "work/repo/app/l3.md", "work/repo/app/l4.md"]);
  assert.deepEqual(of("nested"), ["work/repo/app/src/.claude/rules/x.md", "work/repo/app/src/CLAUDE.md", "work/repo/app/link.md"]);
  assert.deepEqual(of("auto"), [`.claude/projects/${repo.replace(/[^A-Za-z0-9]/g, "-")}/memory/MEMORY.md`]);
  assert.deepEqual(docs.filter((doc) => doc.excluded).map((doc) => doc.path), [join(home, "work", "CLAUDE.md")]);
  assert.equal(docs.find((doc) => doc.path === join(cwd, "l2.md"))?.imported_by, join(cwd, "l1.md"));
  assert.equal((await memoryFiles(cwd)).some((file) => file.scope === "nested"), false);

  for (const path of [join(cwd, "l4.md"), join(home, "work", "CLAUDE.md"), join(cwd, "src", "CLAUDE.md"), join(home, ".claude", "extra.md")]) assert.equal(await isEditable(path, cwd), true, path);
  for (const path of [join(cwd, "l5.md"), join(cwd, "other.md"), join(cwd, "data.json"), join(cwd, "link.md"), join(cwd, "missing.md"), join(cwd, "node_modules", "pkg", "CLAUDE.md")]) assert.equal(await isEditable(path, cwd), false, path);
});

test("AGENTS.md is listed only when no CLAUDE.md applies", async () => {
  const alone = join(base, "alone");
  put(join(alone, "AGENTS.md"));
  assert.equal((await memoryFiles(alone)).find((file) => file.path === join(alone, "AGENTS.md"))?.scope, "project");
  put(join(alone, "CLAUDE.md"));
  assert.equal((await memoryFiles(alone)).some((file) => file.path.endsWith("AGENTS.md")), false);
});

test("files in the rule folders of the settings are listed and can be edited", async () => {
  const before = options();
  const mine = put(join(home, "notes", "deep", "when-testing.md"), "---\ndescription: 시험할 때\n---\n");
  put(join(home, "notes", "table.json"), "{}");
  const beside = put(join(home, "notes-old", "a.md"));
  assert.equal(await isEditable(mine, cwd), false);
  setOptions({ ...before, folders: { ...before.folders, rules: ["~/notes", "~/missing"] } });
  try {
    assert.deepEqual((await listDocs(cwd)).filter(({ group }) => group === "folders"), [{ group: "folders", path: mine, exists: true, writable: true, description: null, imported_by: null, excluded: false }]);
    assert.equal((await memoryFiles(cwd)).some(({ path }) => path === mine), false);
    assert.equal(await isEditable(mine, cwd), true);
    for (const path of [beside, join(home, "notes", "table.json"), join(home, "notes", "..", "notes-old", "a.md")]) assert.equal(await isEditable(path, cwd), false, path);
  } finally {
    setOptions(before);
  }
});
