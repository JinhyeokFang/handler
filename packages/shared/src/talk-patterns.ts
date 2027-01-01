export interface TalkPatterns {
  sent?: string;
  automatic?: string;
  waiting?: string;
  watching?: string;
  routine?: string;
}

type Compiled = Record<"sent" | "automatic" | "waiting" | "onlyWaiting" | "watching" | "routine", RegExp>;

interface Shared {
  given: Set<TalkPatterns>;
  listeners: Set<() => void>;
  compiled: Compiled;
}

const NEVER = /(?!)/;
const place = globalThis as unknown as Record<symbol, Shared | undefined>;
const { given, listeners, compiled } = (place[Symbol.for("handler.talk-patterns")] ??= {
  given: new Set(),
  listeners: new Set(),
  compiled: { sent: NEVER, automatic: NEVER, waiting: NEVER, onlyWaiting: NEVER, watching: NEVER, routine: NEVER },
});

export const talkPatterns: Readonly<Compiled> = compiled;

function anyOf(key: keyof TalkPatterns): string | null {
  const sources = [...given].flatMap((patterns) => (patterns[key] ? [`(?:${patterns[key]})`] : []));
  return sources.length > 0 ? sources.join("|") : null;
}

function compile(): void {
  const [sent, automatic, waiting, watching, routine] = [anyOf("sent"), anyOf("automatic"), anyOf("waiting"), anyOf("watching"), anyOf("routine")];
  compiled.sent = sent ? new RegExp(`^#?\\s*\\[(?:${sent})\\]`) : NEVER;
  compiled.automatic = automatic ? new RegExp(`^#?\\s*\\[(?:${automatic})\\]`) : NEVER;
  compiled.waiting = waiting ? new RegExp(waiting) : NEVER;
  compiled.onlyWaiting = waiting ? new RegExp(`^\\s*(?:(?:ba|z)?sh\\s+)?(?:${waiting})(?:\\s+2>&1)?\\s*$`) : NEVER;
  compiled.watching = watching ? new RegExp(watching) : NEVER;
  compiled.routine = routine ? new RegExp(routine) : NEVER;
  for (const listener of [...listeners]) listener();
}

export function addTalkPatterns(patterns: TalkPatterns): () => void {
  for (const source of Object.values(patterns)) if (source) new RegExp(source);
  const added = { ...patterns };
  given.add(added);
  compile();
  return () => {
    if (given.delete(added)) compile();
  };
}

export function allTalkPatterns(): TalkPatterns[] {
  return [...given];
}

export function setTalkPatterns(list: TalkPatterns[]): void {
  given.clear();
  for (const patterns of list) given.add(patterns);
  compile();
}

export function onTalkPatterns(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
