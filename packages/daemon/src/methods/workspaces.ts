import { tr } from "@handler/shared/i18n";
import type { Daemon } from "../daemon.js";
import { patchTeamSettings } from "../team-settings.js";
import { ApiFailure, leafPaneIds } from "../state.js";
import { MAX_METADATA_TOKEN_KEYS_PER_RESOURCE, MAX_SEQUENCE_SOURCES, normalizeMetadataSource, normalizeMetadataTokens, normalizeMetadataTtl } from "../metadata.js";
import { launchEnv, optBool, optEnum, optNum, optStr, reqEnum, reqNum, reqStr, requireWorkspace, strArray, findWorkspace, workspaceNotFound } from "./params.js";

const KIND = /^[a-z][a-z0-9_-]{0,31}$/;

function workspaceKind(value: string): string {
  if (!KIND.test(value)) throw new ApiFailure("invalid_request", "invalid request: `kind` must be lowercase letters, digits, `-` or `_`");
  return value;
}

export function registerWorkspaceMethods(daemon: Daemon): void {
  const list = () => daemon.state.workspaces.map((w) => daemon.workspaceInfo(w));
  daemon.registerMethods({
    "workspace.list": () => ({ type: "workspace_list", workspaces: list() }),

    "workspace.get": (params) => ({ type: "workspace_info", workspace: daemon.workspaceInfo(requireWorkspace(daemon, reqStr(params, "workspace_id"))) }),

    "workspace.create": (params) => {
      const env = launchEnv(params);
      let cwd = optStr(params, "cwd");
      if (cwd === null) {
        const sourceId = optStr(params, "source_workspace_id");
        const source = sourceId !== null ? requireWorkspace(daemon, sourceId) : daemon.state.focusedWorkspace();
        cwd = daemon.focusedCwdIn(source);
      }
      const focus = optBool(params, "focus");
      const label = optStr(params, "label");
      const kind = workspaceKind(optStr(params, "kind") ?? "team");
      const opened = daemon.openPane({ placement: "workspace", cwd, focus, env, workspaceLabel: label, workspaceKind: kind });
      if (focus) daemon.publish("workspace_focused", { workspace_id: opened.workspace.id });
      return {
        type: "workspace_created",
        workspace: daemon.workspaceInfo(opened.workspace),
        tab: daemon.tabInfo(opened.tab),
        root_pane: daemon.paneInfo(opened.pane),
      };
    },

    "workspace.set_kind": (params) => {
      const workspace = requireWorkspace(daemon, reqStr(params, "workspace_id"));
      const kind = workspaceKind(reqStr(params, "kind"));
      if (workspace.kind !== kind) {
        daemon.state.setWorkspaceKind(workspace.id, kind);
        daemon.publish("workspace_updated", { workspace: daemon.workspaceInfo(workspace) });
        daemon.scheduleSave();
      }
      return { type: "workspace_info", workspace: daemon.workspaceInfo(workspace) };
    },

    "workspace.focus": (params) => {
      const workspace = requireWorkspace(daemon, reqStr(params, "workspace_id"));
      daemon.state.focusWorkspace(workspace.id);
      daemon.publish("workspace_focused", { workspace_id: workspace.id });
      daemon.scheduleSave();
      return { type: "workspace_info", workspace: daemon.workspaceInfo(workspace) };
    },

    "workspace.rename": (params) => {
      const workspace = requireWorkspace(daemon, reqStr(params, "workspace_id"));
      const label = reqStr(params, "label");
      daemon.state.renameWorkspace(workspace.id, label);
      daemon.scheduleSave();
      daemon.publish("workspace_renamed", { workspace_id: workspace.id, label });
      return { type: "workspace_info", workspace: daemon.workspaceInfo(workspace) };
    },

    "workspace.update_settings": (params) => {
      const workspace = requireWorkspace(daemon, reqStr(params, "workspace_id"));
      const patch = params.settings;
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new ApiFailure("invalid_request", "invalid request: missing field `settings`");
      const settings = patchTeamSettings(workspace.settings, patch as Record<string, unknown>);
      workspace.settings = settings;
      daemon.scheduleSave();
      daemon.publish("workspace_updated", { workspace: daemon.workspaceInfo(workspace) });
      return { type: "workspace_info", workspace: daemon.workspaceInfo(workspace) };
    },

    "workspace.move": (params) => {
      const workspace = requireWorkspace(daemon, reqStr(params, "workspace_id"));
      const insertIndex = reqNum(params, "insert_index");
      const workspaces = daemon.state.workspaces;
      if (insertIndex > workspaces.length) throw new ApiFailure("workspace_move_failed", `insert_index ${insertIndex} is out of bounds`);
      const from = workspaces.indexOf(workspace);
      const target = from < insertIndex ? insertIndex - 1 : insertIndex;
      const moved = from !== target;
      if (moved) {
        workspaces.splice(from, 1);
        workspaces.splice(target, 0, workspace);
        daemon.scheduleSave();
        daemon.publish("workspace_moved", { workspace_id: workspace.id, insert_index: insertIndex, workspaces: list() });
      }
      return { type: "workspace_list", workspaces: list() };
    },

    "workspace.move_block": (params) => {
      const requested = strArray(params, "workspace_ids", true);
      if (requested.length === 0) throw new ApiFailure("workspace_move_block_failed", "workspace_ids must not be empty");
      const ids: string[] = [];
      for (const raw of requested) {
        const workspace = findWorkspace(daemon, raw);
        if (!workspace) throw workspaceNotFound(raw);
        if (ids.includes(workspace.id)) throw new ApiFailure("workspace_move_block_failed", `workspace ${raw} appears more than once`);
        ids.push(workspace.id);
      }
      const beforeRaw = optStr(params, "before_workspace_id");
      let beforeId: string | null = null;
      if (beforeRaw !== null) {
        const before = findWorkspace(daemon, beforeRaw);
        if (!before) throw workspaceNotFound(beforeRaw);
        if (ids.includes(before.id)) throw new ApiFailure("workspace_move_block_failed", "before_workspace_id must not be part of workspace_ids");
        beforeId = before.id;
      }
      const workspaces = daemon.state.workspaces;
      const original = workspaces.map((w) => w.id).join(",");
      const block = ids.map((id) => workspaces.find((w) => w.id === id)!);
      const rest = workspaces.filter((w) => !ids.includes(w.id));
      const at = beforeId === null ? rest.length : rest.findIndex((w) => w.id === beforeId);
      rest.splice(at, 0, ...block);
      workspaces.splice(0, workspaces.length, ...rest);
      if (workspaces.map((w) => w.id).join(",") !== original) {
        daemon.scheduleSave();
        daemon.publish("workspace_reordered", { workspace_ids: ids, before_workspace_id: beforeId, workspaces: list() });
      }
      return { type: "workspace_list", workspaces: list() };
    },

    "workspace.report_metadata": (params) => {
      const workspaceId = reqStr(params, "workspace_id");
      const workspace = findWorkspace(daemon, workspaceId);
      if (!workspace) throw workspaceNotFound(workspaceId);
      const source = normalizeMetadataSource(reqStr(params, "source"));
      const ttl = normalizeMetadataTtl(optNum(params, "ttl_ms"));
      if (params.tokens === undefined || params.tokens === null) throw new ApiFailure("invalid_request", "invalid request: missing field `tokens`");
      const tokens = normalizeMetadataTokens(params.tokens as Record<string, unknown>);
      const seq = optNum(params, "seq");
      const entry = daemon.workspaceMetadataFor(workspace.id);
      if (!entry.sequences.isFresh(source, seq)) return { type: "ok" };
      if (entry.tokens.keyCountAfterPatch(tokens) > MAX_METADATA_TOKEN_KEYS_PER_RESOURCE) {
        throw new ApiFailure("metadata_token_limit", `workspace metadata may contain at most ${MAX_METADATA_TOKEN_KEYS_PER_RESOURCE} tokens`);
      }
      const accepted = entry.sequences.accept(source, seq);
      if (accepted === "stale") return { type: "ok" };
      if (accepted === "limit") throw new ApiFailure("metadata_sequence_source_limit", `workspace metadata may track at most ${MAX_SEQUENCE_SOURCES} sequenced sources`);
      if (entry.tokens.patch(tokens, ttl)) daemon.publish("workspace_metadata_updated", { workspace: daemon.workspaceInfo(workspace) });
      return { type: "ok" };
    },

    "workspace.close": (params) => {
      const workspace = requireWorkspace(daemon, reqStr(params, "workspace_id"));
      const closeGroup = optBool(params, "close_group");
      const space = daemon.workspaceWorktrees.get(workspace.id);
      const group = space
        ? daemon.state.workspaces.filter((w) => {
            const other = daemon.workspaceWorktrees.get(w.id);
            return w.id === workspace.id || (!space.is_linked_worktree && other !== undefined && other.repo_key === space.repo_key && other.is_linked_worktree);
          })
        : [workspace];
      const targets = closeGroup ? group : [workspace];
      if (group.length >= 2 && !closeGroup) {
        throw new ApiFailure("workspace_group_close_required", "workspace has linked worktree workspaces; use --group (close_group=true in the API) to close the group");
      }
      const infos = targets.map((w) => ({ id: w.id, info: daemon.workspaceInfo(w) }));
      for (const target of targets) {
        for (const tab of [...target.tabs].reverse()) daemon.closedTabs.rememberTab(tab);
        for (const id of daemon.state.closeWorkspace(target.id)) daemon.killTerminal(id);
        daemon.workspaceMetadata.delete(target.id);
        daemon.workspaceWorktrees.delete(target.id);
      }
      for (const { id, info } of infos) daemon.publish("workspace_closed", { workspace_id: id, workspace: info });
      daemon.scheduleSave();
      return { type: "ok" };
    },
  });
}
