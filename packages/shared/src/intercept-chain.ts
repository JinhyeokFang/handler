import { MIDDLE_ORDER, type Dispose } from "./plugin-api.js";

export interface Link {
  owner: string;
  order: number;
  run(value: never, next: (value?: never) => unknown): unknown;
}

export class InterceptChains {
  private readonly chains = new Map<string, Link[]>();
  paused = false;

  constructor(private readonly failed: (owner: string, point: string, error: unknown) => void) {}

  add(owner: string, point: string, run: Link["run"], order = MIDDLE_ORDER): Dispose {
    const link: Link = { owner, order, run };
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

  run<V, A>(point: string, value: V, last: (value: V) => A): A {
    const chain = this.paused ? undefined : this.chains.get(point);
    return chain ? this.step(point, chain, 0, value, last) : last(value);
  }

  private step<V, A>(point: string, chain: Link[], at: number, value: V, last: (value: V) => A): A {
    const link = chain[at];
    if (!link) return last(value);
    let below: { answer: A } | { error: unknown } | null = null;
    const next = (given: V = value): A => {
      try {
        const answer = this.step(point, chain, at + 1, given, last);
        below = { answer };
        return answer;
      } catch (error) {
        below = { error };
        throw error;
      }
    };
    const recover = (error: unknown): A => {
      const done = below;
      if (done && "error" in done) {
        if (done.error !== error) this.failed(link.owner, point, error);
        throw done.error;
      }
      if (!done) {
        this.failed(link.owner, point, error);
        return this.step(point, chain, at + 1, value, last);
      }
      if (!(done.answer instanceof Promise)) {
        this.failed(link.owner, point, error);
        return done.answer;
      }
      done.answer.then(
        () => this.failed(link.owner, point, error),
        (own: unknown) => own === error || this.failed(link.owner, point, error),
      );
      return done.answer;
    };
    try {
      const answer = (link.run as unknown as (value: V, next: (value?: V) => A) => A)(value, next);
      return answer instanceof Promise ? (answer.catch(recover) as A) : answer;
    } catch (error) {
      return recover(error);
    }
  }
}
