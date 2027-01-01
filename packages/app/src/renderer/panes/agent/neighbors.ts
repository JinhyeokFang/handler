import { osName } from "@handler/shared/os-name";
import { isAbsolutePath, lastPart } from "@handler/shared/talk/home";
import { tr } from "@handler/shared/i18n";
import { ticketNamed } from "@handler/shared/links";
import type { HandlerBridge } from "../../bridge.js";
import { machineOf } from "../../far-panes.js";
import { PerBridge } from "../../per-bridge.js";
import { store } from "../../store.js";

export interface Neighbor {
  paneId: string;
  name: string;
  status: string;
  why: string;
  ticket: boolean;
}

interface RepoInfo {
  repo: string | null;
  ticket: string | null;
}

const TTL_MS = 5 * 60_000;
const caches = new PerBridge(() => new Map<string, { at: number; info: Promise<RepoInfo> }>());

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function repoInfo(bridge: HandlerBridge, cwd: string): Promise<RepoInfo> {
  const cache = caches.of(bridge);
  const hit = cache.get(cwd);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.info;
  const info = (async () => {
    const [common, git] = await Promise.all([
      bridge.runStatus(osName === "windows" ? "git rev-parse --path-format=absolute --git-common-dir" : `git -C ${shellQuote(cwd)} rev-parse --path-format=absolute --git-common-dir 2>/dev/null`, 5, { workspace_id: null, tab_id: null, pane_id: null, pane_cwd: cwd }).catch(() => null),
      bridge.gitInfo(cwd).catch(() => null),
    ]);
    const repo = common && isAbsolutePath(common) ? common.replace(/[\\/]\.git[\\/]?$/, "") : null;
    return { repo, ticket: ticketNamed(store.config.links, git?.branch) };
  })();
  cache.set(cwd, { at: Date.now(), info });
  return info;
}

function nameOf(paneId: string): string {
  const pane = store.pane(paneId);
  const workspace = store.workspace(pane?.workspace_id);
  const parts = [workspace?.label, pane?.label ?? pane?.terminal_title_stripped ?? null].filter((x): x is string => Boolean(x));
  return parts.length ? parts.join(" · ") : paneId;
}

export async function findNeighbors(bridge: HandlerBridge, selfPaneId: string, selfCwd: string | null): Promise<Neighbor[]> {
  if (!selfCwd) return [];
  const machine = machineOf(selfPaneId)?.id ?? "";
  const self = await repoInfo(bridge, selfCwd);
  if (!self.repo && !self.ticket) return [];
  const others = (store.snapshot?.panes ?? []).filter((p) => p.kind === "agent" && p.pane_id !== selfPaneId && (machineOf(p.pane_id)?.id ?? "") === machine && (p.cwd ?? p.foreground_cwd));
  const found = await Promise.all(
    others.map(async (pane): Promise<Neighbor | null> => {
      const info = await repoInfo(bridge, (pane.cwd ?? pane.foreground_cwd)!);
      const sameTicket = Boolean(self.ticket && info.ticket === self.ticket);
      const sameRepo = Boolean(self.repo && info.repo === self.repo);
      if (!sameTicket && !sameRepo) return null;
      const repoName = (self.repo ? lastPart(self.repo) : "");
      return { paneId: pane.pane_id, name: nameOf(pane.pane_id), status: pane.agent_status, why: sameTicket ? tr("chat.same_ticket", { ticket: self.ticket }) : tr("chat.same_repository", { repoName }), ticket: sameTicket };
    }),
  );
  return found
    .filter((n): n is Neighbor => n !== null)
    .sort((a, b) => Number(b.ticket) - Number(a.ticket) || a.name.localeCompare(b.name))
    .slice(0, 8);
}
