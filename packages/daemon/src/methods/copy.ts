import { cellsOf, findAll, isBlank, moveWord, paragraphRow, selectionText, type TextPoint, type TextScreen } from "@handler/shared/copy-text";
import type { Daemon, Params } from "../daemon.js";
import { ApiFailure } from "../state.js";
import type { PaneTerminal } from "../terminal.js";
import { optNum, reqEnum, reqNum, reqStr, requirePane } from "./params.js";

const MAX_QUERY_BYTES = 4096;
const MAX_RETURNED_MATCHES = 1024;
const MOTIONS = [
  "line_end",
  "first_non_blank",
  "next_word_start",
  "previous_word_start",
  "next_word_end",
  "next_big_word_start",
  "previous_big_word_start",
  "next_big_word_end",
  "previous_paragraph",
  "next_paragraph",
] as const;

function point(params: Params, key: string): TextPoint {
  const raw = params[key] as Params | undefined;
  if (!raw || typeof raw !== "object") throw new ApiFailure("invalid_request", `invalid request: missing field \`${key}\``);
  return { row: reqNum(raw, "row"), col: reqNum(raw, "col") };
}

export function contentRevision(terminal: PaneTerminal): number {
  return terminal.revision * 2;
}

function screenOf(terminal: PaneTerminal): TextScreen {
  return { cols: terminal.cols, buffer: terminal.whole().buffer.active };
}

function checkRevision(terminal: PaneTerminal, expected: number | null, required = false): void {
  if (expected === null && !required) return;
  if (expected !== contentRevision(terminal)) throw new ApiFailure("stale_content", "pane content changed");
}

export function registerCopyMethods(daemon: Daemon): void {
  const terminalFor = (params: Params, missingMessage: (id: string) => ApiFailure) => {
    const requested = reqStr(params, "pane_id");
    let pane;
    try {
      pane = requirePane(daemon, requested);
    } catch {
      throw missingMessage(requested);
    }
    const terminal = daemon.terminals.get(pane.id);
    if (!terminal) throw missingMessage(requested);
    return { requested, terminal };
  };

  daemon.registerMethods({
    "pane.selection.read": async (params) => {
      const { requested, terminal } = terminalFor(params, (id) => new ApiFailure("pane_not_found", `pane not found: ${id}`));
      await terminal.flush();
      checkRevision(terminal, optNum(params, "content_revision"));
      const text = selectionText(screenOf(terminal), point(params, "anchor"), point(params, "cursor"));
      if (text === null) throw new ApiFailure("selection_unavailable", "selection text is unavailable");
      return { type: "pane_selection", pane_id: requested, text };
    },

    "pane.copy_motion": async (params) => {
      const { requested, terminal } = terminalFor(params, (id) => new ApiFailure("pane_not_found", `pane ${id} not found`));
      await terminal.flush();
      checkRevision(terminal, optNum(params, "content_revision"));
      const cursor = point(params, "cursor");
      const motion = reqEnum(params, "motion", MOTIONS);
      let target: TextPoint;
      if (motion === "line_end" || motion === "first_non_blank") {
        const cells = cellsOf(screenOf(terminal), cursor.row);
        if (cells === null) throw new ApiFailure("copy_motion_unavailable", "terminal row is unavailable");
        const width = Math.max(1, terminal.cols);
        const filled = cells.filter((cell) => !isBlank(cell.text));
        const col = (motion === "line_end" ? filled.at(-1) : filled[0])?.col ?? 0;
        target = { row: cursor.row, col: Math.min(col, width - 1) };
      } else if (motion === "previous_paragraph" || motion === "next_paragraph") {
        const row = paragraphRow(screenOf(terminal), cursor.row, motion === "previous_paragraph" ? -1 : 1);
        target = { row: row ?? cursor.row, col: cursor.col };
      } else target = moveWord(screenOf(terminal), cursor, motion) ?? cursor;
      return { type: "pane_copy_motion", pane_id: requested, cursor: target, content_revision: contentRevision(terminal) };
    },

    "pane.copy_search": async (params) => {
      const { requested, terminal } = terminalFor(params, (id) => new ApiFailure("pane_not_found", `pane ${id} not found`));
      const query = reqStr(params, "query");
      if (Buffer.byteLength(query) > MAX_QUERY_BYTES) throw new ApiFailure("query_too_large", "copy search query is too large");
      await terminal.flush();
      checkRevision(terminal, reqNum(params, "content_revision"), true);
      const cursor = point(params, "cursor");
      const direction = reqEnum(params, "direction", ["forward", "backward"] as const);
      const previousRaw = params.previous as Params | null | undefined;
      const previous = previousRaw ? { start: point(previousRaw, "start"), end: point(previousRaw, "end") } : null;
      const all = findAll(screenOf(terminal), query);
      const before = (a: TextPoint, b: TextPoint) => a.row < b.row || (a.row === b.row && a.col < b.col);
      let currentGlobal: number | null = null;
      if (all.length > 0) {
        if (direction === "forward") {
          const origin = previous?.end ?? cursor;
          currentGlobal = Math.max(0, all.findIndex((match) => before(origin, match.start)));
        } else {
          const origin = previous?.start ?? cursor;
          const index = all.findLastIndex((match) => before(match.end, origin));
          currentGlobal = index < 0 ? all.length - 1 : index;
        }
      }
      const windowStart = currentGlobal === null ? 0 : Math.max(0, Math.min(currentGlobal - Math.floor(MAX_RETURNED_MATCHES / 2), all.length - MAX_RETURNED_MATCHES));
      const matches = all.slice(windowStart, windowStart + MAX_RETURNED_MATCHES);
      const result: { type: string; [key: string]: unknown } = { type: "pane_copy_search", pane_id: requested, content_revision: contentRevision(terminal), matches, total: all.length };
      if (currentGlobal !== null) {
        result.current = currentGlobal - windowStart;
        result.current_global = currentGlobal;
      }
      return result;
    },

    "events.subscribe": () => {
      throw new ApiFailure("invalid_request", "events.subscribe must be the first request on an API socket connection");
    },
  });
}
