import type { TabRole } from "@handler/shared";
import type { TabRoleFinder } from "@handler/shared/plugin-daemon";

const finders = new Set<TabRoleFinder>();

export function addTabRoles(find: TabRoleFinder): () => void {
  finders.add(find);
  return () => void finders.delete(find);
}

export function tabRole(workspaceId: string, label: string): TabRole | null {
  for (const find of finders) {
    const role = find({ workspaceId, label });
    if (role) return role;
  }
  return null;
}
