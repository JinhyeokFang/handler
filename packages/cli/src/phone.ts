import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { activeSessionName, ensureDaemon, os, readEnv, sessionDataDir } from "@handler/shared";
import { err, out } from "./common.js";

const USAGE = `Usage:
  handler phone on
  handler phone off
  handler phone status
  handler phone connect

Lets the herdr app for iPhone, iPad and Android use Handler over ssh.
On adds the command herdr-core, which the app runs on this computer.
Off removes it. Handler opens no network ports.`;

const MARK = "HANDLER_PHONE=1";
const NAME = "herdr-core";
const OTHER_PLACES = ["/opt/homebrew/bin", "/usr/local/bin"];

const commandPath = (): string => join(homedir(), ".local", "bin", NAME);
const madeFolder = (): string => join(sessionDataDir(null), "phone-made-folder");
const quote = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

function runnable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function there(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

function isOurs(path: string): boolean {
  return there(path) && lstatSync(path).isFile() && statSync(path).size < 4096 && readFileSync(path, "utf8").split("\n")[1] === MARK;
}

export function phoneScript(command: string, session: string | null, configDir: string | null): string {
  const before = configDir ? `HANDLER_CONFIG_DIR=${quote(configDir)}\nexport HANDLER_CONFIG_DIR\n` : "";
  const args = session ? `--session ${quote(session)} phone "$@"` : 'phone "$@"';
  return `#!/bin/sh
${MARK}
${before}for handler in ${quote(command)} "$HOME/.local/bin/handler"; do
  [ -x "$handler" ] && exec "$handler" ${args}
done
echo "handler is not installed here" >&2
exit 127
`;
}

function handlerCommand(): string | null {
  const given = readEnv("BIN_PATH");
  if (given && runnable(given)) return given;
  const folders = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
  return folders.map((folder) => join(folder, "handler")).find(runnable) ?? null;
}

function realCore(): string | null {
  const folders = [...new Set([...(process.env.PATH ?? "").split(delimiter).filter(isAbsolute), dirname(commandPath()), ...OTHER_PLACES])];
  const found = folders.flatMap((folder) => {
    const core = join(folder, NAME);
    if (there(core) && !isOurs(core)) return [core];
    const short = join(folder, "hc");
    return existsSync(short) && basename(realpathSync(short)) === NAME && !isOurs(realpathSync(short)) ? [short] : [];
  });
  return found[0] ?? null;
}

function turnOn(): number {
  const other = realCore();
  if (other) {
    err(`handler: ${other} already exists. Handler left it as it is, and the phone app keeps using it.`);
    err("Remove herdr-core first if you want the phone app to use Handler.");
    return 1;
  }
  const command = handlerCommand();
  if (!command) {
    err("handler: the handler command was not found on PATH");
    return 1;
  }
  const path = commandPath();
  const folder = dirname(path);
  if (!existsSync(folder)) {
    const first = mkdirSync(folder, { recursive: true })!;
    mkdirSync(dirname(madeFolder()), { recursive: true });
    writeFileSync(madeFolder(), `${first}\n`);
  }
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, phoneScript(command, activeSessionName(), readEnv("CONFIG_DIR") ?? null), { mode: 0o755 });
  renameSync(temp, path);
  out(`Added ${path}.`);
  out("In the herdr app, add this computer with the address and user name you use for ssh.");
  out("To undo this, run: handler phone off");
  return 0;
}

function turnOff(): number {
  const path = commandPath();
  if (!there(path)) {
    out("Already off.");
    return 0;
  }
  if (!isOurs(path)) {
    err(`handler: ${path} is not Handler's, so it was left as it is`);
    return 1;
  }
  rmSync(path);
  removeMadeFolder(dirname(path));
  out(`Removed ${path}.`);
  return 0;
}

function removeMadeFolder(folder: string): void {
  if (!existsSync(madeFolder())) return;
  const first = readFileSync(madeFolder(), "utf8").trim();
  rmSync(madeFolder());
  for (let each = folder; each.startsWith(first); each = dirname(each)) {
    try {
      rmdirSync(each);
    } catch {
      return;
    }
  }
}

function status(): number {
  const path = commandPath();
  const other = realCore();
  if (isOurs(path)) out(`on (${path})`);
  else out("off");
  if (other) out(`${other} is herdr's own, so the phone app may use it instead of Handler`);
  return 0;
}

async function connect(): Promise<number> {
  await ensureDaemon();
  const { Bridge } = await import("@handler/tui/phone");
  const message = await Bridge.serve(process.stdin, process.stdout);
  if (message !== null) err(`handler: ${message}`);
  return message === null ? 0 : 1;
}

export async function runPhoneCommand(args: string[]): Promise<number> {
  const [command, ...rest] = args;
  if (command === "help" || command === "--help" || command === "-h") {
    out(USAGE);
    return 0;
  }
  if (rest.length > 0 || command === undefined || !["on", "off", "status", "connect"].includes(command)) {
    err(USAGE);
    return 2;
  }
  if (command === "connect") return await connect();
  if (os.name === "windows") {
    err("handler: the phone app cannot use Handler on Windows yet");
    return 1;
  }
  return command === "on" ? turnOn() : command === "off" ? turnOff() : status();
}
