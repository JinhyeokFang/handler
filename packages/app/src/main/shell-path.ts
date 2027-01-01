import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";

const MARK = "# added by Handler";
const LINE = `case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) export PATH="$HOME/.local/bin:$PATH" ;; esac ${MARK}`;
const BASH_LOGIN = [".bash_profile", ".bash_login", ".profile"];

function startupFiles(home: string): string[] {
  const login = BASH_LOGIN.find((name) => existsSync(join(home, name))) ?? ".profile";
  return [login, ...[".bashrc", ".zshrc"].filter((name) => existsSync(join(home, name)))].map((name) => join(home, name));
}

const fishFolder = (home: string) => join(home, ".config", "fish");
const fishFile = (home: string) => join(fishFolder(home), "conf.d", "handler.fish");

export function addToShells(home: string, path = process.env.PATH ?? ""): string[] {
  if (path.split(delimiter).includes(join(home, ".local", "bin"))) return [];
  const changed = startupFiles(home).filter((file) => !existsSync(file) || !readFileSync(file, "utf8").includes(MARK));
  for (const file of changed) {
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    appendFileSync(file, `${text === "" || text.endsWith("\n") ? "" : "\n"}${LINE}\n`);
  }
  if (!existsSync(fishFolder(home))) return changed;
  mkdirSync(join(fishFolder(home), "conf.d"), { recursive: true });
  writeFileSync(fishFile(home), `contains "$HOME/.local/bin" $PATH; or set -gx PATH "$HOME/.local/bin" $PATH ${MARK}\n`);
  return [...changed, fishFile(home)];
}

export function removeFromShells(home: string): void {
  for (const file of [...BASH_LOGIN, ".bashrc", ".zshrc"].map((name) => join(home, name)).filter(existsSync)) {
    const text = readFileSync(file, "utf8");
    if (text === `${LINE}\n`) rmSync(file);
    else if (text.includes(MARK)) writeFileSync(file, text.split("\n").filter((line) => !line.endsWith(MARK)).join("\n"));
  }
  rmSync(fishFile(home), { force: true });
}
