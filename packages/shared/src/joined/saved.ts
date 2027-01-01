import { EventEmitter } from "node:events";
import { statSync } from "node:fs";
import { readEnv, type ClientConnection, type MachineState } from "../index.js";
import { tr } from "../i18n.js";
import { machineCatalogPath, readMachineCatalog } from "../machines.js";
import { JoinedConnection, type FarSeat } from "./connection.js";
import { MachineLinks, type MachineLink, type SshTools } from "./link.js";
import { placeOfId, placeOfPath } from "./names.js";
import type { Peer } from "./peer.js";
import type { PlaceStatus } from "./state.js";

const LOOK_MS = 1_000;
const SHOWN_STATUS: Record<PlaceStatus, MachineState["status"]> = { connecting: "checking", online: "reachable", reconnecting: "reconnecting", attention: "error" };
const REFUSED = /permission denied|host key|authentication/i;

export class JoinedMachines extends EventEmitter<{ changed: [MachineState[]]; problem: [string] }> {
  private readonly links: MachineLinks;
  private readonly alone = !!readEnv("REMOTE");
  private readAt = -1;
  private timer: NodeJS.Timeout | null = null;

  constructor(ssh: SshTools) {
    super();
    this.links = new MachineLinks(ssh, {
      missing: () => tr("app.far_missing"),
      outdated: (program) => tr("app.far_outdated", { program }),
      stopped: (program) => tr("app.far_stopped", { program }),
      notStarted: () => tr("app.far_not_started"),
      noAnswer: () => tr("app.far_no_answer"),
    });
    this.links.on("changed", () => this.emit("changed", this.states()));
  }

  start(): void {
    if (this.alone || this.timer) return;
    this.read();
    this.timer = setInterval(() => this.read(), LOOK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.links.stop();
  }

  states(): MachineState[] {
    return this.links.list().map(({ info, machine }) => ({
      ...machine,
      place: info.id,
      program: info.program,
      status: info.status === "attention" && REFUSED.test(info.error ?? "") ? "auth required" : SHOWN_STATUS[info.status],
      error: info.error,
    }));
  }

  hurry(id?: string): void {
    if (id === undefined) this.links.hurry();
    else this.links.list().find(({ machine }) => machine.id === id)?.hurry();
  }

  join(connection: ClientConnection, seat: FarSeat): Peer {
    if (this.alone) return connection;
    return new JoinedConnection(connection, this.links, { offline: (label) => tr("app.far_offline", { label }), mixed: () => tr("app.far_mixed") }, seat);
  }

  at(...given: (string | null | undefined)[]): MachineLink | null {
    for (const each of given) {
      const id = each ? placeOfId(each) : null;
      const name = each && !id ? placeOfPath(each) : null;
      const link = id ? this.links.at({ id }) : name ? this.links.at({ name }) : null;
      if (link) return link;
      if (id) throw new Error(tr("app.far_offline", { label: this.links.labelOf(id) }));
    }
    return null;
  }

  private read(): void {
    const changedAt = statSync(machineCatalogPath(), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (changedAt === this.readAt) return;
    this.readAt = changedAt;
    try {
      this.links.set(readMachineCatalog().ssh.filter((machine) => machine.enabled));
    } catch (error) {
      this.emit("problem", (error as Error).message);
    }
  }
}
