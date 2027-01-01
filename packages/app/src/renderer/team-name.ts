import type { WorkspaceInfo } from "@handler/shared";

export function teamName({ label, machine }: Pick<WorkspaceInfo, "label" | "machine">): string {
  return machine ? `${label} · ${machine.label}` : label;
}
