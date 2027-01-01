
const cached = new Map<string, string>();

const watchers = new Map<string, Set<() => void>>();

function changed(key: string, value: string): void {
  cached.set(key, value);
  for (const run of [...(watchers.get(key) ?? [])]) run();
}

const sent = new Map<string, number>();

window.handler.onPref((key, value) => {
  const left = (sent.get(key) ?? 0) - 1;
  if (left > 0) sent.set(key, left);
  else sent.delete(key);
  if (left <= 0) changed(key, value);
});

export const prefs = {
  getItem(key: string): string | null {
    const known = cached.get(key);
    if (known !== undefined) return known;
    const saved = window.handler.readPref(key);
    if (saved !== null) {
      cached.set(key, saved);
      return saved;
    }
    const older = localStorage.getItem(key);
    if (older !== null) prefs.setItem(key, older);
    return older;
  },
  setItem(key: string, value: string): void {
    sent.set(key, (sent.get(key) ?? 0) + 1);
    window.handler.writePref(key, value);
    changed(key, value);
  },
  reread(): void {
    for (const [key, known] of [...cached]) {
      const saved = window.handler.readPref(key);
      if (saved !== null && saved !== known) changed(key, saved);
    }
  },
  watch(key: string, run: () => void): () => void {
    const runs = watchers.get(key) ?? new Set();
    watchers.set(key, runs.add(run));
    return () => {
      runs.delete(run);
      if (runs.size === 0) watchers.delete(key);
    };
  },
  keys(prefix: string): string[] {
    return window.handler.prefKeys(prefix);
  },
};
