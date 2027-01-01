import type { Socket } from "node:net";
import type { EventEnvelope, Response } from "@handler/shared";

export const OUTBOX_LIMIT_BYTES = 64 * 1024 * 1024;
export const SCREEN_LAG_BYTES = 4 * 1024 * 1024;
const CATCH_UP_MS = 200;

export interface PaneScreen {
  pane_id: string;
  cols: number;
  rows: number;
  data: string;
  revision: number;
}

export class Outbox {
  constructor(
    private readonly socket: Socket,
    private readonly limitBytes = OUTBOX_LIMIT_BYTES,
  ) {}

  get closed(): boolean {
    return this.socket.destroyed;
  }

  get pendingBytes(): number {
    return this.socket.writableLength;
  }

  send(value: Response | EventEnvelope): void {
    if (this.closed) return;
    if (this.pendingBytes > this.limitBytes) {
      console.error(`client is not reading: ${this.pendingBytes} bytes waiting, disconnecting`);
      this.socket.destroy();
      return;
    }
    this.socket.write(Buffer.from(`${JSON.stringify(value)}\n`));
  }

  ready(): Promise<void> {
    if (this.closed || !this.socket.writableNeedDrain) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        this.socket.off("drain", done);
        this.socket.off("close", done);
        resolve();
      };
      this.socket.on("drain", done);
      this.socket.on("close", done);
    });
  }
}

interface FedPane {
  stale: boolean;
  syncing: { chunks: { data: string; revision: number }[]; chars: number } | null;
}

export class PaneFeed {
  private readonly panes = new Map<string, FedPane>();
  private catchingUp = false;

  constructor(
    private readonly outbox: Outbox,
    private readonly screen: (paneId: string) => Promise<PaneScreen>,
    private readonly lagBytes = SCREEN_LAG_BYTES,
  ) {}

  output(paneId: string, data: string, revision: number): void {
    const pane = this.panes.get(paneId);
    if (!pane || pane.stale) return;
    if (pane.syncing) {
      pane.syncing.chunks.push({ data, revision });
      pane.syncing.chars += data.length;
      if (pane.syncing.chars > this.lagBytes) {
        pane.syncing = null;
        pane.stale = true;
      }
      return;
    }
    if (this.outbox.pendingBytes > this.lagBytes) {
      pane.stale = true;
      void this.catchUp();
      return;
    }
    this.sendOutput(paneId, data);
  }

  async sync(paneId: string): Promise<void> {
    const syncing: FedPane["syncing"] = { chunks: [], chars: 0 };
    const pane: FedPane = { stale: false, syncing };
    this.panes.set(paneId, pane);
    let fetched: PaneScreen;
    try {
      fetched = await this.screen(paneId);
    } catch {
      if (this.panes.get(paneId) === pane) this.panes.delete(paneId);
      return;
    }
    if (this.panes.get(paneId) !== pane) return;
    const { revision, ...screen } = fetched;
    this.outbox.send({ event: "pane_screen", data: { type: "pane_screen", ...screen } });
    pane.syncing = null;
    if (pane.stale) {
      void this.catchUp();
      return;
    }
    for (const chunk of syncing.chunks) if (chunk.revision > revision) this.sendOutput(paneId, chunk.data);
  }

  refresh(paneId: string): boolean {
    const known = this.panes.has(paneId);
    if (known) void this.sync(paneId);
    return known;
  }

  drop(paneId: string): void {
    this.panes.delete(paneId);
  }

  private sendOutput(paneId: string, data: string): void {
    this.outbox.send({ event: "pane_output", data: { type: "pane_output", pane_id: paneId, data } });
  }

  private async catchUp(): Promise<void> {
    if (this.catchingUp) return;
    this.catchingUp = true;
    let last = -Infinity;
    for (;;) {
      await this.outbox.ready();
      const early = last + CATCH_UP_MS - performance.now();
      if (early > 0) await new Promise((resolve) => setTimeout(resolve, early));
      const next = [...this.panes].find(([, pane]) => pane.stale);
      if (!next || this.outbox.closed) break;
      await this.sync(next[0]);
      last = performance.now();
    }
    this.catchingUp = false;
  }
}
