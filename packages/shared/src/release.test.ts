import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DamagedDownload, download, fileFor, isNewer, newestRelease, NoReleases } from "./release.js";

const LIST = "https://example.com/releases";
const digest = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const release = (tag: string, more: object = {}) => ({ tag_name: tag, draft: false, prerelease: false, body: `notes ${tag}`, html_url: `https://example.com/${tag}`, assets: [{ name: `Handler-${tag.slice(1)}-mac-arm64.zip`, browser_download_url: `https://example.com/${tag}.zip`, size: 3, digest: digest("abc") }], ...more });
const answering = (status: number, body: unknown) => (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;

test("versions are ordered as semantic versions", () => {
  const order = ["0.9.9", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0", "1.0.1", "1.10.0"];
  for (const [index, version] of order.entries()) for (const [other, than] of order.entries()) assert.equal(isNewer(version, than), index > other, `${version} > ${than}`);
  assert.equal(isNewer("nightly", "1.0.0"), false);
});

test("the newest release of the chosen channel is found, and none is found when there is no repository", async () => {
  const list = [release("v0.2.0"), release("v0.4.0", { draft: true }), release("v0.3.0-rc.1", { prerelease: true }), release("not-a-version")];
  assert.equal((await newestRelease(LIST, "stable", "0.1.0", answering(200, list)))?.version, "0.2.0");
  assert.equal((await newestRelease(LIST, "preview", "0.1.0", answering(200, list)))?.version, "0.3.0-rc.1");
  assert.equal(await newestRelease(LIST, "stable", "0.2.0", answering(200, list)), null);
  await assert.rejects(newestRelease(LIST, "stable", "0.1.0", answering(404, {})), NoReleases);
  await assert.rejects(newestRelease(LIST, "stable", "0.1.0", answering(500, {})), /GitHub 500/);
  for (const odd of ["", "a/b", "http://example.com/releases", "file:///etc/hosts"]) await assert.rejects(newestRelease(odd, "stable", "0.1.0", (() => assert.fail(odd)) as unknown as typeof fetch), NoReleases);
});

test("a file without a checksum is never offered", async () => {
  const [bare] = [release("v0.2.0")];
  bare.assets[0]!.digest = "";
  const found = await newestRelease(LIST, "stable", "0.1.0", answering(200, [bare]));
  assert.equal(fileFor(found!, "app", "darwin", "arm64"), null);
  const good = await newestRelease(LIST, "stable", "0.1.0", answering(200, [release("v0.2.0")]));
  assert.equal(fileFor(good!, "app", "darwin", "arm64")?.name, "Handler-0.2.0-mac-arm64.zip");
  assert.equal(fileFor(good!, "app", "darwin", "x64"), null);
  const files = ["windows-x64.zip", "windows-x64.exe", "linux-arm64.AppImage", "linux-arm64.deb"].map((name) => ({ name: `Handler-0.2.0-${name}`, url: "", size: 1, sha256: "" }));
  assert.equal(fileFor({ ...good!, files }, "app", "win32", "x64")?.name, "Handler-0.2.0-windows-x64.zip");
  assert.equal(fileFor({ ...good!, files }, "app", "linux", "arm64")?.name, "Handler-0.2.0-linux-arm64.AppImage");
});

test("a download is kept only when its size and checksum match", async () => {
  const dir = mkdtempSync(join(tmpdir(), "handler-release-"));
  const path = join(dir, "a.zip");
  const file = { name: "a.zip", url: "https://example.com/a.zip", size: 3, sha256: digest("abc").slice(7) };
  try {
    await download(file, path, undefined, answering(200, "abc"));
    assert.equal(readFileSync(path, "utf8"), "abc");
    for (const body of ["abd", "ab", "abcd"]) {
      await assert.rejects(download(file, path, undefined, answering(200, body)), DamagedDownload);
      assert.equal(existsSync(path), false);
    }
    await assert.rejects(download(file, join(dir, "none", "a.zip"), undefined, answering(200, "abc")), { code: "ENOENT" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
