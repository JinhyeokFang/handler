import { createInterface } from "node:readline";
import { connect } from "node:net";
import { LineReader, socketToReach } from "@handler/shared";
import { err, osError, printResponse, sendRequest, socketPath, type Json } from "./common.js";

const OBSERVE_USAGE = "usage: handler terminal session observe <target> [--cols N] [--rows N]";
const CONTROL_USAGE = "usage: handler terminal session control <target> [--takeover] [--cols N] [--rows N]";
const PREFIX = 0x02;

export async function runTerminalCommand(args: string[]): Promise<number> {
  const rest = args.slice(1);
  switch (args[0]) {
    case undefined:
      printTerminalHelp();
      return 2;
    case "attach": {
      const usage = "usage: handler terminal attach <terminal_id> [--takeover]";
      const target = rest[0];
      if (target === undefined) {
        err(usage);
        return 2;
      }
      let takeover = false;
      for (const arg of rest.slice(1)) {
        if (arg === "--takeover") takeover = true;
        else if (["help", "--help", "-h"].includes(arg)) {
          err(usage);
          return 0;
        } else {
          err(`unknown option: ${arg}`);
          return 2;
        }
      }
      return terminalAttach(target, takeover);
    }
    case "session":
      return terminalSession(rest);
    case "title":
      return terminalTitle(rest);
    case "help":
    case "--help":
    case "-h":
      printTerminalHelp();
      return 0;
    default:
      printTerminalHelp();
      return 2;
  }
}

type Said = { frame: { seq: number; width: number; height: number; full: boolean; data: string } } | { closed: string };

interface Attached {
  send(message: Json): void;
  end(): void;
}

function attach(params: Json, onSaid: (said: Said) => void, onGone: () => void): Attached {
  const socket = connect(socketToReach(socketPath()));
  const reader = new LineReader((line) => {
    const message = JSON.parse(line) as { event?: string; data?: Json; error?: { message: string } };
    if (message.error) onSaid({ closed: message.error.message });
    else if (message.event === "terminal_frame") onSaid({ frame: message.data as never });
    else if (message.event === "terminal_closed") onSaid({ closed: String(message.data!.reason) });
    else if (message.event === "terminal_input_ignored") err(`handler: terminal session control input ignored: ${String(message.data!.message)}`);
  });
  socket.on("connect", () => socket.write(`${JSON.stringify({ id: "cli:terminal:attach", method: "terminal.attach", params })}\n`));
  socket.on("data", (chunk) => reader.push(chunk));
  socket.on("close", onGone);
  socket.on("error", (error) => {
    err(`handler: connection failed: ${osError(error)}`);
    process.exitCode = 1;
  });
  return { send: (message) => void socket.write(`${JSON.stringify(message)}\n`), end: () => socket.end() };
}

export function terminalAttach(target: string, takeover: boolean): Promise<number> {
  const { stdin, stdout } = process;
  const size = () => ({ cols: stdout.columns || 80, rows: stdout.rows || 24 });
  return new Promise((resolve) => {
    let opened = false;
    let prefixPending = false;
    let reason: string | null = null;
    const finish = () => {
      if (stdin.isTTY) stdin.setRawMode(false);
      stdin.pause();
      if (opened) stdout.write("\x1b[!p\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?25h\x1b[?1049l");
      if (reason !== null && reason !== "detached") err(`handler: server shut down: ${reason}`);
      resolve(process.exitCode ? 1 : reason?.startsWith("terminal attach") ? 1 : 0);
    };
    const link = attach(
      { target, mode: "attach", takeover, ...size() },
      (said) => {
        if ("closed" in said) {
          reason = said.closed;
          return;
        }
        if (!opened) stdout.write("\x1b[?1049h");
        opened = true;
        stdout.write(said.frame.data);
      },
      finish,
    );
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", (chunk: Buffer) => {
      const outgoing: number[] = [];
      for (const byte of chunk) {
        if (prefixPending) {
          prefixPending = false;
          if (byte === 0x71) {
            if (outgoing.length > 0) link.send({ type: "input", bytes: Buffer.from(outgoing).toString("base64") });
            link.send({ type: "release" });
            return;
          }
          outgoing.push(PREFIX);
          if (byte !== PREFIX) outgoing.push(byte);
        } else if (byte === PREFIX) prefixPending = true;
        else outgoing.push(byte);
      }
      if (outgoing.length > 0) link.send({ type: "input", bytes: Buffer.from(outgoing).toString("base64") });
    });
    stdin.on("end", () => link.send({ type: "release" }));
    stdout.on("resize", () => link.send({ type: "resize", ...size() }));
  });
}

function parseDimension(raw: string, flag: string): number {
  if (!/^\d+$/.test(raw) || Number(raw) > 65535) throw new Error(`${flag} must be an integer between 1 and 65535`);
  const value = Number(raw);
  if (value === 0) throw new Error(`${flag} must be greater than 0`);
  return value;
}

async function terminalSession(args: string[]): Promise<number> {
  const command = args[0];
  if (command === "help" || command === "--help" || command === "-h") {
    err(CONTROL_USAGE);
    err(OBSERVE_USAGE);
    return 0;
  }
  if (command !== "observe" && command !== "control") {
    err(CONTROL_USAGE);
    err(OBSERVE_USAGE);
    return 2;
  }
  const usage = command === "observe" ? OBSERVE_USAGE : CONTROL_USAGE;
  const rest = args.slice(1);
  const target = rest[0];
  if (target === undefined || ["help", "--help", "-h"].includes(target)) {
    err(usage);
    return target === undefined ? 2 : 0;
  }
  let cols = 80;
  let rows = 24;
  let takeover = false;
  for (let i = 1; i < rest.length; ) {
    const arg = rest[i]!;
    if (arg === "--takeover" && command === "control") {
      takeover = true;
      i += 1;
    } else if (arg === "--cols" || arg === "--rows") {
      const value = rest[i + 1];
      if (value === undefined) {
        err(usage);
        return 2;
      }
      const parsed = parseDimension(value, arg);
      if (arg === "--cols") cols = parsed;
      else rows = parsed;
      i += 2;
    } else if (["help", "--help", "-h"].includes(arg)) {
      err(usage);
      return 0;
    } else {
      err(`unknown terminal session ${command} option: ${arg}`);
      err(usage);
      return 2;
    }
  }
  return new Promise((resolve) => {
    const link = attach(
      { target, mode: command, takeover, cols, rows },
      (said) => {
        if ("closed" in said) process.stdout.write(`${JSON.stringify({ type: "terminal.closed", reason: said.closed })}\n`);
        else process.stdout.write(`${JSON.stringify({ type: "terminal.frame", seq: said.frame.seq, encoding: "ansi", width: said.frame.width, height: said.frame.height, full: said.frame.full, bytes: Buffer.from(said.frame.data, "utf8").toString("base64") })}\n`);
      },
      () => {
        process.stdin.pause();
        resolve(process.exitCode ? 1 : 0);
      },
    );
    if (command !== "control") return;
    const lines = createInterface({ input: process.stdin });
    lines.on("line", (line) => {
      if (line.trim().length === 0) return;
      try {
        link.send(controlMessage(line));
      } catch (e) {
        err(`handler: terminal session control input ignored: ${(e as Error).message}`);
      }
    });
    lines.on("close", () => link.send({ type: "release" }));
  });
}

function controlMessage(line: string): Json {
  let message: Json;
  try {
    message = JSON.parse(line) as Json;
  } catch (e) {
    throw new Error(`invalid json command: ${(e as Error).message}`);
  }
  const type = String(message.type).replace(/^terminal\./, "");
  switch (message.type) {
    case "terminal.input": {
      if (typeof message.text === "string" && typeof message.bytes === "string") throw new Error("terminal.input accepts text or bytes, not both");
      return { type, bytes: typeof message.bytes === "string" ? message.bytes : Buffer.from(String(message.text ?? ""), "utf8").toString("base64") };
    }
    case "terminal.resize":
      if (!Number(message.cols) || !Number(message.rows)) throw new Error("terminal.resize cols and rows must be greater than 0");
      return { ...message, type };
    case "terminal.scroll":
      if (!Number(message.lines)) throw new Error("terminal.scroll lines must be greater than 0");
      return { ...message, type };
    case "terminal.mouse":
    case "terminal.release":
      return { ...message, type };
    default:
      throw new Error(`invalid json command: unknown variant \`${String(message.type)}\`, expected one of \`terminal.input\`, \`terminal.resize\`, \`terminal.scroll\`, \`terminal.mouse\`, \`terminal.release\``);
  }
}

async function terminalTitle(args: string[]): Promise<number> {
  if (args[0] === "set") {
    if (args.length !== 2) {
      err("usage: handler terminal title set <title>");
      return 2;
    }
    return printResponse(await sendRequest("cli:terminal:title:set", "client.window_title.set", { title: args[1] }));
  }
  if (args[0] === "clear") {
    if (args.length !== 1) {
      err("usage: handler terminal title clear");
      return 2;
    }
    return printResponse(await sendRequest("cli:terminal:title:clear", "client.window_title.clear", {}));
  }
  err("usage: handler terminal title set <title>");
  err("       handler terminal title clear");
  return ["help", "--help", "-h"].includes(args[0] ?? "") ? 0 : 2;
}

function printTerminalHelp(): void {
  err("handler terminal commands:");
  err("  handler terminal attach <terminal_id> [--takeover]");
  err("  handler terminal session control <target> [--takeover] [--cols N] [--rows N]");
  err("  handler terminal session observe <target> [--cols N] [--rows N]");
  err("  handler terminal title set <title>");
  err("  handler terminal title clear");
  err("  detach from direct attach with ctrl+b q; send literal ctrl+b with ctrl+b ctrl+b");
}
