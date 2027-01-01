import type { AgentUiEarlierResult } from "../agent-pane.js";

type Message = Record<string, any>;

const PAGE = 400;
const BULK = 4000;

export interface EarlierSource {
  ask(params: { head: true } | { count: number; before?: number }): Promise<AgentUiEarlierResult>;
  prepend(messages: Message[]): { items: number; sent: number };
  shown(): void;
}

export class EarlierTalk {
  above: number | null;
  said: string[] = [];
  private next: number | null | undefined;
  private lowest: number | null = null;
  private sent = 0;
  private counted: number | null = null;
  private work: Promise<unknown> = Promise.resolve();
  private closed = false;
  private paging: Promise<boolean> | null = null;

  constructor(
    private readonly source: EarlierSource,
    compacted: boolean,
  ) {
    this.next = compacted ? undefined : null;
    this.above = compacted ? null : 0;
  }

  get more(): boolean {
    return !this.closed && this.next !== null;
  }

  get reach(): number | null {
    return this.lowest;
  }

  close(): void {
    this.closed = true;
    this.above = 0;
    this.said = [];
  }

  async head(): Promise<void> {
    await this.queue(async () => {
      if (!this.more) return;
      const { messages, sent, said } = await this.source.ask({ head: true });
      if (this.closed) return;
      if (sent === undefined) {
        this.next = null;
        this.add(messages);
        return;
      }
      this.said = said ?? [];
      this.counted = sent;
      this.recount();
    });
  }

  page(): Promise<boolean> {
    this.paging ??= this.nextPage().finally(() => {
      this.paging = null;
    });
    return this.paging;
  }

  private async nextPage(): Promise<boolean> {
    let items: number | null = null;
    do items = await this.load(() => true, PAGE);
    while (items === 0 && this.more);
    return !!items;
  }

  async all(): Promise<void> {
    await this.load(() => false, BULK);
  }

  async to(uuid: string): Promise<void> {
    await this.load((messages) => messages.some((message) => message.uuid === uuid), BULK);
  }

  async downTo(reach: number): Promise<Message[]> {
    return (await this.queue(() => this.gather(() => this.lowest !== null && this.lowest <= reach, Number.isFinite(reach) ? BULK : PAGE))) ?? [];
  }

  added(sent: number): void {
    this.sent += sent;
    this.recount();
  }

  private async load(enough: (messages: Message[]) => boolean, count: number): Promise<number | null> {
    return await this.queue(async () => {
      if (!this.more) return null;
      const { lowest, next } = this;
      const messages = await this.gather(enough, count);
      if (this.closed) return null;
      const items = this.add(messages);
      return this.lowest === lowest && this.next === next ? null : items;
    });
  }

  private async gather(enough: (messages: Message[]) => boolean, count: number): Promise<Message[]> {
    const pages: Message[][] = [];
    while (this.more) {
      let page: AgentUiEarlierResult;
      try {
        page = await this.source.ask({ count, ...(typeof this.next === "number" ? { before: this.next } : {}) });
      } catch {
        break;
      }
      this.next = page.before ?? null;
      this.lowest = this.next ?? 0;
      pages.unshift(page.messages);
      if (enough(page.messages)) break;
    }
    return pages.flat();
  }

  add(messages: Message[]): number {
    if (this.closed) return 0;
    const { items, sent } = messages.length ? this.source.prepend(messages) : { items: 0, sent: 0 };
    this.added(sent);
    this.source.shown();
    return items;
  }

  private recount(): void {
    if (this.next === null) this.said = [];
    this.above = this.next === null ? 0 : this.counted === null ? null : Math.max(0, this.counted - this.sent);
  }

  private queue<T>(run: () => Promise<T>): Promise<T | null> {
    const work = this.work.then(run).catch(() => null);
    this.work = work;
    return work;
  }
}
