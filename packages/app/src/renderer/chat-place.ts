import type { WorkspaceInfo } from "@handler/shared";

export interface PlacedChat {
  cwd: string | null;
  machine?: { id: string; name: string };
}

export function computerOf({ cwd, machine }: PlacedChat): { name: string; folder: string | null } | null {
  const [mark, named] = /^\/([^/]+):(?=\/)/.exec(cwd ?? "") ?? [];
  const name = machine?.name ?? named;
  return name ? { name, folder: cwd && mark ? cwd.slice(mark.length) : cwd } : null;
}

export function placeFor(chat: PlacedChat, team: WorkspaceInfo | undefined): Record<string, string | null> {
  const place = computerOf(chat);
  if (team && (team.machine?.name ?? null) === (place?.name ?? null)) return { workspace_id: team.workspace_id };
  if (!place) return { workspace_id: null, for_pane_id: "here" };
  return { workspace_id: null, ...(chat.machine ? { for_pane_id: `${chat.machine.id}~chat` } : {}) };
}
