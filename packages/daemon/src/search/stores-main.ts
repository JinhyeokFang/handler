import { parentPort } from "node:worker_threads";
import type { ConversationHit } from "./conversation-text.js";
import { formatOf, spokenIn } from "./talk-formats.js";
import { keptStores, searchStore, spokenInStore } from "./talk-stores.js";
import type { ChatAnswer, ChatQuery } from "./searcher.js";

export type StoreRequest = { id: number } & ({ search: ChatQuery } | { read: { path: string; session: string } });
export type StoreReply = { id: number } & ({ answer: ChatAnswer } | { spoken: ConversationHit[] | null } | { error: string });

const failed = new Set<string>();

function search(query: ChatQuery): ChatAnswer {
  const answers = keptStores().flatMap((store) => {
    try {
      return [searchStore(store, query)];
    } catch (error) {
      const problem = `search ${store.agent}: ${(error as Error).message}`;
      if (!failed.has(problem)) console.error(problem);
      failed.add(problem);
      return [];
    }
  });
  return { total: answers.reduce((sum, { total }) => sum + total, 0), sessions: answers.flatMap(({ sessions }) => sessions) };
}

function read(path: string, session: string): ConversationHit[] | null {
  const store = keptStores().find((each) => each.file() === path);
  if (store) return spokenInStore(store, session);
  const format = formatOf(path);
  return format && spokenIn(path, format);
}

parentPort!.on("message", (request: StoreRequest) => {
  let reply: StoreReply;
  try {
    reply = "search" in request ? { id: request.id, answer: search(request.search) } : { id: request.id, spoken: read(request.read.path, request.read.session) };
  } catch (error) {
    reply = { id: request.id, error: (error as Error).message };
  }
  parentPort!.postMessage(reply);
});
