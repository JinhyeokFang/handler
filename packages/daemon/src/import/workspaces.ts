import { existsSync } from "node:fs";
import { AGENT_SOURCE, workspaceId as makeWorkspaceId, type HerdrImportWorkspace } from "@handler/shared";
import { tr } from "@handler/shared/i18n";
import { planAgentResumes, startAgentResumes, type AgentResumePlan } from "../agent-resume.js";
import type { Daemon } from "../daemon.js";
import { options } from "../options.js";
import { layoutFingerprint, restoreSession, type PaneSnapshot, type SessionHistorySnapshot, type WorkspaceSnapshot } from "../persist.js";
import { automaticWorkspaceLabel, leafPaneIds, type WorkspaceState } from "../state.js";
import { realFolder, type HerdrFolder, type HerdrSession } from "./folder.js";
import type { Undo } from "./undo.js";

export interface WorkspacePlan extends HerdrImportWorkspace {
  from: HerdrSession;
  index: number;
  snapshot: WorkspaceSnapshot;
}

export interface AddedWorkspaces {
  workspaces: WorkspaceState[];
  agents: number;
  left: { what: string; why: string }[];
}

function agentOf(pane: PaneSnapshot): string | null {
  return pane.agent_session?.agent ?? pane.agent_resume?.agent ?? null;
}

export function planWorkspaces(daemon: Daemon, folder: HerdrFolder, sessions: HerdrSession[], imported: Record<string, string>): WorkspacePlan[] {
  const open = new Set(daemon.state.workspaces.map((workspace) => workspace.id));
  return sessions.flatMap((from) =>
    from.snapshot.workspaces.map((snapshot, index) => {
      const key = [realFolder(folder.dir), from.name ?? "", snapshot.id ?? String(index)].join("#");
      return {
        key,
        session: from.name,
        label: snapshot.custom_name ?? automaticWorkspaceLabel(snapshot.identity_cwd),
        cwd: snapshot.identity_cwd,
        tabs: snapshot.tabs.map((tab, at) => {
          const panes = Object.values(tab.panes);
          return { label: tab.custom_name ?? String(at + 1), panes: panes.length, agents: panes.flatMap((pane) => agentOf(pane) ?? []) };
        }),
        imported: open.has(imported[key] ?? ""),
        from,
        index,
        snapshot,
      };
    }),
  );
}

function claudeCopy(pane: PaneSnapshot): PaneSnapshot {
  const { agent_session, agent_resume, ...rest } = pane;
  const argv = agent_session?.agent === "claude" && agent_session.kind === "id" ? ["claude", "--resume", agent_session.value] : [...(agent_resume?.argv ?? [])];
  if (argv.includes("--resume") && !argv.includes("--fork-session")) argv.push("--fork-session");
  return {
    ...rest,
    handler_kind: "agent",
    agent_resume: { source: `${AGENT_SOURCE}claude`, agent: "claude", argv },
  };
}

function preparedPane(pane: PaneSnapshot, agents: boolean, names: Set<string>): PaneSnapshot {
  const { launch_argv: _program, ...kept } = pane;
  if (kept.agent_name && names.has(kept.agent_name)) delete kept.agent_name;
  if (kept.agent_name) names.add(kept.agent_name);
  if (agents) return agentOf(kept) === "claude" ? claudeCopy(kept) : kept;
  const { agent_session: _session, agent_resume: _resume, agent_name: _name, managed_agent_kind: _kind, ...plain } = kept;
  return plain;
}

function historyFor(plans: WorkspacePlan[], snapshot: Parameters<typeof layoutFingerprint>[0]): SessionHistorySnapshot | null {
  const matches = new Map(plans.map(({ from }) => [from, from.history !== null && from.history.layout_fingerprint === layoutFingerprint(from.snapshot)]));
  if (![...matches.values()].some(Boolean)) return null;
  return {
    version: snapshot.version,
    layout_fingerprint: layoutFingerprint(snapshot),
    workspaces: plans.map(({ from, index, snapshot: { tabs } }) => (matches.get(from) ? from.history!.workspaces[index]! : { tabs: tabs.map(() => ({ panes: {} })) })),
  };
}

function freeIds(daemon: Daemon, plans: WorkspacePlan[]): string[] {
  const taken = new Set([...daemon.state.workspaces.map((workspace) => workspace.id), ...daemon.closedTabs.list().map((tab) => tab.workspaceId)]);
  daemon.state.reserveWorkspaceIds([...taken, ...plans.flatMap(({ snapshot }) => snapshot.id ?? [])]);
  return plans.map(({ snapshot }) => {
    const id = snapshot.id && !taken.has(snapshot.id) ? snapshot.id : makeWorkspaceId(daemon.state.nextWorkspaceCounter++);
    taken.add(id);
    return id;
  });
}

export function addWorkspaces(daemon: Daemon, plans: WorkspacePlan[], agents: boolean, undo: Undo): AddedWorkspaces {
  const ids = freeIds(daemon, plans);
  const names = new Set([...daemon.state.panes.values()].flatMap((pane) => pane.agentName ?? []));
  const snapshot = {
    version: plans[0]!.from.snapshot.version,
    workspaces: plans.map(({ snapshot: { worktree_space: _space, ...workspace } }, at) => ({
      ...workspace,
      id: ids[at]!,
      tabs: workspace.tabs.map((tab) => ({ ...tab, panes: Object.fromEntries(Object.entries(tab.panes).map(([raw, pane]) => [raw, preparedPane(pane, agents, names)])) })),
    })),
    active: 0,
    selected: 0,
    sidebar_width: null,
    sidebar_section_split: null,
    collapsed_space_keys: [],
  };
  const { state, history } = restoreSession(snapshot, historyFor(plans, snapshot));

  const resumes = planAgentResumes(state).filter((plan) => state.panes.get(plan.paneId)!.kind === "terminal");
  const running = new Set(plans.flatMap(({ from }, at) => (from.running ? [ids[at]!] : [])));
  const waits = (plan: AgentResumePlan) => !options().session.resume_agents_on_restore || running.has(state.panes.get(plan.paneId)!.workspaceId);
  for (const plan of resumes.filter(waits)) Object.assign(state.panes.get(plan.paneId)!, { agentSession: null, agentResume: null });

  const { focusedWorkspaceId, selectedWorkspaceId } = daemon.state;
  undo.push(() => {
    const added = [...daemon.state.panes.values()].filter((pane) => ids.includes(pane.workspaceId)).map((pane) => pane.id);
    for (const id of added) if (daemon.state.panes.has(id)) daemon.closePane(id);
    Object.assign(daemon.state, { focusedWorkspaceId, selectedWorkspaceId });
    if (focusedWorkspaceId) daemon.publish("workspace_focused", { workspace_id: focusedWorkspaceId });
  });
  const claudes = [...state.panes.values()].filter((pane) => pane.kind === "agent").map((pane) => pane.id);
  for (const [id, pane] of state.panes) daemon.state.panes.set(id, pane);
  daemon.state.workspaces.push(...state.workspaces);
  for (const [id, pane] of state.panes) daemon.spawnTerminal(pane, history.get(id) ?? null);
  for (const workspace of state.workspaces) {
    daemon.publish("workspace_created", { workspace: daemon.workspaceInfo(workspace) });
    for (const tab of workspace.tabs) {
      daemon.publish("tab_created", { tab: daemon.tabInfo(tab) });
      for (const id of leafPaneIds(tab.root)) daemon.publish("pane_created", { pane: daemon.paneInfo(daemon.state.pane(id)) });
      daemon.layoutChanged(tab);
    }
  }
  const delay = options().session.startup_per_agent_delay_ms;
  const terminalFor = (id: string) => (daemon.stopping ? undefined : daemon.terminals.get(id));
  void startAgentResumes(resumes.filter((plan) => !waits(plan)), terminalFor, delay);
  void startAgentResumes(resumes.filter(waits), terminalFor, 0, false);

  const lost = claudes.filter((id) => daemon.state.pane(id).kind !== "agent");
  return { workspaces: state.workspaces, agents: claudes.length - lost.length + resumes.filter((plan) => !waits(plan)).length, left: leftBehind(daemon, plans, ids, lost, resumes.filter(waits)) };
}

function leftBehind(daemon: Daemon, plans: WorkspacePlan[], ids: string[], lost: string[], waiting: AgentResumePlan[]): AddedWorkspaces["left"] {
  const place = (paneId: string) => {
    const pane = daemon.state.pane(paneId);
    const tab = daemon.state.tab(pane.tabId);
    return tr("herdr_import.place", { workspace: plans[ids.indexOf(pane.workspaceId)]!.label, tab: daemon.state.tabLabel(tab) });
  };
  const left = lost.map((id) => ({ what: place(id), why: tr("herdr_import.no_transcript") }));
  left.push(...waiting.map((plan) => ({ what: place(plan.paneId), why: tr("herdr_import.agent_waits", { command: plan.argv.join(" ") }) })));
  let programs = 0;
  for (const { snapshot, label } of plans) {
    for (const [at, tab] of snapshot.tabs.entries()) {
      const where = tr("herdr_import.place", { workspace: label, tab: tab.custom_name ?? String(at + 1) });
      for (const pane of Object.values(tab.panes)) {
        if (!existsSync(pane.cwd)) left.push({ what: where, why: tr("herdr_import.no_folder", { path: pane.cwd }) });
        if (pane.launch_argv) left.push({ what: where, why: tr("herdr_import.program", { command: pane.launch_argv.join(" ") }) });
        else if (!agentOf(pane)) programs += 1;
      }
    }
  }
  if (programs > 0) left.push({ what: tr("herdr_import.terminals", { count: programs }), why: tr("herdr_import.terminals_why") });
  return left;
}
