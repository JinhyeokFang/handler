import { createHash } from "node:crypto";
import { existsSync, readFileSync, watch } from "node:fs";
import { join } from "node:path";
import { folder, locked, writeWhole } from "./files.js";

const NEW_NAME_MS = 10_000;

interface Entry {
  pane: string;
  terminal: string;
  labels?: Record<string, string>;
}

interface Pages {
  next: number;
  stamp: number;
  terminals: Record<string, Entry>;
  names: Record<string, { shown: string; at: number }>;
  spaces: { version: number; hash: string };
}

export interface Seen {
  pane_id: string;
  terminal_id: string;
}

const EMPTY: Pages = { next: 1, stamp: 0, terminals: {}, names: {}, spaces: { version: 0, hash: "" } };

export class Book {
  private readonly path = join(folder(), "book.json");
  private pages: Pages = EMPTY;
  private addresses = new Map<string, string>();
  private panes = new Map<string, string>();

  private change<T>(run: (pages: Pages) => T): T {
    return locked(() => {
      const text = existsSync(this.path) ? readFileSync(this.path, "utf8") : JSON.stringify(EMPTY);
      const pages = JSON.parse(text) as Pages;
      const result = run(pages);
      this.pages = pages;
      const now = JSON.stringify(pages);
      if (now !== text) writeWhole(this.path, now);
      return result;
    });
  }

  open(seen: Seen[], owners: Set<string>, stamp: number): void {
    this.change((pages) => {
      const newest = stamp >= pages.stamp;
      const byTerminal = new Map(Object.entries(pages.terminals).map(([address, { terminal }]) => [terminal, address]));
      const byPane = new Map(Object.entries(pages.terminals).map(([address, { pane }]) => [pane, address]));
      const live = new Set(seen.map(({ terminal_id: id }) => id));
      this.addresses = new Map();
      for (const { pane_id: pane, terminal_id: terminal } of seen) {
        const kept = byPane.get(pane);
        const address = byTerminal.get(terminal) ?? (kept && !live.has(pages.terminals[kept]!.terminal) ? kept : `t${pages.next++}`);
        const entry = pages.terminals[address];
        if (!entry) pages.terminals[address] = { pane, terminal };
        else if (newest) Object.assign(entry, { pane, terminal });
        this.addresses.set(pane, address);
      }
      this.panes = new Map([...this.addresses].map(([pane, address]) => [address, pane]));
      if (!newest) return;
      pages.stamp = stamp;
      for (const address of Object.keys(pages.terminals)) if (!this.panes.has(address)) delete pages.terminals[address];
      for (const [own, { at }] of Object.entries(pages.names)) if (!owners.has(own) && Date.now() - at > NEW_NAME_MS) delete pages.names[own];
    });
  }

  readonly addressOf = (paneId: string): string | null => this.addresses.get(paneId) ?? null;
  readonly paneOf = (address: string): string | null => this.panes.get(address) ?? null;
  readonly shownId = (own: string): string => this.pages.names[own]?.shown ?? own;

  ownId(shown: string): string {
    return Object.entries(this.pages.names).find(([, name]) => name.shown === shown)?.[0] ?? shown;
  }

  name(own: string, shown: string): void {
    this.change(({ names }) => {
      for (const [other, name] of Object.entries(names)) if (name.shown === shown) delete names[other];
      if (own !== shown) names[own] = { shown, at: Date.now() };
    });
  }

  labelsOf(address: string): Record<string, string> {
    return this.pages.terminals[address]?.labels ?? {};
  }

  label(address: string, changes: Record<string, string>): void {
    this.change(({ terminals }) => {
      const entry = terminals[address];
      if (entry) entry.labels = Object.fromEntries(Object.entries({ ...entry.labels, ...changes }).filter(([, value]) => value !== ""));
    });
  }

  version(value: unknown, stamp: number): number | null {
    const hash = createHash("sha256").update(JSON.stringify(value)).digest("hex");
    return this.change((pages) => {
      if (pages.spaces.hash === hash) return pages.spaces.version;
      if (stamp < pages.stamp) return null;
      pages.spaces = { version: pages.spaces.version + 1, hash };
      return pages.spaces.version;
    });
  }

  watch(changed: () => void): () => void {
    const watcher = watch(folder(), (_event, name) => {
      if (name === null || name === "book.json") changed();
    });
    watcher.on("error", () => watcher.close());
    return () => watcher.close();
  }
}
