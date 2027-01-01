const SCROLLBACK_CELL_BYTES = 8;
const SCROLLBACK_ROW_BYTES = 8;

export function scrollbackLines(limitBytes: number, cols: number): number {
  return Math.max(1, Math.floor(limitBytes / (cols * SCROLLBACK_CELL_BYTES + SCROLLBACK_ROW_BYTES)));
}
