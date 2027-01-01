import { prefs } from "../prefs.js";

const KEY = "handler.kept";
const HOLD_MS = 300;

export interface Row {
  id: string;
}

export interface Saved<R extends Row, D> {
  rows: R[];
  open: Record<string, D>;
}

export interface Shared<D> {
  hold(): void;
  flush(): void;
  takeDraft(wanted?: D | null): D | null;
  dispose(): void;
}

export function mergeRows<R extends Row>(stored: R[], mine: R[], seen: ReadonlySet<string>): R[] {
  const own = new Map(mine.map((row) => [row.id, row]));
  const there = new Set(stored.map((row) => row.id));
  const added = mine.filter((row) => !there.has(row.id) && !seen.has(row.id));
  const merged = [...stored.flatMap((row) => own.get(row.id) ?? (seen.has(row.id) ? [] : [row])), ...added];
  return sameRows(merged, mine) ? mine : merged;
}

export function sameRows(a: Row[], b: Row[]): boolean {
  const ids = new Set(a.map((row) => row.id));
  return a.length === b.length && b.every((row) => ids.has(row.id));
}

const writing = new Set<string>();

export function shareWriting<R extends Row, D>(name: string, view: { rows(): R[]; draft(): D | null; adopt(rows: R[]): void; older(value: unknown): Saved<R, D> }): Shared<D> {
  const key = `${KEY} ${name}`;
  let timer = 0;
  let owner: string = crypto.randomUUID();
  let written = "null";
  writing.add(owner);

  const own = (next: string) => {
    writing.delete(owner);
    owner = next;
    writing.add(owner);
  };
  const load = (): Saved<R, D> => {
    try {
      const value = JSON.parse(prefs.getItem(key) || "null") as Partial<Saved<R, D>> | null;
      if (!value) return { rows: [], open: {} };
      return value.rows ? { rows: value.rows, open: value.open ?? {} } : view.older(value);
    } catch {
      return { rows: [], open: {} };
    }
  };
  let seen = new Set<string>();
  const receive = (stored: R[]) => {
    const mine = view.rows();
    const merged = mergeRows(stored, mine, seen);
    seen = new Set(stored.map((row) => row.id));
    if (!sameRows(merged, mine)) view.adopt(merged);
    return merged;
  };
  const flush = () => {
    window.clearTimeout(timer);
    const { rows: stored, open } = load();
    const rows = receive(stored);
    seen = new Set(rows.map((row) => row.id));
    const draft = view.draft();
    const text = JSON.stringify(draft);
    if (text !== written) {
      if (JSON.stringify(open[owner] ?? null) !== written) own(crypto.randomUUID());
      if (draft === null) delete open[owner];
      else open[owner] = draft;
      written = text;
    }
    const next = rows.length > 0 || Object.keys(open).length > 0 ? JSON.stringify({ rows, open }) : "";
    if ((prefs.getItem(key) ?? "") !== next) prefs.setItem(key, next);
  };
  const unwatch = prefs.watch(key, () => receive(load().rows));
  receive(load().rows);
  return {
    flush,
    hold() {
      window.clearTimeout(timer);
      timer = window.setTimeout(flush, HOLD_MS);
    },
    takeDraft(wanted = null) {
      flush();
      const free = Object.entries(load().open).filter(([id]) => !writing.has(id));
      const left = free.find(([, draft]) => JSON.stringify(draft) === JSON.stringify(wanted)) ?? free[0];
      if (!left) return null;
      own(left[0]);
      written = JSON.stringify(left[1]);
      return left[1];
    },
    dispose() {
      flush();
      unwatch();
      writing.delete(owner);
    },
  };
}
