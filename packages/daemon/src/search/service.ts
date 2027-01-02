import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { allTalkPatterns, onTalkPatterns } from "@handler/shared";
import { inBackground } from "../background.js";
import type { IndexerOrder } from "./indexer-main.js";
import { IndexRunner } from "./index-runner.js";
import type { ChatAnswer, ChatQuery } from "./searcher.js";
import type { SearcherData, SearchTalk } from "./searcher-main.js";
import { StoreReader } from "./store-reader.js";
import { chatsKept, searchIndexPath } from "./store.js";

const YOUNG_MB = 8;
const SEARCHING_MS = 30_000;
const JUST_ENDED_MS = 3000;

export function entryPath(name: "indexer" | "searcher" | "stores"): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const bundled = join(here, `search-${name}.js`);
  return existsSync(bundled) ? bundled : join(here, `${name}-main.js`);
}

class SearchIndex {
  private readonly runner = new IndexRunner<ChatQuery, ChatAnswer>({
    indexer: () => {
      const command = [process.execPath, entryPath("indexer"), searchIndexPath(), JSON.stringify(allTalkPatterns())];
      const [file, ...args] = inBackground(command);
      return spawn(file!, args, { stdio: ["ignore", "ignore", "inherit", "ipc"] });
    },
    searcher: () => new Worker(entryPath("searcher"), { workerData: { path: searchIndexPath(), talk: allTalkPatterns() } satisfies SearcherData, resourceLimits: { maxYoungGenerationSizeMb: YOUNG_MB } }),
    kept: () => chatsKept(searchIndexPath()),
    partial: true,
    warm: () => undefined,
  });

  readonly stores = new StoreReader(() => entryPath("stores"));

  constructor() {
    onTalkPatterns(() => {
      const talk = allTalkPatterns();
      this.runner.order({ talk } satisfies IndexerOrder);
      this.runner.tell({ talk } satisfies SearchTalk);
    });
  }

  start(): void {
    this.runner.start();
  }

  close(): void {
    this.runner.close();
    this.stores.close();
  }

  progress(): number | null {
    return this.runner.progress();
  }

  turnEnded(): void {
    this.hurry(JUST_ENDED_MS);
  }

  chats(query: ChatQuery): Promise<ChatAnswer | null> {
    this.hurry(SEARCHING_MS);
    return this.runner.ask(query);
  }

  private hurry(ms: number): void {
    this.runner.order({ hurry: ms } satisfies IndexerOrder);
  }
}

export const searchIndex = new SearchIndex();
