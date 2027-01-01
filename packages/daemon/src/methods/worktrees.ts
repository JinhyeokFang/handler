import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { worktreeHome, hasTool, loadConfig, missingTool, os, type WorkspaceInfo } from "@handler/shared";
import type { Daemon, Params } from "../daemon.js";
import { ApiFailure, leafPaneIds, type WorkspaceState } from "../state.js";
import { findWorkspace, optBool, optStr, reqStr } from "./params.js";

const execFileAsync = promisify(execFile);

export interface WorktreeMembership {
  repo_key: string;
  repo_name: string;
  repo_root: string;
  checkout_path: string;
  is_linked_worktree: boolean;
}

interface Source {
  workspaceId: string | null;
  checkoutPath: string;
  repoRoot: string;
  repoKey: string;
  repoName: string;
}

interface Entry {
  path: string;
  branch: string | null;
  isBare: boolean;
  isDetached: boolean;
  isPrunable: boolean;
  lockReason: string | null;
}

export function canonical(path: string): string {
  try {
    return os.name === "windows" ? realpathSync.native(path) : realpathSync(path);
  } catch {
    return path;
  }
}

function expandTilde(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return path;
}

function absoluteUserPath(path: string): string {
  const expanded = expandTilde(path);
  return isAbsolute(expanded) ? expanded : resolve(process.cwd(), expanded);
}

function gitArgs(repoRoot: string, trust: boolean): string[] {
  return [...(trust ? ["-c", `safe.directory=${repoRoot}`] : []), "-C", repoRoot];
}

export async function git(repoRoot: string, trust: boolean, args: string[]): Promise<{ ok: boolean; stdout: string; message: string }> {
  if (!hasTool("git")) return { ok: false, stdout: "", message: missingTool("git") };
  try {
    const { stdout } = await execFileAsync("git", [...gitArgs(repoRoot, trust), ...args], { env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" }, maxBuffer: 256 * 1024 * 1024 });
    return { ok: true, stdout, message: "" };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; code?: number };
    const message = (e.stderr ?? "").trim() || (e.stdout ?? "").trim() || `git failed with status ${e.code ?? "unknown"}`;
    return { ok: false, stdout: e.stdout ?? "", message };
  }
}

export async function gitSpace(cwd: string, trust = false): Promise<WorktreeMembership | null> {
  const top = await git(cwd, trust, ["rev-parse", "--show-toplevel", "--git-common-dir"]);
  if (!top.ok) return null;
  const [checkout, common] = top.stdout.trim().split("\n");
  if (!checkout || !common) return null;
  const repoKey = canonical(isAbsolute(common) ? common : resolve(cwd, common));
  const repoRoot = basename(repoKey) === ".git" ? dirname(repoKey) : repoKey;
  return {
    repo_key: repoKey,
    repo_name: basename(repoRoot),
    repo_root: repoRoot,
    checkout_path: resolve(checkout),
    is_linked_worktree: canonical(checkout) !== canonical(repoRoot),
  };
}

function parsePorcelain(text: string): Entry[] {
  const entries: Entry[] = [];
  let current: Entry | null = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("worktree ")) {
      current = { path: resolve(line.slice("worktree ".length)), branch: null, isBare: false, isDetached: false, isPrunable: false, lockReason: null };
      entries.push(current);
    } else if (!current) continue;
    else if (line.startsWith("branch ")) current.branch = line.slice("branch ".length).replace(/^refs\/heads\//, "");
    else if (line === "bare") current.isBare = true;
    else if (line === "detached") current.isDetached = true;
    else if (line.startsWith("prunable")) current.isPrunable = true;
    else if (line === "locked" || line.startsWith("locked ")) current.lockReason = line.slice("locked ".length);
  }
  return entries;
}

export async function worktreeRemovalBlocker(repoRoot: string, checkout: string, force: boolean, trust: boolean): Promise<string | null> {
  const listed = await git(repoRoot, trust, ["worktree", "list", "--porcelain"]);
  if (!listed.ok) return listed.message;
  const key = canonical(checkout);
  const entry = parsePorcelain(listed.stdout).find((e) => canonical(e.path) === key);
  if (!entry) return `'${checkout}' is not a working tree`;
  if (entry.isBare || key === canonical(repoRoot)) return `'${checkout}' is a main working tree`;
  if (entry.lockReason !== null) return `cannot remove a locked working tree${entry.lockReason ? `, lock reason: ${entry.lockReason}` : ""}; unlock it first`;
  if (force || !existsSync(checkout)) return null;
  const staged = await git(checkout, trust, ["ls-files", "--stage"]);
  if (!staged.ok) return staged.message;
  if (staged.stdout.split("\n").some((line) => line.startsWith("160000 "))) return "working trees containing submodules cannot be moved or removed";
  const status = await git(checkout, trust, ["status", "--porcelain", "--ignore-submodules=none"]);
  if (!status.ok) return status.message;
  return status.stdout.trim().length > 0 ? `'${checkout}' contains modified or untracked files, use --force to delete it` : null;
}

export function branchSlug(branch: string): string {
  const name = branch.normalize("NFC");
  let slug = "";
  let lastDash = false;
  for (const ch of name) {
    if (/[\p{L}\p{N}\p{M}]/u.test(ch)) {
      slug += ch.toLowerCase();
      lastDash = false;
    } else if (!lastDash) {
      slug += "-";
      lastDash = true;
    }
  }
  const trimmed = slug.replace(/^-+|-+$/g, "");
  const base = trimmed.length > 0 ? trimmed : "worktree";
  if (!/[^\p{L}\p{N}\p{M}\x00-\x7f]/u.test(name)) return base;
  return `${base}-${createHash("sha256").update(name).digest("hex").slice(0, 8)}`;
}

function generatedBranch(seed: number): string {
  const adjectives = ["brave", "calm", "clear", "green", "lucky", "quiet", "rapid", "silver"];
  const nouns = ["river", "cloud", "field", "forest", "harbor", "meadow", "stone", "valley"];
  const adjective = adjectives[seed % adjectives.length]!;
  const noun = nouns[Math.floor(seed / adjectives.length) % nouns.length]!;
  return `worktree/${adjective}-${noun}-${(seed & 0xffff).toString(16).padStart(4, "0")}`;
}

function worktreeDirectory(): string {
  try {
    const value = (loadConfig().config as unknown as { worktrees?: { directory?: string } }).worktrees?.directory;
    if (value) return expandTilde(value);
  } catch {
    return worktreeHome();
  }
  return worktreeHome();
}

export function registerWorktreeMethods(daemon: Daemon): void {
  const membership = daemon.workspaceWorktrees;

  const workspaceInfoWithWorktree = (workspace: WorkspaceState): WorkspaceInfo => daemon.workspaceInfo(workspace);

  const setMembership = (workspaceId: string, space: WorktreeMembership, emitUpdate: boolean) => {
    const current = membership.get(workspaceId);
    if (current && JSON.stringify(current) === JSON.stringify(space)) return;
    membership.set(workspaceId, space);
    const workspace = daemon.state.workspaces.find((w) => w.id === workspaceId);
    if (emitUpdate && workspace) daemon.publish("workspace_updated", { workspace: daemon.workspaceInfo(workspace) });
  };

  const openWorkspaceFor = (checkout: string): WorkspaceState | null => {
    const key = canonical(checkout);
    return (
      daemon.state.workspaces.find((w) => {
        const space = membership.get(w.id);
        if (space) return canonical(space.checkout_path) === key;
        const root = w.tabs[0] ? daemon.state.panes.get(w.tabs[0].rootPaneId) : undefined;
        return canonical(root?.cwd ?? w.identityCwd) === key;
      }) ?? null
    );
  };

  const parentWorkspaceOf = (space: WorktreeMembership): WorkspaceState | null =>
    daemon.state.workspaces.find((workspace) => {
      const own = membership.get(workspace.id);
      return own?.repo_key === space.repo_key && !own.is_linked_worktree;
    }) ?? openWorkspaceFor(space.repo_root);

  const resolveSource = async (params: Params, allowLinked: boolean, trust: boolean): Promise<Source> => {
    const workspaceId = optStr(params, "workspace_id");
    const cwd = optStr(params, "cwd");
    if (workspaceId !== null && cwd !== null) throw new ApiFailure("invalid_request", "only one of workspace_id or cwd may be supplied");
    let workspace: WorkspaceState | null = null;
    let lookup: string;
    if (cwd !== null) lookup = absoluteUserPath(cwd);
    else {
      workspace = workspaceId !== null ? findWorkspace(daemon, workspaceId) : daemon.state.focusedWorkspace();
      if (!workspace) {
        if (workspaceId !== null) throw new ApiFailure("workspace_not_found", `workspace ${workspaceId} not found`);
        throw new ApiFailure("invalid_request", "workspace_id or cwd is required when no workspace is active");
      }
      const known = membership.get(workspace.id);
      if (known) lookup = known.checkout_path;
      else {
        const root = workspace.tabs[0] ? daemon.state.panes.get(workspace.tabs[0].rootPaneId) : undefined;
        lookup = root?.cwd ?? workspace.identityCwd;
      }
    }
    const space = await gitSpace(lookup, trust);
    if (!space) {
      throw new ApiFailure(
        "not_git_worktree",
        workspace ? "Handler worktree actions require a workspace inside a Git work tree" : "Handler worktree actions require a path inside a Git work tree",
      );
    }
    let sourceWorkspaceId = workspace?.id ?? null;
    let checkoutPath = space.checkout_path;
    if (space.is_linked_worktree) {
      if (!allowLinked) throw new ApiFailure("linked_worktree_source", "New and open worktree actions start from the repo parent workspace.");
      sourceWorkspaceId = null;
      checkoutPath = space.repo_root;
    } else if (cwd !== null) sourceWorkspaceId = parentWorkspaceOf(space)?.id ?? null;
    return { workspaceId: sourceWorkspaceId, checkoutPath, repoRoot: space.repo_root, repoKey: space.repo_key, repoName: space.repo_name };
  };

  const listEntries = async (source: Source, trust: boolean): Promise<Entry[]> => {
    const out = await git(source.repoRoot, trust, ["worktree", "list", "--porcelain"]);
    if (!out.ok) throw new ApiFailure("worktree_list_failed", out.message);
    return parsePorcelain(out.stdout);
  };

  const entryInfo = (source: Source, entry: Entry) => {
    const info: Record<string, unknown> = { path: entry.path };
    if (entry.branch !== null) info.branch = entry.branch;
    Object.assign(info, {
      is_bare: entry.isBare,
      is_detached: entry.isDetached,
      is_prunable: entry.isPrunable,
      is_linked_worktree: canonical(entry.path) !== canonical(source.repoRoot),
    });
    const open = openWorkspaceFor(entry.path);
    if (open) info.open_workspace_id = open.id;
    info.label = source.repoName;
    return info;
  };

  const sourceInfo = (source: Source) => {
    const info: Record<string, unknown> = { repo_key: source.repoKey, repo_name: source.repoName, repo_root: source.repoRoot, source_checkout_path: source.checkoutPath };
    if (source.workspaceId !== null) info.source_workspace_id = source.workspaceId;
    return info;
  };

  const openCheckout = (source: Source, path: string, label: string | null, focus: boolean, branch: string | null) => {
    const opened = daemon.openPane({ placement: "workspace", cwd: path, focus, workspaceLabel: label });
    const space: WorktreeMembership = {
      repo_key: source.repoKey,
      repo_name: source.repoName,
      repo_root: source.repoRoot,
      checkout_path: path,
      is_linked_worktree: canonical(path) !== canonical(source.repoRoot),
    };
    setMembership(opened.workspace.id, space, false);
    const parent = source.workspaceId === null ? null : findWorkspace(daemon, source.workspaceId);
    if (parent) {
      const { cwd: _cwd, ...inherited } = parent.settings;
      opened.workspace.settings = inherited;
    }
    if (source.workspaceId !== null) setMembership(source.workspaceId, { ...space, checkout_path: source.checkoutPath, is_linked_worktree: false }, true);
    const worktree = {
      path,
      ...(branch !== null ? { branch } : {}),
      is_bare: false,
      is_detached: branch === null,
      is_prunable: false,
      is_linked_worktree: space.is_linked_worktree,
      open_workspace_id: opened.workspace.id,
      label: source.repoName,
    };
    return { opened, worktree };
  };

  daemon.registerMethods({
    "worktree.list": async (params) => {
      const trust = optBool(params, "trust_repository");
      const source = await resolveSource(params, true, trust);
      const entries = await listEntries(source, trust);
      return { type: "worktree_list", source: sourceInfo(source), worktrees: entries.map((e) => entryInfo(source, e)) };
    },

    "worktree.create": async (params) => {
      const trust = optBool(params, "trust_repository");
      const branch = (optStr(params, "branch") ?? generatedBranch(Date.now() * 1000)).trim();
      if (branch.length === 0) throw new ApiFailure("invalid_request", "branch is required");
      const base = optStr(params, "base") ?? "HEAD";
      const source = await resolveSource(params, false, trust);
      const pathRaw = optStr(params, "path");
      const checkout = pathRaw !== null ? absoluteUserPath(pathRaw) : join(worktreeDirectory(), source.repoName, branchSlug(branch));
      mkdirSync(dirname(checkout), { recursive: true });
      const exists = await git(source.repoRoot, trust, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
      const add = exists.ok
        ? await git(source.repoRoot, trust, ["worktree", "add", checkout, branch])
        : await git(source.repoRoot, trust, ["worktree", "add", "-b", branch, checkout, base]);
      if (!add.ok) throw new ApiFailure("worktree_create_failed", add.message);
      const { opened, worktree } = openCheckout(source, checkout, optStr(params, "label"), optBool(params, "focus"), branch);
      const workspace = workspaceInfoWithWorktree(opened.workspace);
      daemon.publish("worktree_created", { workspace, worktree });
      return { type: "worktree_created", workspace, tab: daemon.tabInfo(opened.tab), root_pane: daemon.paneInfo(opened.pane), worktree };
    },

    "worktree.open": async (params) => {
      const trust = optBool(params, "trust_repository");
      const branchRaw = optStr(params, "branch");
      const pathRaw = optStr(params, "path");
      if ((branchRaw === null) === (pathRaw === null)) throw new ApiFailure("invalid_request", "exactly one of path or branch is required");
      const source = await resolveSource(params, false, trust);
      const entries = await listEntries(source, trust);
      const target = pathRaw !== null ? canonical(absoluteUserPath(pathRaw)) : null;
      const entry = entries.find((e) => (target !== null ? canonical(e.path) === target : e.branch === branchRaw));
      if (!entry || entry.isBare || entry.isPrunable) throw new ApiFailure("worktree_not_found", "worktree cannot be opened");
      const already = openWorkspaceFor(entry.path);
      if (already) {
        const workspace = workspaceInfoWithWorktree(already);
        const tab = daemon.state.activeTab(already);
        const worktree = entryInfo(source, entry);
        if (optBool(params, "focus")) daemon.state.focusWorkspace(already.id);
        daemon.publish("worktree_opened", { already_open: true, workspace, worktree });
        return { type: "worktree_opened", already_open: true, workspace, tab: daemon.tabInfo(tab), root_pane: daemon.paneInfo(daemon.state.pane(tab.rootPaneId)), worktree };
      }
      const { opened, worktree } = openCheckout(source, entry.path, optStr(params, "label"), optBool(params, "focus"), entry.branch);
      const workspace = workspaceInfoWithWorktree(opened.workspace);
      daemon.publish("worktree_opened", { already_open: false, workspace, worktree });
      return { type: "worktree_opened", already_open: false, workspace, tab: daemon.tabInfo(opened.tab), root_pane: daemon.paneInfo(opened.pane), worktree };
    },

    "worktree.remove": async (params) => {
      const trust = optBool(params, "trust_repository");
      const force = optBool(params, "force");
      const workspaceRaw = reqStr(params, "workspace_id");
      const workspace = findWorkspace(daemon, workspaceRaw);
      if (!workspace) throw new ApiFailure("workspace_not_found", `workspace ${workspaceRaw} not found`);
      const space = membership.get(workspace.id) ?? (await gitSpace(workspace.identityCwd, trust));
      if (!space || !space.is_linked_worktree) throw new ApiFailure("not_linked_worktree", "workspace is not a linked worktree checkout");
      const blocker = await worktreeRemovalBlocker(space.repo_root, space.checkout_path, force, trust);
      if (blocker !== null) throw new ApiFailure("worktree_remove_failed", blocker);
      const info = daemon.workspaceInfo(workspace);
      const restarts = await Promise.all(daemon.workspacePanes(workspace).map((pane) => daemon.stopPaneProgram(pane.id)));
      const removed = await git(space.repo_root, trust, ["worktree", "remove", ...(force ? ["--force"] : []), space.checkout_path]);
      if (!removed.ok) {
        for (const restart of restarts) restart();
        throw new ApiFailure("worktree_remove_failed", removed.message);
      }
      for (const id of workspace.tabs.flatMap((t) => leafPaneIds(t.root))) daemon.killTerminal(id);
      if (daemon.state.workspaces.includes(workspace)) {
        daemon.state.closeWorkspace(workspace.id);
        daemon.publish("workspace_closed", { workspace_id: workspace.id, workspace: info });
      }
      membership.delete(workspace.id);
      const worktree = { path: space.checkout_path, is_bare: false, is_detached: false, is_prunable: false, is_linked_worktree: true, label: space.repo_name };
      daemon.publish("worktree_removed", { forced: force, workspace_id: workspace.id, workspace: info, worktree });
      daemon.scheduleSave();
      return { type: "worktree_removed", forced: force, path: space.checkout_path, workspace_id: workspace.id };
    },
  });
}
