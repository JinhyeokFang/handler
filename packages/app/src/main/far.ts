import { powerMonitor } from "electron";
import { sshTools, type ClientConnection, type MachineState } from "@handler/shared";
import type { FarSeat } from "@handler/shared/joined/connection";
import { copyFar, findApart, gitFar, readFar, runFar, sendFar } from "@handler/shared/joined/files";
import type { MachineLink } from "@handler/shared/joined/link";
import type { Peer } from "@handler/shared/joined/peer";
import { JoinedMachines } from "@handler/shared/joined/saved";
import { shellEnv, type ActiveContext } from "./host.js";

const machines = new JoinedMachines(sshTools(shellEnv));
machines.on("problem", (said) => console.error(`machines: ${said}`));

export function machineStates(): MachineState[] {
  return machines.states();
}

export function followMachines(tell: (states: MachineState[]) => void): void {
  machines.on("changed", tell);
  machines.start();
  powerMonitor.on("resume", () => machines.hurry());
}

export function stopMachines(): void {
  machines.stop();
}

export function hurryMachine(id: string): void {
  machines.hurry(id);
}

export function withFar(connection: ClientConnection, seat: FarSeat): Peer {
  return machines.join(connection, seat);
}

export function farAt(...given: (string | null | undefined)[]): MachineLink | null {
  return machines.at(...given);
}

export function farOfContext(active: ActiveContext): MachineLink | null {
  return farAt(active.pane_id, active.pane_cwd, active.workspace_id);
}

export { MOST_SENT } from "@handler/shared/joined/files";

export const far = { findApart, read: readFar, git: gitFar, run: runFar, send: sendFar, copy: copyFar };
