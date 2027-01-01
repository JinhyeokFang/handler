import { chmodSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { BrowserEnded, browserSocketPath, openHandlerBrowser, type BrowserLogin, type HandlerBrowser } from "@handler/shared";
import { ArgCursor, unknownOption } from "./args.js";
import { err, out } from "./common.js";

const USAGE =
  "usage: handler browser open <URL> --tool NAME --reason TEXT [--until-url PREFIX] [--until-visible SELECTOR] [--until-cookie NAME] [--domain DOMAIN] [--origin ORIGIN] [--save FILE] [--timeout SECONDS]";
const POLL_MS = 1_000;
const EXIT = { closed: 3, chrome: 4, timeout: 5, unavailable: 6 };
const VALUE_FLAGS = ["--tool", "--reason", "--until-url", "--until-visible", "--until-cookie", "--save", "--timeout"];

export async function runBrowserCommand(args: string[]): Promise<number> {
  if (args[0] === "open") return browserOpen(args.slice(1));
  err("handler browser commands:");
  err(`  ${USAGE.slice("usage: ".length)}`);
  return ["help", "--help", "-h"].includes(args[0] ?? "") ? 0 : 2;
}

async function browserOpen(args: string[]): Promise<number> {
  const given: Record<string, string> = {};
  const domains: string[] = [];
  const origins: string[] = [];
  let url: string | null = null;
  const cursor = new ArgCursor(args);
  while (!cursor.done) {
    const arg = cursor.peek();
    if (VALUE_FLAGS.includes(arg) || arg === "--domain" || arg === "--origin") {
      const value = cursor.value(arg);
      if (value === null) return 2;
      if (arg === "--domain") domains.push(value);
      else if (arg === "--origin") origins.push(value);
      else given[arg] = value;
    } else if (arg.startsWith("-")) return unknownOption(arg);
    else if (url !== null) return usage();
    else {
      url = arg;
      cursor.skip();
    }
  }
  if (url === null || !given["--tool"] || !given["--reason"]) return usage();
  const seconds = Number(given["--timeout"] ?? 300);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    err(`invalid value for --timeout: ${given["--timeout"]}`);
    return 2;
  }
  if ((given["--until-cookie"] || given["--save"]) && domains.length === 0) {
    err("--until-cookie and --save need --domain");
    return 2;
  }
  let browser: HandlerBrowser | null = null;
  try {
    browser = await openHandlerBrowser(browserSocketPath(), { tool: given["--tool"], reason: given["--reason"], url, domains, storage: origins.map((origin) => ({ origin })) }, undefined, seconds * 1000);
    if (!browser) {
      err("Handler is not running, has no window, or is updating");
      return EXIT.unavailable;
    }
    return await waitUntil(browser, given, Date.now() + seconds * 1000);
  } catch (error) {
    if (!(error instanceof BrowserEnded)) {
      err((error as Error).message);
      return 1;
    }
    if (error.reason === "google" || error.reason === "chrome") {
      err(error.reason === "google" ? "Google login must continue in the default browser" : "asked to continue in Chrome");
      return EXIT.chrome;
    }
    if (error.reason === "user" && !untilGiven(given)) return 0;
    err("the browser was closed");
    return EXIT.closed;
  } finally {
    browser?.close();
  }
}

function usage(): number {
  err(USAGE);
  return 2;
}

function untilGiven(given: Record<string, string>): boolean {
  return ["--until-url", "--until-visible", "--until-cookie"].some((flag) => given[flag] !== undefined);
}

async function waitUntil(browser: HandlerBrowser, given: Record<string, string>, deadline: number): Promise<number> {
  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    const { url, visible } = await browser.look(given["--until-visible"]);
    if (!untilGiven(given)) continue;
    if (given["--until-url"] !== undefined && !url.startsWith(given["--until-url"])) continue;
    if (given["--until-visible"] !== undefined && !visible) continue;
    const login = given["--until-cookie"] !== undefined || given["--save"] !== undefined ? await browser.take() : null;
    if (given["--until-cookie"] !== undefined && !login!.cookies.some(({ name }) => name === given["--until-cookie"])) continue;
    if (given["--save"] !== undefined) save(given["--save"], login!);
    return 0;
  }
  err("timed out");
  return EXIT.timeout;
}

function save(file: string, login: BrowserLogin): void {
  const path = resolve(process.cwd(), file);
  writeFileSync(path, "", { mode: 0o600 });
  chmodSync(path, 0o600);
  writeFileSync(path, JSON.stringify(login));
  out(path);
}
