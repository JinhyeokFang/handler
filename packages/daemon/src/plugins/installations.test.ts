import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.HANDLER_CONFIG_DIR = mkdtempSync(join(tmpdir(), "handler-installations-"));
const { cleanInstallations, createInstallation, holdInstallation } = await import("./installations.js");

function installation(id: string): { folder: string; root: string } {
  const folder = createInstallation(id);
  const root = join(folder, "checkout");
  mkdirSync(root);
  return { folder, root };
}

function forgetInstaller(folder: string): void {
  rmSync(join(folder, `.in-use-${process.pid}`));
}

test("an installation stays while the process that made it runs", async () => {
  const { folder } = installation("example.building");
  await cleanInstallations();
  assert.ok(existsSync(folder));
  forgetInstaller(folder);
  assert.equal((await cleanInstallations()).length, 1);
  assert.ok(!existsSync(folder));
});

test("an installation stays while a shell command that hides its environment runs from it", async () => {
  const { folder, root } = installation("example.running");
  writeFileSync(join(root, "loop.sh"), "sleep 30\n:\n");
  const child = spawn("sh", ["loop.sh"], { cwd: root, env: { ...process.env, HERDR_PLUGIN_ROOT: root }, stdio: "ignore", detached: true });
  holdInstallation(root, child.pid!);
  forgetInstaller(folder);
  await cleanInstallations();
  assert.ok(existsSync(root));
  process.kill(-child.pid!, "SIGKILL");
  await once(child, "exit");
  await cleanInstallations();
  assert.ok(!existsSync(folder));
});

test("a folder outside the managed installations gets no marker", () => {
  const own = mkdtempSync(join(tmpdir(), "handler-own-"));
  holdInstallation(own, process.pid);
  assert.deepEqual(readdirSync(own), []);
});

test("an installation stays while a command left in the background still works in it", async () => {
  const { folder, root } = installation("example.background");
  const parent = spawn("/bin/sh", ["-c", "/bin/sh -c 'sleep 30; :' & echo $!"], { cwd: root, stdio: ["ignore", "pipe", "ignore"], detached: true });
  const [left] = await once(parent.stdout, "data");
  holdInstallation(root, parent.pid!);
  forgetInstaller(folder);
  await once(parent, "exit");
  await cleanInstallations();
  assert.ok(existsSync(root));
  process.kill(-parent.pid!, "SIGKILL");
  while (true) {
    try {
      process.kill(Number(String(left)), 0);
      await new Promise((done) => setTimeout(done, 20));
    } catch {
      break;
    }
  }
  await cleanInstallations();
  assert.ok(!existsSync(folder));
});
