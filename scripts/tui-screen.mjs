import headless from "@xterm/headless";
import unicode11 from "@xterm/addon-unicode11";
import pty from "node-pty";
import { setTimeout as sleep } from "node:timers/promises";

export class FakeTerminal {
  constructor(command, args, { cols, rows, env, cwd, delay = 0 }) {
    this.term = new headless.Terminal({ cols, rows, allowProposedApi: true, scrollback: 0 });
    this.term.loadAddon(new unicode11.Unicode11Addon());
    this.term.unicode.activeVersion = "11";
    this.bytes = 0;
    this.exit = null;
    this.raw = "";
    this.proc = pty.spawn(command, args, { name: env.TERM ?? "xterm-256color", cols, rows, cwd, env });
    this.proc.onData((data) => {
      this.bytes += Buffer.byteLength(data);
      this.raw = (this.raw + data).slice(-200_000);
      this.draw(data);
    });
    this.proc.onExit(({ exitCode }) => (this.exit = exitCode));
    this.term.onData((data) => (delay ? setTimeout(() => this.exit === null && this.proc.write(data), delay) : this.proc.write(data)));
  }

  draw(data) {
    this.held = (this.held ?? "") + data;
    const open = this.held.lastIndexOf("\x1b[?2026h");
    const whole = open >= 0 && this.held.indexOf("\x1b[?2026l", open) < 0 ? open : this.held.length;
    this.term.write(this.held.slice(0, whole));
    this.held = this.held.slice(whole);
  }

  async flush() {
    await new Promise((resolve) => this.term.write("", resolve));
  }

  async lines() {
    await this.flush();
    const buffer = this.term.buffer.active;
    return Array.from({ length: this.term.rows }, (_, y) => buffer.getLine(buffer.viewportY + y)?.translateToString(true) ?? "");
  }

  async text() {
    return (await this.lines()).join("\n");
  }

  async wait(pattern, ms = 15_000) {
    const until = Date.now() + ms;
    for (;;) {
      const text = await this.text();
      if (typeof pattern === "function" ? pattern(text) : pattern.test(text)) return text;
      if (Date.now() > until) throw new Error(`expected text didn't appear: ${pattern}\n${text}`);
      await sleep(60);
    }
  }

  async type(text, gap = 15) {
    for (const char of text) {
      this.proc.write(char);
      await sleep(gap);
    }
  }

  async key(sequence, after = 120) {
    this.proc.write(sequence);
    await sleep(after);
  }

  async tap(x, y, after = 150) {
    this.proc.write(`\x1b[<0;${x + 1};${y + 1}M`);
    await sleep(20);
    this.proc.write(`\x1b[<0;${x + 1};${y + 1}m`);
    await sleep(after);
  }

  async tapText(text, after = 150) {
    const lines = await this.lines();
    const y = lines.findIndex((line) => line.includes(text));
    if (y < 0) throw new Error(`not on the screen: ${text}\n${lines.join("\n")}`);
    const before = lines[y].slice(0, lines[y].indexOf(text));
    await this.tap([...before].reduce((sum, char) => sum + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uff00-\uff60]/.test(char) ? 2 : 1), 0), y, after);
  }

  resize(cols, rows) {
    this.term.resize(cols, rows);
    this.proc.resize(cols, rows);
  }

  html(title = "") {
    const buffer = this.term.buffer.active;
    const basic = ["#000", "#cd3131", "#0dbc79", "#e5e510", "#2472c8", "#bc3fbc", "#11a8cd", "#e5e5e5", "#666", "#f14c4c", "#23d18b", "#f5f543", "#3b8eea", "#d670d6", "#29b8db", "#fff"];
    const cube = [0, 95, 135, 175, 215, 255];
    const hex = (value) => `#${value.toString(16).padStart(6, "0")}`;
    const color = (value, isRgb, isPalette, spare) => {
      if (isRgb) return hex(value);
      if (!isPalette) return spare;
      if (value < 16) return basic[value];
      if (value >= 232) return hex((8 + (value - 232) * 10) * 0x010101);
      const at = value - 16;
      return hex((cube[Math.floor(at / 36)] << 16) | (cube[Math.floor(at / 6) % 6] << 8) | cube[at % 6]);
    };
    const escape = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(" ", "&nbsp;");
    const cell = buffer.getNullCell();
    let body = "";
    for (let y = 0; y < this.term.rows; y += 1) {
      const line = buffer.getLine(buffer.viewportY + y);
      for (let x = 0; x < this.term.cols; x += 1) {
        line.getCell(x, cell);
        const width = cell.getWidth();
        if (width === 0) continue;
        let fg = color(cell.getFgColor(), cell.isFgRGB(), cell.isFgPalette(), "#d8dae5");
        let bg = color(cell.getBgColor(), cell.isBgRGB(), cell.isBgPalette(), "#11111b");
        if (cell.isInverse()) [fg, bg] = [bg, fg];
        const cursor = !this.term._core.coreService.isCursorHidden && x === buffer.cursorX && y === buffer.cursorY;
        body += `<i style="left:${x * 10}px;top:${y * 22}px;width:${width * 10}px;color:${fg};background:${cursor ? "#7aa2f7" : bg};${cell.isBold() ? "font-weight:700;" : ""}${cell.isDim() ? "opacity:.6;" : ""}${cell.isItalic() ? "font-style:italic;" : ""}${cell.isUnderline() ? "text-decoration:underline;" : ""}">${escape(cell.getChars() || " ")}</i>`;
      }
    }
    return `<!doctype html><meta charset="utf-8"><style>body{margin:16px;background:#2a2a35;font:16px/22px Menlo,"Apple SD Gothic Neo",monospace;color:#fff}h1{font-size:15px;margin:0 0 10px}#s{position:relative;width:${this.term.cols * 10}px;height:${this.term.rows * 22}px;background:#11111b;overflow:hidden}i{position:absolute;height:22px;font-style:normal;white-space:pre;overflow:hidden;text-align:center}</style><h1>${title}</h1><div id="s">${body}</div>`;
  }

  async kill() {
    if (this.exit !== null) return;
    this.proc.kill("SIGHUP");
    for (let tries = 0; tries < 40 && this.exit === null; tries += 1) await sleep(50);
  }
}
