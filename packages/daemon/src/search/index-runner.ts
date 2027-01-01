import type { ChildProcess } from "node:child_process";
import type { Worker } from "node:worker_threads";
import type { IndexerMessage } from "./file-indexer.js";

const RESTART_MS = 30_000;
const RESTART_LIMIT = 5;

export type SearchReply = { id: number; answer: unknown } | { id: number; error: string; damaged: boolean };

export interface IndexParts {
  indexer(): ChildProcess;
  searcher(): Worker;
  kept(): boolean;
  partial?: boolean;
  warm?(searcher: Worker): void;
}

export class IndexRunner<Query, Answer> {
  private child: ChildProcess | null = null;
  private worker: Worker | null = null;
  private state: IndexerMessage | null = null;
  private readonly waiting = new Map<number, (answer: unknown) => void>();
  private lastId = 0;
  private restarts = 0;
  private closed = true;

  constructor(private readonly parts: IndexParts) {}

  start(): void {
    this.closed = false;
    this.startIndexer();
    if (this.isKept()) this.warm();
  }

  close(): void {
    this.closed = true;
    this.state = null;
    this.child?.kill();
    this.dropSearcher();
  }

  progress(): number | null {
    return this.state?.state === "building" ? this.state.percent : null;
  }

  isReady(): boolean {
    return this.state?.state === "ready";
  }

  order(message: object | string): void {
    if (this.child?.connected) this.child.send(message);
  }

  tell(message: object): void {
    this.worker?.postMessage(message);
  }

  ask(query: Query): Promise<Answer | null> {
    const usable = this.state === null ? !this.closed && this.isKept() : this.state.state === "ready" || (this.state.state === "building" && (this.parts.partial === true || this.isKept()));
    if (!usable) return Promise.resolve(null);
    const id = ++this.lastId;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve as (answer: unknown) => void);
      this.searcher().postMessage({ id, query });
    });
  }

  private isKept(): boolean {
    try {
      return this.parts.kept();
    } catch {
      return false;
    }
  }

  private warm(): void {
    this.parts.warm?.(this.searcher());
  }

  private startIndexer(): void {
    const child = this.parts.indexer();
    this.child = child;
    child.on("message", (message: IndexerMessage) => {
      if (this.child !== child || this.closed) return;
      this.state = message;
      if (message.state === "off") console.error(`search index: off, ${message.reason}`);
      else this.searcher();
      if (message.state === "ready") this.warm();
    });
    child.once("error", (error) => console.error(`search index: ${error.message}`));
    child.once("close", (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      if (this.closed || this.state?.state === "off") return;
      if (code === 0 && this.state?.state === "ready") return this.startIndexer();
      console.error(`search index: indexer ended with ${signal ?? code}`);
      if (++this.restarts > RESTART_LIMIT) this.state = { state: "off", reason: "indexer keeps ending" };
      else setTimeout(() => !this.closed && this.startIndexer(), RESTART_MS).unref();
    });
  }

  private searcher(): Worker {
    if (this.worker) return this.worker;
    const worker = this.parts.searcher();
    this.worker = worker;
    worker.unref();
    worker.on("message", (reply: SearchReply) => {
      if ("error" in reply) {
        console.error(`search index: ${reply.error}`);
        if (reply.damaged) this.order("rebuild");
      }
      this.answer(reply.id, "error" in reply ? null : reply.answer);
    });
    worker.on("error", (error) => {
      console.error(`search index: ${(error as Error).message}`);
      if (this.worker === worker) this.dropSearcher();
    });
    return worker;
  }

  private dropSearcher(): void {
    void this.worker?.terminate();
    this.worker = null;
    for (const id of [...this.waiting.keys()]) this.answer(id, null);
  }

  private answer(id: number, value: unknown): void {
    this.waiting.get(id)?.(value);
    this.waiting.delete(id);
  }
}
