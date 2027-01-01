import assert from "node:assert/strict";
import { test } from "node:test";

Object.assign(globalThis, { window: { handler: { home: "/Users/tester" } } });
const { alwaysAllow, reasonText } = await import("./consent.js");

const cwd = "/work/repo";

test("only approval reasons without meaning are hidden, and warnings are shown in full", () => {
  assert.equal(reasonText("This command requires approval"), null);
  assert.equal(reasonText("Path is outside allowed working directories"), "작업 폴더 밖에 있습니다");
  for (const reason of ["Could not parse command for security analysis. This requires approval.", "sed command requires approval (contains potentially dangerous operations)", "Your organization requires approval for this tool"]) assert.equal(reasonText(reason), reason);
});

test("a permission that doesn't fit on the button isn't sent", () => {
  const rule = { type: "addRules", behavior: "allow", destination: "localSettings", rules: [{ toolName: "Bash", ruleContent: "npm test:*" }] };
  const bypass = { type: "setMode", mode: "bypassPermissions", destination: "session" };
  assert.deepEqual(alwaysAllow([rule, bypass], cwd), { label: "허용하고 다음부터 묻지 않기: 이 폴더에서 「npm test」로 시작하는 모든 명령", updates: [rule], acceptsEdits: false });
  assert.equal(alwaysAllow([bypass], cwd), null);
});

test("adding a folder says that it allows both reading and editing", () => {
  const edits = { type: "setMode", mode: "acceptEdits", destination: "session" };
  const folder = { type: "addDirectories", directories: ["/other"], destination: "session" };
  assert.equal(alwaysAllow([edits], cwd)?.label, "이 세션에서는 파일 수정을 모두 허용");
  assert.deepEqual(alwaysAllow([edits, folder], cwd), { label: "허용하고 다음부터 묻지 않기: 이 세션에서 모든 파일 수정, 이 세션에서 /other 폴더 읽기·수정", updates: [edits, folder], acceptsEdits: true });
  const read = { type: "addRules", behavior: "allow", destination: "session", rules: [{ toolName: "Read", ruleContent: "//other/**" }] };
  assert.equal(alwaysAllow([read], cwd)?.label, "허용하고 다음부터 묻지 않기: 이 세션에서 /other 폴더 읽기");
});

test("how far a permission reaches and the arguments that may follow are written out", () => {
  const rule = (destination: string, toolName: string, ruleContent?: string) => ({ type: "addRules", behavior: "allow", destination, rules: [{ toolName, ruleContent }] });
  const label = (item: Record<string, unknown>) => alwaysAllow([item], cwd)?.label.replace("허용하고 다음부터 묻지 않기: ", "");
  assert.equal(label(rule("localSettings", "Bash", "npm test")), "이 폴더에서 「npm test」 명령");
  assert.equal(label(rule("userSettings", "Bash", "git push *")), "모든 폴더에서 「git push」로 시작하는 모든 명령");
  assert.equal(label(rule("projectSettings", "WebFetch", "domain:example.com")), "이 프로젝트를 쓰는 모두에게 WebFetch(domain:example.com)");
  assert.equal(label(rule("localSettings", "Bash")), "이 폴더에서 Bash 전부");
  assert.equal(alwaysAllow([rule("somewhere", "Bash", "ls")], cwd), null);
  assert.equal(alwaysAllow([{ type: "setMode", mode: "acceptEdits", destination: "userSettings" }], cwd), null);
});
