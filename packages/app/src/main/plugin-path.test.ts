import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { byteRange, pluginFile } from "./plugin-path.js";

function fixture() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "plugin-path-")));
  const root = join(base, "sample.one");
  mkdirSync(join(root, "lib"), { recursive: true });
  writeFileSync(join(root, "app.js"), "export function activate() {}\n");
  writeFileSync(join(root, "lib", "한글 이름.js"), "export {};\n");
  writeFileSync(join(root, ".secret.js"), "");
  writeFileSync(join(root, "run.py"), "");
  writeFileSync(join(base, "outside.js"), "");
  symlinkSync(join(base, "outside.js"), join(root, "linked.js"));
  symlinkSync(join(root, "app.js"), join(root, "inner.js"));
  return { root, plugins: [{ plugin_id: "sample.one", plugin_root: root, enabled: true }, { plugin_id: "sample.off", plugin_root: root, enabled: false }] };
}

const at = (id: string, path: string) => `handler-plugin://local/${id}/rev/${path}`;

test("only files inside an enabled plugin's folder are served", async () => {
  const { root, plugins } = fixture();
  assert.deepEqual(await pluginFile(at("sample.one", "app.js"), plugins), { path: join(root, "app.js"), type: "text/javascript; charset=utf-8" });
  assert.equal((await pluginFile(at("sample.one", `lib/${encodeURIComponent("한글 이름.js")}`), plugins))?.path, join(root, "lib", "한글 이름.js"));
  assert.equal((await pluginFile(at("sample.one", "inner.js"), plugins))?.path, join(root, "app.js"));
  assert.equal(await pluginFile(at("sample.off", "app.js"), plugins), null);
  assert.equal(await pluginFile(at("sample.none", "app.js"), plugins), null);
});

test("a part of a large file can be asked for", () => {
  assert.equal(byteRange(null, 100), null);
  assert.deepEqual(byteRange("bytes=10-19", 100), { start: 10, end: 19 });
  assert.deepEqual(byteRange("bytes=90-", 100), { start: 90, end: 99 });
  assert.deepEqual(byteRange("bytes=-5", 100), { start: 95, end: 99 });
  assert.deepEqual(byteRange("bytes=90-500", 100), { start: 90, end: 99 });
  assert.equal(byteRange("bytes=100-", 100), "bad");
  assert.equal(byteRange("bytes=-", 100), null);
});

test("paths outside the folder and hidden files are refused, and unknown types are plain bytes", async () => {
  const { plugins } = fixture();
  assert.equal((await pluginFile(at("sample.one", "run.py"), plugins))?.type, "application/octet-stream");
  for (const path of ["linked.js", ".secret.js", "lib", "", "none.js", "..%2Foutside.js", "lib%2F..%2F..%2Foutside.js", "%2e%2e%2foutside.js", "a%00.js"]) assert.equal(await pluginFile(at("sample.one", path), plugins), null, path);
  assert.equal(await pluginFile("handler-plugin://other/sample.one/rev/app.js", plugins), null);
  assert.equal(await pluginFile("https://local/sample.one/rev/app.js", plugins), null);
});
