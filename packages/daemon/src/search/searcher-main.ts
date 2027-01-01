import { parentPort, workerData } from "node:worker_threads";
import { setTalkPatterns, type TalkPatterns } from "@handler/shared";
import { isDamaged } from "./index-file.js";
import type { SearchReply } from "./index-runner.js";
import { Searcher, type ChatQuery } from "./searcher.js";

export type SearchRequest = { id: number; query: ChatQuery };
export type SearchTalk = { talk: TalkPatterns[] };

export interface SearcherData {
  path: string;
  talk: TalkPatterns[];
}

const { path, talk } = workerData as SearcherData;
setTalkPatterns(talk);
const searcher = new Searcher(path);

parentPort!.on("message", (request: SearchRequest | SearchTalk) => {
  if ("talk" in request) return setTalkPatterns(request.talk);
  let reply: SearchReply;
  try {
    reply = { id: request.id, answer: searcher.chats(request.query) };
  } catch (error) {
    reply = { id: request.id, error: (error as Error).message, damaged: isDamaged(error) };
    searcher.close();
  }
  parentPort!.postMessage(reply);
});
