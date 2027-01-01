import type { MachineState } from "@handler/shared";
import { store } from "./store.js";

let list: MachineState[] | null = null;

export function savedMachines(): MachineState[] {
  return list ?? [];
}

export function setSavedMachines(machines: MachineState[]): void {
  list = machines;
}

export function isAwaited(id: string): boolean {
  const place = /^([0-9a-f]{8})~/.exec(id)?.[1];
  if (!place || store.snapshot?.workspaces.some(({ machine }) => machine?.id === place)) return false;
  return list === null || list.some((machine) => machine.place === place);
}
