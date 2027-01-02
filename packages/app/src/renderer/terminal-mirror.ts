import type { PluginMirrorOptions, PluginTerminalMirror } from "@handler/shared/plugin-api";
import { tr } from "@handler/shared/i18n";
import { bridgeOf } from "./far-panes.js";
import { h } from "./layers.js";
import { mountPane } from "./pane-mounts.js";
import { measureCell, terminals } from "./panes/terminal.js";
import { cellColors } from "./terminal-colors.js";

const SIDE_ROOM_PX = 24;

function stage(): HTMLElement {
  const known = document.getElementById("mirrors");
  if (known) return known;
  const made = h("div", { id: "mirrors", class: "mirror-stage" });
  document.body.append(made);
  return made;
}

export function mirrorTerminal(paneId: string, { scale = 1 }: PluginMirrorOptions = {}): PluginTerminalMirror {
  const mount = mountPane(paneId);
  const term = terminals.get(paneId);
  if (!term) {
    mount.dispose();
    throw new Error(tr("plugins.only_a_terminal_can_be_mirrored"));
  }
  const canvas = document.createElement("canvas");
  const pen = canvas.getContext("2d")!;
  const listeners = new Set<() => void>();
  const size = { width: 0, height: 0 };
  let frame = 0;
  let over = false;

  const resize = (cols: number, rows: number) => {
    const cell = measureCell();
    Object.assign(mount.element.style, { width: `${Math.ceil(cols * cell.width) + SIDE_ROOM_PX}px`, height: `${Math.ceil(rows * cell.height) + SIDE_ROOM_PX / 2}px` });
  };

  const paint = () => {
    frame = 0;
    const { fontFamily, fontSize, theme } = term.options;
    const colors = (theme ?? {}) as Record<string, string>;
    const cell = measureCell();
    const [width, height] = [cell.width * scale, cell.height * scale];
    const wanted = { width: Math.ceil(term.cols * width), height: Math.ceil(term.rows * height) };
    if (size.width !== wanted.width || size.height !== wanted.height) Object.assign(canvas, Object.assign(size, wanted));
    pen.fillStyle = colors.background ?? "#000000";
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.textBaseline = "middle";
    const buffer = term.buffer.active;
    const space = buffer.getNullCell();
    let font = "";
    for (let y = 0; y < term.rows; y += 1) {
      const line = buffer.getLine(buffer.viewportY + y);
      if (!line) continue;
      for (let x = 0; x < term.cols; x += 1) {
        const one = line.getCell(x, space);
        const wide = one?.getWidth() ?? 0;
        if (!one || wide === 0) continue;
        const { fg, bg } = cellColors(one, colors);
        if (bg) {
          pen.fillStyle = bg;
          pen.fillRect(x * width, y * height, width * wide + 0.5, height + 0.5);
        }
        const text = one.getChars();
        if (!text || text === " ") continue;
        const wantedFont = `${one.isItalic() ? "italic " : ""}${one.isBold() ? "bold " : ""}${(fontSize ?? 15) * scale}px ${fontFamily ?? "monospace"}`;
        if (wantedFont !== font) pen.font = font = wantedFont;
        pen.globalAlpha = one.isDim() ? 0.6 : 1;
        pen.fillStyle = fg;
        pen.fillText(text, x * width, (y + 0.5) * height);
        pen.globalAlpha = 1;
      }
    }
    const row = buffer.baseY + buffer.cursorY - buffer.viewportY;
    if (row < term.rows) {
      pen.strokeStyle = pen.fillStyle = colors.cursor ?? colors.foreground ?? "#ffffff";
      const box: [number, number, number, number] = [buffer.cursorX * width, row * height, width, height];
      if (mount.element.contains(document.activeElement)) {
        pen.globalAlpha = 0.6;
        pen.fillRect(...box);
        pen.globalAlpha = 1;
      } else pen.strokeRect(...box);
    }
    for (const run of [...listeners]) run();
  };
  const paintSoon = () => {
    if (!frame && !over) frame = requestAnimationFrame(paint);
  };
  const watching = [term.onWriteParsed(paintSoon), term.onCursorMove(paintSoon), term.onScroll(paintSoon), term.onResize(paintSoon)];
  mount.element.addEventListener("focusin", paintSoon);
  mount.element.addEventListener("focusout", paintSoon);
  resize(term.cols, term.rows);
  stage().append(mount.element);
  paint();

  return {
    canvas,
    get cols() {
      return term.cols;
    },
    get rows() {
      return term.rows;
    },
    onPaint(run) {
      listeners.add(run);
      return () => listeners.delete(run);
    },
    focus: () => mount.focus(),
    blur: () => mount.element.contains(document.activeElement) && (document.activeElement as HTMLElement).blur(),
    write: (text) => bridgeOf(paneId).notify("pane.write", { pane_id: paneId, data: text }),
    resize,
    dispose() {
      if (over) return;
      over = true;
      cancelAnimationFrame(frame);
      listeners.clear();
      for (const one of watching) one.dispose();
      mount.dispose();
    },
  };
}
