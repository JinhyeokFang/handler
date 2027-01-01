export interface PaneSize {
  cols: number;
  rows: number;
}

function smallest(sizes: PaneSize[]): PaneSize | null {
  if (sizes.length === 0) return null;
  return { cols: Math.min(...sizes.map(({ cols }) => cols)), rows: Math.min(...sizes.map(({ rows }) => rows)) };
}

export class PaneSizes {
  private readonly wanted = new Map<string, Map<string, PaneSize>>();
  private readonly told = new Map<string, string>();

  constructor(
    private readonly resize: (paneId: string, size: PaneSize) => void,
    private readonly limit: (clientId: string, paneId: string, size: PaneSize | null) => void,
  ) {}

  want(clientId: string, paneId: string, size: PaneSize): void {
    const clients = this.wanted.get(paneId) ?? new Map<string, PaneSize>();
    if (size.cols > 0 && size.rows > 0) clients.set(clientId, size);
    else clients.delete(clientId);
    this.wanted.set(paneId, clients);
    this.settle(paneId, clientId);
  }

  leave(clientId: string): void {
    for (const [paneId, clients] of this.wanted) if (clients.delete(clientId)) this.settle(paneId, clientId);
  }

  forget(paneId: string): void {
    for (const clientId of this.wanted.get(paneId)?.keys() ?? []) this.told.delete(`${clientId} ${paneId}`);
    this.wanted.delete(paneId);
  }

  private settle(paneId: string, changed: string): void {
    const clients = this.wanted.get(paneId)!;
    if (!clients.has(changed)) this.told.delete(`${changed} ${paneId}`);
    for (const clientId of clients.keys()) {
      const size = smallest([...clients].flatMap(([other, each]) => (other === clientId ? [] : [each])));
      const key = `${clientId} ${paneId}`;
      const text = size ? `${size.cols}x${size.rows}` : "";
      if ((this.told.get(key) ?? "") === text) continue;
      this.told.set(key, text);
      this.limit(clientId, paneId, size);
    }
    const size = smallest([...clients.values()]);
    if (size) this.resize(paneId, size);
    else this.wanted.delete(paneId);
  }
}
