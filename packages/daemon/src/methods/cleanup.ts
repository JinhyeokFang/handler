import { tr } from "@handler/shared/i18n";
import { sep } from "node:path";
import type { Daemon } from "../daemon.js";
import type { PaneState } from "../state.js";
import { findPane, optBool, reqStr, requirePane, strArray } from "./params.js";
import { canonical, git, gitSpace, worktreeRemovalBlocker } from "./worktrees.js";

export interface CleanupWorktree {
  path: string;
  branch: string | null;
  dirty: number;
  unpushed: number;
}

export interface CleanupPlan {
  pane_id: string;
  can_close: boolean;
  reason: string | null;
  worktree: CleanupWorktree | null;
}

const countLines = (text: string) => text.split("\n").filter((line) => line.length > 0).length;

export async function cleanupWorktree(cwd: string): Promise<(CleanupWorktree & { repoRoot: string }) | null> {
  const space = await gitSpace(cwd);
  if (!space || !space.is_linked_worktree) return null;
  const path = space.checkout_path;
  const [branch, status, upstream] = await Promise.all([
    git(path, false, ["branch", "--show-current"]),
    git(path, false, ["status", "--porcelain"]),
    git(path, false, ["rev-parse", "--verify", "--quiet", "@{u}"]),
  ]);
  const commits = await git(path, false, ["rev-list", "--count", ...(upstream.ok ? ["@{u}..HEAD"] : ["HEAD", "--not", "--remotes"])]);
  if (!status.ok) throw new Error(status.message);
  if (!commits.ok) throw new Error(commits.message);
  return { path, repoRoot: space.repo_root, branch: branch.stdout.trim() || null, dirty: countLines(status.stdout), unpushed: Number(commits.stdout.trim()) };
}

export function closeBlocker(info: { agent?: string | null; agent_status: string; foreground_program?: string | null }): string | null {
  if (info.agent_status === "working") return tr("cleanup.its_working");
  if (!info.agent && info.foreground_program) return tr("cleanup.a_program_is_running", { foregroundProgram: info.foreground_program });
  return null;
}

export function registerCleanupMethods(daemon: Daemon): void {
  const running = new Set<string>();

  const paneCwd = (pane: PaneState): string => {
    const info = daemon.paneInfo(pane);
    return info.foreground_cwd ?? info.cwd ?? pane.cwd;
  };

  const blockerFor = (pane: PaneState): string | null => (running.has(pane.id) ? tr("cleanup.its_already_closing") : closeBlocker(daemon.paneInfo(pane)));

  const usedByOthers = (path: string, paneId: string): boolean => {
    const root = canonical(path);
    return [...daemon.state.panes.values()].some((pane) => {
      if (pane.id === paneId) return false;
      return [pane.cwd, paneCwd(pane)].map(canonical).some((cwd) => cwd === root || cwd.startsWith(root + sep));
    });
  };

  const plan = async (paneId: string): Promise<CleanupPlan> => {
    const pane = findPane(daemon, paneId);
    if (!pane) return { pane_id: paneId, can_close: false, reason: tr("cleanup.the_pane_doesnt_exist"), worktree: null };
    const reason = blockerFor(pane);
    const found = await cleanupWorktree(paneCwd(pane)).catch(() => null);
    const worktree = found && { path: found.path, branch: found.branch, dirty: found.dirty, unpushed: found.unpushed };
    return { pane_id: paneId, can_close: reason === null, reason, worktree };
  };

  const worktreeBlocker = async (path: string, paneId: string): Promise<string | null> => {
    const found = await cleanupWorktree(path);
    if (!found) return tr("cleanup.this_worktree_cant_be_deleted");
    if (found.dirty > 0) return tr("cleanup.the_worktree_was_kept_because_it", { dirty: found.dirty });
    if (found.unpushed > 0) return tr("cleanup.the_worktree_was_kept_because_it_2", { unpushed: found.unpushed });
    if (usedByOthers(found.path, paneId)) return tr("cleanup.the_worktree_was_kept_because_another");
    return worktreeRemovalBlocker(found.repoRoot, found.path, false, false);
  };

  daemon.registerMethods({
    "cleanup.plan": async (params) => ({ type: "cleanup_plan", plans: await Promise.all(strArray(params, "pane_ids", true).map(plan)) }),

    "cleanup.run": async (params) => {
      const pane = requirePane(daemon, reqStr(params, "pane_id"));
      const result = (closed: boolean, removed: boolean, error: string | null) => ({ type: "cleanup_result", pane_id: pane.id, closed, worktree_removed: removed, error });
      const blocked = blockerFor(pane);
      if (blocked !== null) return result(false, false, blocked);
      running.add(pane.id);
      try {
        const worktree = optBool(params, "remove_worktree") ? await cleanupWorktree(paneCwd(pane)).catch(() => null) : null;
        const changed = closeBlocker(daemon.paneInfo(pane));
        if (changed !== null) return result(false, false, changed);
        daemon.closedTabs.rememberTab(daemon.state.tab(pane.tabId), pane.id);
        await daemon.stopPaneProgram(pane.id);
        if (daemon.state.panes.has(pane.id)) daemon.closePane(pane.id);
        if (!optBool(params, "remove_worktree")) return result(true, false, null);
        if (!worktree) return result(true, false, tr("cleanup.this_worktree_cant_be_deleted"));
        const blocker = await worktreeBlocker(worktree.path, pane.id);
        if (blocker !== null) return result(true, false, blocker);
        const removed = await git(worktree.repoRoot, false, ["worktree", "remove", worktree.path]);
        return result(true, removed.ok, removed.ok ? null : removed.message);
      } catch (err) {
        return result(!daemon.state.panes.has(pane.id), false, (err as Error).message);
      } finally {
        running.delete(pane.id);
      }
    },
  });
}
