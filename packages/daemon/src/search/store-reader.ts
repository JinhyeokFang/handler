import { Worker } from "node:worker_threads";
import type { ConversationHit } from "./conversation-text.js";
import type { ChatAnswer, ChatQuery } from "./searcher.js";
import type { StoreReply, StoreRequest } from "./stores-main.js";
import { keptStores } from "./talk-stores.js";

const IDLE_MS = 60_000;
const NOTHING: ChatAnswer = { total: 0, sessions: [] };

type Asked = { search: ChatQuery } | { read: { path: string; session: string } };
interface Waiting {
  asked: Asked;
  resolve(reply: StoreReply): void;
}

export class StoreReader {
  private worker: Worker | null = null;
  private running: (Waiting & { id: number }) | null = null;
  private queue: Waiting[] = [];
  private lastId = 0;
  private idle: NodeJS.Timeout | null = null;

  constructor(private readonly entry: () => string) {}

  async search(query: ChatQuery): Promise<ChatAnswer> {
    if (keptStores().length === 0) return NOTHING;
    for (const old of this.queue.filter(({ asked }) => "search" in asked)) old.resolve({ id: 0, answer: NOTHING });
    this.queue = this.queue.filter(({ asked }) => !("search" in asked));
    const reply = await this.ask({ search: query });
    if ("error" in reply) console.error(`search other agents: ${reply.error}`);
    return "answer" in reply ? reply.answer : NOTHING;
  }

  async read(path: string, session: string): Promise<ConversationHit[] | null> {
    const reply = await this.ask({ read: { path, session } });
    if ("error" in reply) throw new Error(reply.error);
    return "spoken" in reply ? reply.spoken : null;
  }

  close(): void {
    void this.worker?.terminate();
    this.worker = null;
  }

  private ask(asked: Asked): Promise<StoreReply> {
    return new Promise((resolve) => {
      this.queue.push({ asked, resolve });
      this.next();
    });
  }

  private next(): void {
    if (this.running) return;
    const waiting = this.queue.shift();
    if (this.idle) clearTimeout(this.idle);
    if (!waiting) {
      this.idle = setTimeout(() => this.close(), IDLE_MS).unref();
      return;
    }
    this.running = { ...waiting, id: ++this.lastId };
    this.started().postMessage({ id: this.lastId, ...waiting.asked } satisfies StoreRequest);
  }

  private finish(reply: StoreReply): void {
    const done = this.running;
    this.running = null;
    done?.resolve(reply);
    this.next();
  }

  private started(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(this.entry());
    this.worker = worker;
    worker.unref();
    worker.on("message", (reply: StoreReply) => this.finish(reply));
    worker.on("error", (error) => {
      if (this.worker === worker) this.worker = null;
      this.finish({ id: 0, error: (error as Error).message });
    });
    return worker;
  }
}
