import { MIDDLE_ORDER, type Dispose } from "./plugin-api.js";

export const NEVER_STOPPED = /^(plugin|client|server)\.|^agent\.ui\.(respond|trust)$/;
export const OPENING: ReadonlySet<string> = new Set(["workspace.create", "tab.create", "tab.reopen", "pane.split", "agent.ui.open", "agent.ui.fork", "plugin.pane.open", "popup.open", "worktree.create", "worktree.open", "side.tab", "layout.apply", "pane.edit_scrollback", "agent.ui.convert", "import.herdr.run"]);

export interface Link {
  owner: string;
  order: number;
  place: string | null;
  run(value: never, next: (value?: never) => unknown): unknown;
}

export interface RunOptions {
  from?: string;
  wrong?(answer: unknown): string | null;
}

export class InterceptChains {
  private readonly chains = new Map<string, Link[]>();
  private readonly running = new Set<string>();
  private readonly busy = new Map<string, Set<ReadonlySet<string>>>();
  paused = false;

  constructor(private readonly failed: (owner: string, point: string, error: unknown, place: string | null) => void) {}

  add(owner: string, point: string, run: Link["run"], order = MIDDLE_ORDER, place: string | null = null): Dispose {
    const link: Link = { owner, order, place, run };
    this.chains.set(point, [...(this.chains.get(point) ?? []), link].sort((a, b) => a.order - b.order || a.owner.localeCompare(b.owner)));
    return () => {
      const left = (this.chains.get(point) ?? []).filter((other) => other !== link);
      if (left.length > 0) this.chains.set(point, left);
      else this.chains.delete(point);
    };
  }

  has(point: string): boolean {
    return !this.paused && this.chains.has(point);
  }

  run<V, A>(point: string, value: V, last: (value: V) => A, { from, wrong }: RunOptions = {}): A {
    const skip = new Set(from === undefined ? [] : [from, ...[...(this.busy.get(from) ?? [])].flatMap((each) => [...each])]);
    const chain = this.paused ? [] : (this.chains.get(point) ?? []).filter(({ owner }) => !skip.has(owner) && !this.running.has(`${point} ${owner}`));
    return this.step(point, chain, 0, value, last, skip, wrong);
  }

  private hold(owner: string, skip: ReadonlySet<string>): Dispose {
    const held = this.busy.get(owner) ?? new Set();
    this.busy.set(owner, held.add(skip));
    return () => {
      held.delete(skip);
      if (held.size === 0) this.busy.delete(owner);
    };
  }

  private step<V, A>(point: string, chain: Link[], at: number, value: V, last: (value: V) => A, skip: ReadonlySet<string>, wrong: RunOptions["wrong"]): A {
    const link = chain[at];
    if (!link) return last(value);
    const key = `${point} ${link.owner}`;
    let below: { answer: A } | { error: unknown } | null = null;
    const next = (given: V = value): A => {
      const inside = this.running.delete(key);
      try {
        const answer = this.step(point, chain, at + 1, given, last, skip, wrong);
        below = { answer };
        return answer;
      } catch (error) {
        below = { error };
        throw error;
      } finally {
        if (inside) this.running.add(key);
      }
    };
    const recover = (error: unknown): A => {
      const done = below;
      if (done && "error" in done) {
        if (done.error !== error) this.failed(link.owner, point, error, link.place);
        throw done.error;
      }
      if (!done) {
        this.failed(link.owner, point, error, link.place);
        return this.step(point, chain, at + 1, value, last, skip, wrong);
      }
      if (!(done.answer instanceof Promise)) {
        this.failed(link.owner, point, error, link.place);
        return done.answer;
      }
      done.answer.then(
        () => this.failed(link.owner, point, error, link.place),
        (own: unknown) => own === error || this.failed(link.owner, point, error, link.place),
      );
      return done.answer;
    };
    let answer: A;
    const release = this.hold(link.owner, new Set(skip));
    this.running.add(key);
    try {
      answer = (link.run as unknown as (value: V, next: (value?: V) => A) => A)(value, next);
    } catch (error) {
      this.running.delete(key);
      release();
      return recover(error);
    }
    this.running.delete(key);
    if (answer instanceof Promise) answer.then(release, release);
    else release();
    const problem = wrong?.(answer);
    if (problem) {
      if (answer instanceof Promise) answer.catch(() => undefined);
      return recover(new Error(problem));
    }
    return answer instanceof Promise ? (answer.catch(recover) as A) : answer;
  }
}
