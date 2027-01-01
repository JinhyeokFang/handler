import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addToShells, removeFromShells } from "./shell-path.js";

const unix = process.platform !== "win32";

function newHome(files: Record<string, string>): string {
  const home = mkdtempSync(join(tmpdir(), "handler-shell-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(home, name), text);
  return home;
}

const read = (home: string, name: string) => readFileSync(join(home, name), "utf8");

test("a shell finds ~/.local/bin once, and the files are as before after removing", { skip: !unix }, () => {
  const before = { ".profile": "# mine\nexport A=1", ".bashrc": "alias a=b\n" };
  const home = newHome(before);
  assert.equal(addToShells(home, "/usr/bin:/bin").length, 2);
  assert.deepEqual(addToShells(home, "/usr/bin:/bin"), []);
  const shown = execFileSync("/bin/sh", ["-c", '. "$HOME/.profile"; . "$HOME/.profile"; printf %s "$PATH"'], { encoding: "utf8", env: { HOME: home, PATH: "/usr/bin:/bin" } });
  assert.equal(shown, `${home}/.local/bin:/usr/bin:/bin`);
  removeFromShells(home);
  assert.equal(read(home, ".profile"), `${before[".profile"]}\n`);
  assert.equal(read(home, ".bashrc"), before[".bashrc"]);
});

test("nothing is written when ~/.local/bin is already in PATH", { skip: !unix }, () => {
  const home = newHome({ ".bashrc": "x\n" });
  assert.deepEqual(addToShells(home, `/usr/bin:${home}/.local/bin`), []);
  assert.equal(read(home, ".bashrc"), "x\n");
  assert.equal(existsSync(join(home, ".profile")), false);
});

test("the file Bash reads at sign-in is the one that changes, and a file made for it goes away", { skip: !unix }, () => {
  const home = newHome({ ".bash_profile": "a\n", ".profile": "b\n" });
  addToShells(home, "/usr/bin");
  assert.match(read(home, ".bash_profile"), /Handler/);
  assert.equal(read(home, ".profile"), "b\n");
  const empty = newHome({});
  mkdirSync(join(empty, ".config", "fish"), { recursive: true });
  assert.equal(addToShells(empty, "/usr/bin").length, 2);
  removeFromShells(empty);
  assert.deepEqual([".profile", ".config/fish/conf.d/handler.fish"].map((name) => existsSync(join(empty, name))), [false, false]);
});
