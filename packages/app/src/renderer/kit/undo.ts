const MOST_CHARS = 1_000_000;

export interface KeptUndo {
  mark: string;
  past: unknown[];
  future: unknown[];
}

function markOf(kind: string, text: string): string {
  let sum = 0;
  for (let at = 0; at < text.length; at += 1) sum = (sum * 31 + text.charCodeAt(at)) | 0;
  return `${kind} ${text.length} ${sum}`;
}

function newest<S>(steps: S[]): S[] {
  let room = MOST_CHARS;
  const cut = steps.findLastIndex((step) => (room -= JSON.stringify(step).length) < 0);
  return steps.slice(cut + 1);
}

export function keepUndo<S>(kind: string, text: string, past: S[], future: S[]): KeptUndo | null {
  return past.length + future.length === 0 ? null : { mark: markOf(kind, text), past: newest(past), future: newest(future) };
}

export function takeUndo<S>(kind: string, text: string, kept: KeptUndo | null | undefined): { past: S[]; future: S[] } | null {
  return kept && kept.mark === markOf(kind, text) ? { past: [...kept.past] as S[], future: [...kept.future] as S[] } : null;
}
