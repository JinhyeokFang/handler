import type { Socket } from "node:net";
import type { IBufferCell, IBufferLine } from "@xterm/headless";
import { recordError, type Request } from "@handler/shared";
import type { Daemon } from "./daemon.js";
import { findPane, optBool, optEnum, optNum, optStr, reqEnum, reqNum, reqStr } from "./methods/params.js";
import type { Outbox } from "./outbox.js";
import { ApiFailure, type PaneState } from "./state.js";
import type { PaneTerminal } from "./terminal.js";

type Mode = "attach" | "control" | "observe";
type Message = Record<string, unknown>;

const DRAW_GAP_MS = 30;
const FAILED: Record<Mode, string> = { attach: "terminal attach failed", control: "terminal session control failed", observe: "terminal session observe failed" };
const BUTTONS = { left: 0, middle: 1, right: 2 } as const;
const MAX_CELLS = 65535;

function count(message: Message, key: string, least: number): number {
  const value = reqNum(message, key);
  if (!Number.isInteger(value) || value < least || value > MAX_CELLS) throw new ApiFailure("invalid_request", `invalid request: \`${key}\` must be an integer between ${least} and ${MAX_CELLS}`);
  return value;
}

function place(message: Message, key: string): number {
  return message[key] === undefined || message[key] === null ? 0 : count(message, key, 0);
}

function readMessage(line: string): Message {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch (err) {
    throw new ApiFailure("invalid_request", `invalid request: ${(err as Error).message}`);
  }
  if (typeof message !== "object" || message === null) throw new ApiFailure("invalid_request", "invalid request: expected an object");
  return message as Message;
}

interface Attached {
  id: string;
  close(reason: string | null): void;
}

export class AttachRegistry {
  private readonly owners = new Map<string, Attached>();
  private count = 0;

  constructor(private readonly daemon: Daemon) {}

  private target(name: string): PaneState | null {
    const byTerminal = [...this.daemon.state.panes.values()].find((pane) => pane.terminalId === name);
    return byTerminal ?? findPane(this.daemon, name) ?? this.daemon.agentPane?.(name) ?? null;
  }

  open(socket: Socket, outbox: Outbox, request: Request): (line: string) => void {
    const { params } = request;
    const target = reqStr(params, "target");
    const mode = reqEnum(params, "mode", ["attach", "control", "observe"] as const);
    const size = { cols: optNum(params, "cols") === null ? 80 : count(params, "cols", 1), rows: optNum(params, "rows") === null ? 24 : count(params, "rows", 1) };
    const say = (event: string, data: Message) => outbox.send({ event, data: { type: event, ...data } });
    const refuse = (reason: string) => {
      say("terminal_closed", { reason });
      socket.end();
      return () => undefined;
    };
    const pane = this.target(target);
    if (!pane) return refuse(`${FAILED[mode]}: terminal ${mode === "attach" ? "" : "target "}${target} not found`);
    const owner = this.owners.get(pane.id);
    if (mode !== "observe" && owner) {
      if (!optBool(params, "takeover")) return refuse(`terminal attach failed: terminal ${pane.terminalId} already has an attached client; retry with --takeover`);
      owner.close("terminal attach taken over");
    }
    const id = `attach-${++this.count}`;
    const terminal = this.daemon.terminals.get(pane.id) ?? null;
    let seq = 0;
    let drawn: Picture | null = null;
    let timer: NodeJS.Timeout | null = null;
    let closed = false;
    const picture = async (): Promise<Picture> => {
      if (!terminal) return textPicture(this.daemon.agentPanes?.chat(pane.id)?.read("visible", size.rows, "text").text ?? "", size);
      await terminal.flush();
      return viewport(terminal, size.cols, size.rows, mode !== "observe");
    };
    const draw = async () => {
      timer = null;
      const next = closed ? null : await picture();
      if (closed || !next) return;
      const full = drawn === null || drawn.cols !== next.cols || drawn.rows.length !== next.rows.length;
      const changed = next.rows.flatMap((text, y) => (full ? (text ? [`\x1b[${y + 1};1H${text}`] : []) : text === drawn!.rows[y] ? [] : [`\x1b[${y + 1};1H\x1b[0m\x1b[K${text}`]));
      if (!full && changed.length === 0 && next.tail === drawn!.tail) return;
      drawn = next;
      say("terminal_frame", { seq: ++seq, width: size.cols, height: size.rows, full, data: `${full ? "\x1b[0m\x1b[H\x1b[2J" : ""}${changed.join("")}${next.tail}` });
    };
    const drawSoon = () => {
      timer ??= setTimeout(() => void draw(), DRAW_GAP_MS);
    };
    const onOutput = (paneId: string) => {
      if (paneId === pane.id) drawSoon();
    };
    const onEvent = ({ event, data }: { event: string; data: Message }) => {
      if (event === "pane_closed" && data.pane_id === pane.id) end(`terminal attach ended: terminal ${pane.terminalId} not found`);
      else if (event === "pane_cleared" && data.pane_id === pane.id) drawSoon();
    };
    const resize = (cols: number, rows: number) => {
      size.cols = cols;
      size.rows = rows;
      if (mode !== "observe" && terminal) this.daemon.wantPaneSize(id, pane.id, size);
    };
    const end = (reason: string | null) => {
      if (closed) return;
      if (reason !== null) say("terminal_closed", { reason });
      leave();
      socket.end();
    };
    const leave = () => {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      this.daemon.off("output", onOutput);
      this.daemon.off("event", onEvent);
      if (this.owners.get(pane.id)?.id === id) this.owners.delete(pane.id);
      if (mode !== "observe" && terminal) this.daemon.wantPaneSize(id, pane.id, null);
    };
    this.daemon.on("output", onOutput);
    this.daemon.on("event", onEvent);
    socket.once("close", leave);
    if (mode !== "observe") {
      this.owners.set(pane.id, { id, close: end });
      resize(size.cols, size.rows);
    }
    void draw();
    const write = (data: string | Buffer) => {
      if (terminal) {
        if (terminal.scrollOffset > 0) {
          terminal.setScrollOffset(0);
          drawSoon();
        }
        terminal.write(data);
      } else this.daemon.agentPanes?.chat(pane.id)?.typeText(data.toString());
    };
    const scroll = (lines: number) => {
      if (!terminal) return;
      const before = terminal.scrollOffset;
      terminal.setScrollOffset(before + lines);
      if (terminal.scrollOffset === before) return;
      drawSoon();
    };
    const wheel = (message: Message) => {
      if (!terminal) return;
      const up = reqEnum(message, "direction", ["up", "down"] as const) === "up";
      const lines = count(message, "lines", 1);
      if (message.source === "page_key" && terminal.screen.buffer.active.type === "alternate") return write(up ? "\x1b[5~" : "\x1b[6~");
      if (message.source !== "page_key") {
        if (terminal.mouseTracking) return write(mouseBytes(terminal, up ? 64 : 65, place(message, "column"), place(message, "row"), place(message, "modifiers"), false));
        if (terminal.screen.buffer.active.type === "alternate") return write(`\x1b${terminal.screen.modes.applicationCursorKeysMode ? "O" : "["}${up ? "A" : "B"}`);
      }
      scroll(up ? lines : -lines);
    };
    const mouse = (message: Message) => {
      const action = reqEnum(message, "action", ["down", "up", "drag", "move"] as const);
      const pressed = optEnum(message, "button", ["left", "middle", "right"] as const, "left");
      const [column, row, modifiers] = [count(message, "column", 0), count(message, "row", 0), place(message, "modifiers")];
      const tracking = terminal?.screen.modes.mouseTrackingMode;
      if (!terminal || !tracking || tracking === "none") return;
      if ((action === "drag" && !["drag", "any"].includes(tracking)) || (action === "move" && tracking !== "any") || (action === "up" && tracking === "x10")) return;
      const button = action === "move" ? 35 : BUTTONS[pressed] + (action === "drag" ? 32 : 0);
      write(mouseBytes(terminal, button, column, row, modifiers, action === "up"));
    };
    const take = (message: Message) => {
      switch (reqEnum(message, "type", ["input", "resize", "scroll", "mouse", "release"] as const)) {
        case "input":
          return write(Buffer.from(optStr(message, "bytes") ?? "", "base64"));
        case "resize":
          resize(count(message, "cols", 1), count(message, "rows", 1));
          return void draw();
        case "scroll":
          return wheel(message);
        case "mouse":
          return mouse(message);
        case "release":
          return end("detached");
      }
    };
    return (line) => {
      if (closed || mode === "observe") return;
      try {
        take(readMessage(line));
      } catch (err) {
        if (!(err instanceof ApiFailure)) recordError("terminal.attach", err, pane.id);
        say("terminal_input_ignored", { message: (err as Error).message });
      }
    };
  }

  closeAll(reason: string): void {
    for (const owner of [...this.owners.values()]) owner.close(reason);
  }
}

function mouseBytes(terminal: PaneTerminal, button: number, column: number, row: number, modifiers: number, release: boolean): Buffer | string {
  const code = button + (modifiers & 1 ? 4 : 0) + (modifiers & 4 ? 8 : 0) + (modifiers & 2 ? 16 : 0);
  const [x, y] = [column + 1, row + 1];
  if (terminal.mouseEncodingMode === 1006 || terminal.mouseEncodingMode === 1016) return `\x1b[<${code};${x};${y}${release ? "m" : "M"}`;
  const old = release ? (code & ~3) | 3 : code;
  if (terminal.mouseEncodingMode === 1015) return `\x1b[${old + 32};${x};${y}M`;
  return Buffer.from([0x1b, 0x5b, 0x4d, old + 32, Math.min(255, x + 32), Math.min(255, y + 32)]);
}

function colour(cell: IBufferCell, front: boolean): string {
  const value = front ? cell.getFgColor() : cell.getBgColor();
  const base = front ? 38 : 48;
  if (front ? cell.isFgRGB() : cell.isBgRGB()) return `${base};2;${(value >> 16) & 255};${(value >> 8) & 255};${value & 255}`;
  if (front ? cell.isFgPalette() : cell.isBgPalette()) return `${base};5;${value}`;
  return "";
}

function look(cell: IBufferCell): string {
  const on: [number, number][] = [
    [cell.isBold(), 1],
    [cell.isDim(), 2],
    [cell.isItalic(), 3],
    [cell.isUnderline(), 4],
    [cell.isBlink(), 5],
    [cell.isInverse(), 7],
    [cell.isInvisible(), 8],
    [cell.isStrikethrough(), 9],
  ];
  return [...on.filter(([set]) => set).map(([, code]) => String(code)), colour(cell, true), colour(cell, false)].filter(Boolean).join(";");
}

function rowText(line: IBufferLine, cols: number, cell: IBufferCell): string {
  let out = "";
  let last = "";
  let blank = "";
  for (let x = 0; x < Math.min(cols, line.length); x++) {
    line.getCell(x, cell);
    const width = cell.getWidth();
    if (width === 0) continue;
    if (x + width > cols) break;
    const style = look(cell);
    const text = cell.getChars() || " ";
    if (text === " " && style === "" && last === "") {
      blank += " ";
      continue;
    }
    out += blank;
    blank = "";
    if (style !== last) out += `\x1b[0${style ? `;${style}` : ""}m`;
    last = style;
    out += text;
  }
  return out + (last ? "\x1b[0m" : "");
}

interface Picture {
  cols: number;
  rows: string[];
  tail: string;
}

const MOUSE_MODES: Record<string, number> = { x10: 9, vt200: 1000, drag: 1002, any: 1003 };

function inputModes(terminal: PaneTerminal): string {
  const { applicationCursorKeysMode, applicationKeypadMode, bracketedPasteMode, mouseTrackingMode, sendFocusMode } = terminal.screen.modes;
  const on = (code: number, set: boolean) => `\x1b[?${code}${set ? "h" : "l"}`;
  const mouse = MOUSE_MODES[mouseTrackingMode];
  return `${on(1, applicationCursorKeysMode)}${applicationKeypadMode ? "\x1b=" : "\x1b>"}${on(2004, bracketedPasteMode)}${on(1004, sendFocusMode)}${mouse ? `${on(mouse, true)}${on(terminal.mouseEncodingMode ?? 1006, terminal.mouseEncodingMode !== null)}` : Object.values(MOUSE_MODES).map((code) => on(code, false)).join("")}`;
}

function viewport(terminal: PaneTerminal, cols: number, rows: number, withModes: boolean): Picture {
  const screen = terminal.scrollOffset > terminal.screen.buffer.active.baseY ? terminal.whole() : terminal.screen;
  const buffer = screen.buffer.active;
  const top = buffer.baseY - terminal.scrollOffset;
  const cell = buffer.getNullCell();
  const lines = Array.from({ length: Math.min(rows, terminal.rows) }, (_, y) => {
    const line = buffer.getLine(top + y);
    return line ? rowText(line, cols, cell) : "";
  });
  const y = buffer.baseY + buffer.cursorY - top;
  const cursor = y >= 0 && y < rows && !terminal.cursorHidden ? `\x1b[${y + 1};${Math.min(cols, buffer.cursorX + 1)}H\x1b[?25h` : "\x1b[?25l";
  return { cols, rows: lines, tail: `${withModes ? inputModes(terminal) : ""}${cursor}` };
}

function textPicture(text: string, size: { cols: number; rows: number }): Picture {
  return { cols: size.cols, rows: text.trimEnd().split("\n").slice(-size.rows).map((line) => line.replace(/\p{Cc}/gu, "")), tail: "" };
}

export function openAttach(daemon: Daemon, socket: Socket, outbox: Outbox, request: Request): (line: string) => void {
  try {
    return daemon.attaches.open(socket, outbox, request);
  } catch (error) {
    if (!(error instanceof ApiFailure)) throw error;
    outbox.send({ id: request.id, error: { code: error.code, message: error.message } });
    socket.end();
    return () => undefined;
  }
}
