import { tr } from "@handler/shared/i18n";
import type { Terminal } from "@xterm/xterm";
import { h } from "../layers.js";

const OWN_SIGN = /[❯➜»λ\ue0b0](?=\s|$)/g;
const SHARED_SIGN = /[%$#](?=\s|$)/;

export interface TerminalCommands {
  jump(direction: -1 | 1): boolean;
  output(): string | null;
  scrolled(): void;
}

function commandAt(text: string, user: string | null): string | null {
  const own = [...text.matchAll(OWN_SIGN)].at(-1);
  if (own) return text.slice(own.index + 1).trim();
  if (!user || !text.trimStart().startsWith(user)) return null;
  const shared = SHARED_SIGN.exec(text);
  return shared ? text.slice(shared.index + 1).trim() : null;
}

export function createTerminalCommands(term: Terminal, container: HTMLElement): TerminalCommands {
  let user: string | null = null;
  let landed: { line: number; top: number } | null = null;
  let seen = 0;
  let fresh = false;
  const bottom = h("button", { class: "terminal-bottom", type: "button", hidden: "" });
  bottom.addEventListener("mousedown", (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  bottom.addEventListener("click", () => {
    term.scrollToBottom();
    term.focus();
    paint();
  });
  container.append(bottom);

  const textAt = (line: number) => {
    const row = term.buffer.active.getLine(line);
    return row && !row.isWrapped ? row.translateToString(true) : null;
  };
  const cursorLine = () => {
    const buffer = term.buffer.active;
    let line = buffer.baseY + buffer.cursorY;
    while (line > 0 && buffer.getLine(line)?.isWrapped) line -= 1;
    return line;
  };
  const learn = () => {
    const text = textAt(cursorLine()) ?? "";
    const first = text.trimStart().split(/\s/)[0] ?? "";
    if (SHARED_SIGN.test(text) && /@/.test(first)) user = first;
  };
  const commandOn = (line: number) => {
    const text = textAt(line);
    return text === null ? null : commandAt(text, user);
  };
  const previous = (from: number) => {
    for (let line = from; line >= 0; line -= 1) if (commandOn(line)) return line;
    return null;
  };
  const next = (from: number) => {
    for (let line = from; line < term.buffer.active.length; line += 1) if (commandOn(line)) return line;
    return null;
  };
  const current = () => (landed && landed.top === term.buffer.active.viewportY && term.hasSelection() ? landed.line : null);

  const paint = () => {
    const buffer = term.buffer.active;
    const up = buffer.type === "normal" && buffer.viewportY < buffer.baseY;
    if (!up) {
      seen = buffer.baseY;
      fresh = false;
    }
    bottom.hidden = !up;
    bottom.classList.toggle("fresh", fresh);
    const label = fresh ? tr("terminal.new_output") : tr("terminal.to_bottom");
    if (bottom.textContent !== label) bottom.textContent = label;
  };

  term.onData((data) => {
    if (data.endsWith("\r") && term.buffer.active.type === "normal") learn();
  });
  term.onWriteParsed(() => {
    const buffer = term.buffer.active;
    if (buffer.viewportY < buffer.baseY && buffer.baseY > seen) fresh = true;
    seen = buffer.baseY;
    paint();
  });

  return {
    jump(direction) {
      const buffer = term.buffer.active;
      if (buffer.type === "alternate") return false;
      learn();
      const now = current();
      const line = direction < 0 ? previous(now === null ? Math.min(cursorLine(), buffer.viewportY + term.rows) - 1 : now - 1) : next(now === null ? buffer.viewportY : now + 1);
      if (line === null) return true;
      term.scrollToLine(line);
      term.selectLines(line, line);
      landed = { line, top: term.buffer.active.viewportY };
      paint();
      return true;
    },
    output() {
      if (term.buffer.active.type === "alternate") return null;
      learn();
      const typing = cursorLine();
      const waiting = commandOn(typing) !== null;
      const start = current() ?? previous(waiting ? typing - 1 : typing);
      if (start === null) return null;
      const lines: string[] = [];
      for (let line = start + 1; line < term.buffer.active.length; line += 1) {
        const row = term.buffer.active.getLine(line)!;
        if (!row.isWrapped && commandOn(line) !== null) break;
        const following = term.buffer.active.getLine(line + 1)?.isWrapped ?? false;
        const text = row.translateToString(!following);
        if (!row.isWrapped) lines.push(text);
        else if (lines.length > 0) lines[lines.length - 1] += text;
      }
      return lines.join("\n").trimEnd();
    },
    scrolled: paint,
  };
}
