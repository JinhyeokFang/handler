import { statSync } from "node:fs";
import { app, ipcMain, powerMonitor, type IpcMainInvokeEvent } from "electron";
import { machineCatalogPath, readEnv, readMachineCatalog, sshArgs, type ClientConnection, type MachineState } from "@handler/shared";
import { tr } from "@handler/shared/i18n";
import { shellEnv, type ActiveContext } from "./host.js";
import { JoinedConnection, type FarSeat } from "./joined/connection.js";
import { copyFar, findApart, findFar, gitFar, readFar, runFar, sendFar } from "./joined/files.js";
import { MachineLinks, type MachineLink } from "./joined/link.js";
import { placeOfId, placeOfPath } from "./joined/names.js";
import type { Peer } from "./joined/peer.js";
import type { PlaceStatus } from "./joined/state.js";

const LOOK_MS = 1_000;
const SHOWN_STATUS: Record<PlaceStatus, MachineState["status"]> = { connecting: "checking", online: "reachable", reconnecting: "reconnecting", attention: "error" };
const REFUSED = /permission denied|host key|authentication/i;

const links = new MachineLinks(
  { program: "ssh", args: (target, options) => sshArgs(target, options), env: shellEnv },
  {
    missing: () => tr("app.far_missing"),
    outdated: (program) => tr("app.far_outdated", { program }),
    stopped: (program) => tr("app.far_stopped", { program }),
    notStarted: () => tr("app.far_not_started"),
    noAnswer: () => tr("app.far_no_answer"),
  },
);

let readAt = -1;

function readCatalog(): void {
  const changedAt = statSync(machineCatalogPath(), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  if (changedAt === readAt) return;
  readAt = changedAt;
  try {
    links.set(readMachineCatalog().ssh.filter((machine) => machine.enabled));
  } catch (error) {
    console.error(`machines: ${(error as Error).message}`);
  }
}

export function machineStates(): MachineState[] {
  return links.list().map(({ info, machine }) => ({
    ...machine,
    place: info.id,
    program: info.program,
    status: info.status === "attention" && REFUSED.test(info.error ?? "") ? "auth required" : SHOWN_STATUS[info.status],
    error: info.error,
  }));
}

export function followMachines(tell: (machines: MachineState[]) => void): void {
  if (readEnv("REMOTE")) return;
  links.on("changed", () => tell(machineStates()));
  readCatalog();
  setInterval(readCatalog, LOOK_MS).unref();
  powerMonitor.on("resume", () => links.hurry());
}

export function stopMachines(): void {
  links.stop();
}

export function hurryMachine(id: string): void {
  links.list().find(({ machine }) => machine.id === id)?.hurry();
}

export function withFar(connection: ClientConnection, seat: FarSeat): Peer {
  if (readEnv("REMOTE")) return connection;
  return new JoinedConnection(connection, links, { offline: (label) => tr("app.far_offline", { label }), mixed: () => tr("app.far_mixed") }, seat);
}

export function farAt(...given: (string | null | undefined)[]): MachineLink | null {
  for (const each of given) {
    const id = each ? placeOfId(each) : null;
    const name = each && !id ? placeOfPath(each) : null;
    const link = id ? links.at({ id }) : name ? links.at({ name }) : null;
    if (link) return link;
    if (id) throw new Error(tr("app.far_offline", { label: links.labelOf(id) }));
  }
  return null;
}

export function farOfContext(active: ActiveContext): MachineLink | null {
  return farAt(active.pane_id, active.pane_cwd, active.workspace_id);
}

export { MOST_SENT } from "./joined/files.js";

export const far = { findApart, read: readFar, git: gitFar, run: runFar, send: sendFar, copy: copyFar };
