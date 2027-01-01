import { tr } from "@handler/shared/i18n";
import { errorText, shortenHome } from "./kit/call.js";
import { bridge } from "./bridge.js";
import { pickFolderAt } from "./far-panes.js";
import { showToast } from "./layers.js";
import { AGENT_UI_METHODS } from "./panes/agent/constants.js";
import { store } from "./store.js";

type Answer = { type: string } & Record<string, unknown>;

function say(title: string, body: string | null = null): void {
  showToast({ title, body, position: store.config.ui.toast.handler.position });
}

async function askTrusted(method: string, params: Record<string, unknown>): Promise<Answer | null> {
  const answer = (await bridge.request(method, params)) as unknown as Answer;
  if (answer.type !== "folder_untrusted") return answer;
  if (!(await bridge.confirm(tr("window.trust_this_folder"), tr("window.claude_settings_and_hooks_in_this", { cwd: shortenHome(String(answer.cwd)) }), tr("window.trust_and_change")))) return null;
  return (await bridge.request(method, { ...params, trust: true })) as unknown as Answer;
}

export async function moveSession(paneId: string, path: string, background: string[]): Promise<void> {
  try {
    if (background.length > 0) {
      const names = background.filter(Boolean).join(", ");
      if (!(await bridge.confirm(tr("window.change_folder"), tr(names ? "window.this_ends_named_background_tasks" : "window.this_ends_background_tasks", { count: background.length, names }), tr("window.change_anyway")))) return;
    }
    const answer = await askTrusted(AGENT_UI_METHODS.cd, { pane_id: paneId, path, force: background.length > 0 });
    if (!answer) return;
    const folder = shortenHome(String(answer.cwd));
    if (answer.moved) say(tr("window.session_folder_changed"), folder);
    else say(tr("window.the_folder_will_change_when_the"), folder);
  } catch (error) {
    say(tr("window.couldnt_change_the_folder"), errorText(error));
  }
}

export async function pickSessionFolder(paneId: string): Promise<void> {
  const pane = store.pane(paneId);
  const path = await pickFolderAt(pane?.cwd ?? null);
  if (!path || path === pane?.cwd) return;
  const helpers = (pane?.agent_helpers ?? []).filter((task) => task.background && task.status === "working");
  await moveSession(paneId, path, [...new Set([...(pane?.agent_background ?? []), ...helpers].map((task) => task.name))]);
}

export async function pickTeamFolder(workspaceId: string): Promise<void> {
  const team = store.workspace(workspaceId);
  if (!team) return;
  const path = await pickFolderAt(team.settings?.cwd ?? store.workspaceCwd(workspaceId));
  if (!path) return;
  try {
    const answer = await askTrusted(AGENT_UI_METHODS.moveTeam, { workspace_id: workspaceId, cwd: path });
    if (!answer) return;
    const [moved, waiting] = [Number(answer.moved), Number(answer.waiting)];
    const sessions = [moved > 0 ? tr("window.moved_session", { moved }) : "", waiting > 0 ? tr("window.working_session_will_move_when_finished", { waiting }) : ""].filter(Boolean).join(" · ");
    say(tr("window.changed_the_folder_for_to", { label: team.label, path: shortenHome(path) }), sessions || null);
  } catch (error) {
    say(tr("window.couldnt_change_the_workspace_folder"), errorText(error));
  }
}
