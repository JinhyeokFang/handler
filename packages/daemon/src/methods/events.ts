import { subscriptionTypeOf, type EventEnvelope, type PaneInfo, type ReadSource } from "@handler/shared";
import type { Daemon, Params } from "../daemon.js";
import { rustRegex } from "../plugins/rust-regex.js";
import { ApiFailure } from "../state.js";
import { clientGone, optBool, optNum, reqEnum, reqStr, requirePane } from "./params.js";

const POLL_MS = 100;
const SOURCES = ["visible", "recent", "recent_unwrapped", "detection"] as const;

const LIFECYCLE = new Set([
  "workspace.created",
  "workspace.updated",
  "workspace.metadata_updated",
  "workspace.renamed",
  "workspace.moved",
  "workspace.reordered",
  "workspace.closed",
  "workspace.focused",
  "worktree.created",
  "worktree.opened",
  "worktree.removed",
  "tab.created",
  "tab.closed",
  "tab.focused",
  "tab.renamed",
  "tab.moved",
  "pane.created",
  "pane.closed",
  "pane.updated",
  "pane.focused",
  "pane.moved",
  "pane.exited",
  "pane.agent_detected",
  "layout.updated",
]);

interface Matcher {
  kind: "substring" | "regex";
  value: string;
  regex: RegExp | null;
}

function parseMatcher(raw: unknown): Matcher {
  if (!raw || typeof raw !== "object") throw new ApiFailure("invalid_request", "invalid request: missing field `match`");
  const match = raw as Params;
  const kind = reqEnum(match, "type", ["substring", "regex"] as const);
  const value = reqStr(match, "value");
  if (kind === "substring") return { kind, value, regex: null };
  try {
    return { kind, value, regex: rustRegex(value) };
  } catch (err) {
    throw new ApiFailure("invalid_regex", (err as Error).message);
  }
}

function matchOutput(text: string, matcher: Matcher): string | null {
  for (const line of text.split("\n")) {
    if (matcher.regex ? matcher.regex.test(line) : line.includes(matcher.value)) return line;
  }
  return null;
}

function outputReadSource(source: ReadSource): ReadSource {
  return source === "recent" ? "recent_unwrapped" : source;
}

async function readPane(daemon: Daemon, paneId: string, source: ReadSource, lines: number | null, stripAnsi: boolean) {
  const result = await daemon.dispatch("pane.read", { pane_id: paneId, source, lines, format: "text", strip_ansi: stripAnsi }, { clientId: null });
  return result.read as { pane_id: string; workspace_id: string; tab_id: string; text: string; revision: number };
}

function contentStamp(daemon: Daemon, paneId: string): string | null {
  const terminal = daemon.terminals.get(requirePane(daemon, paneId).id);
  return terminal ? [terminal.pid, terminal.revision, terminal.cols, terminal.rows, terminal.scrollOffset].join(" ") : null;
}

export interface Subscriber {
  onEvent(event: EventEnvelope): EventEnvelope[];
  onOutput(paneId: string, data: string): EventEnvelope[];
  poll(): Promise<EventEnvelope[]>;
  close(): void;
}

export async function createSubscriber(daemon: Daemon, params: Params): Promise<{ subscriber: Subscriber; initial: EventEnvelope[] }> {
  const raw = params.subscriptions;
  if (!Array.isArray(raw)) throw new ApiFailure("invalid_request", "invalid request: missing field `subscriptions`");
  const lifecycle = new Set<string>();
  const outputPanes = new Set<string>();
  const matchers: { paneId: string; source: ReadSource; lines: number | null; stripAnsi: boolean; matcher: Matcher; matching: boolean; stamp: string | null }[] = [];
  const statusWatchers: { paneId: string; filter: string | null }[] = [];
  const scrollWatchers: { paneId: string; last: string }[] = [];
  const initial: EventEnvelope[] = [];
  for (const entry of raw as Params[]) {
    const type = typeof entry?.type === "string" ? entry.type : "";
    if (LIFECYCLE.has(type)) lifecycle.add(type);
    else if (type === "pane.output") outputPanes.add(reqStr(entry, "pane_id"));
    else if (type === "pane.output_matched") {
      const paneId = reqStr(entry, "pane_id");
      const source = reqEnum(entry, "source", SOURCES) as ReadSource;
      const matcher = parseMatcher(entry.match);
      const lines = optNum(entry, "lines");
      const stripAnsi = optBool(entry, "strip_ansi", true);
      await readPane(daemon, paneId, source, lines, stripAnsi);
      matchers.push({ paneId, source, lines, stripAnsi, matcher, matching: false, stamp: null });
    } else if (type === "pane.agent_status_changed") {
      const pane = daemon.paneInfo(requirePane(daemon, reqStr(entry, "pane_id")));
      const filter = typeof entry.agent_status === "string" ? entry.agent_status : null;
      statusWatchers.push({ paneId: pane.pane_id, filter });
      if (filter !== null && filter === pane.agent_status) initial.push(statusEvent(pane));
    } else if (type === "pane.scroll_changed") {
      const pane = daemon.paneInfo(requirePane(daemon, reqStr(entry, "pane_id")));
      scrollWatchers.push({ paneId: pane.pane_id, last: JSON.stringify(pane.scroll ?? null) });
    } else {
      throw new ApiFailure("invalid_request", `invalid request: unknown variant \`${type}\``);
    }
  }

  const subscriber: Subscriber = {
    onEvent(event) {
      const out: EventEnvelope[] = [];
      if (lifecycle.has(subscriptionTypeOf(event.event))) out.push(event);
      if (event.event === "pane_agent_status_changed") {
        for (const watcher of statusWatchers) {
          if (event.data.pane_id !== watcher.paneId) continue;
          const status = event.data.agent_status as string;
          if (watcher.filter === null || watcher.filter === status) {
            const { type: _type, ...rest } = event.data;
            out.push({ event: "pane.agent_status_changed", data: rest });
          }
        }
      }
      return out;
    },
    onOutput(paneId, data) {
      return outputPanes.has(paneId) ? [{ event: "pane_output", data: { type: "pane_output", pane_id: paneId, data } }] : [];
    },
    async poll() {
      const out: EventEnvelope[] = [];
      for (const watcher of matchers) {
        let read;
        try {
          const stamp = contentStamp(daemon, watcher.paneId);
          if (stamp !== null && stamp === watcher.stamp) continue;
          watcher.stamp = stamp;
          read = await readPane(daemon, watcher.paneId, outputReadSource(watcher.source), watcher.lines, watcher.stripAnsi);
        } catch {
          continue;
        }
        const line = matchOutput(read.text, watcher.matcher);
        if (line === null) watcher.matching = false;
        else if (!watcher.matching) {
          watcher.matching = true;
          out.push({ event: "pane.output_matched", data: { pane_id: read.pane_id, matched_line: line, read } });
        }
      }
      for (const watcher of scrollWatchers) {
        const pane = daemon.state.panes.get(watcher.paneId);
        if (!pane) continue;
        const info = daemon.paneInfo(pane);
        const scroll = JSON.stringify(info.scroll ?? null);
        if (scroll !== watcher.last) {
          watcher.last = scroll;
          out.push({ event: "pane.scroll_changed", data: { pane_id: pane.id, workspace_id: pane.workspaceId, scroll: info.scroll } });
        }
      }
      return out;
    },
    close() {},
  };
  return { subscriber, initial };
}

function statusEvent(pane: PaneInfo): EventEnvelope {
  const data: Record<string, unknown> = { pane_id: pane.pane_id, workspace_id: pane.workspace_id, agent_status: pane.agent_status };
  for (const key of ["agent", "title", "display_agent", "state_labels"] as const) if (pane[key] !== undefined) data[key] = pane[key];
  return { event: "pane.agent_status_changed", data };
}

export const SUBSCRIPTION_POLL_MS = POLL_MS;

export function registerEventMethods(daemon: Daemon): void {
  daemon.registerMethods({
    "pane.wait_for_output": async (params, { gone }) => {
      const paneId = reqStr(params, "pane_id");
      const source = reqEnum(params, "source", SOURCES) as ReadSource;
      const matcher = parseMatcher(params.match);
      const lines = optNum(params, "lines");
      const stripAnsi = optBool(params, "strip_ansi", true);
      const timeout = optNum(params, "timeout_ms");
      const deadline = timeout === null ? null : Date.now() + timeout;
      for (let seen: string | null = null; !gone?.(); ) {
        const stamp = contentStamp(daemon, paneId);
        if (stamp === null || stamp !== seen) {
          seen = stamp;
          const read = await readPane(daemon, paneId, outputReadSource(source), lines, stripAnsi);
          const line = matchOutput(read.text, matcher);
          if (line !== null) return { type: "output_matched", pane_id: read.pane_id, revision: read.revision, matched_line: line, read };
        }
        if (deadline !== null && Date.now() >= deadline) throw new ApiFailure("timeout", "timed out waiting for output match");
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
      throw clientGone();
    },
  });
}
