import { dirname } from "node:path";
import { mkdirSync } from "node:fs";
import { setTalkPatterns, type TalkPatterns } from "@handler/shared";
import { hasRoom, type IndexerMessage } from "./file-indexer.js";
import { Indexer } from "./indexer.js";

export type IndexerOrder = "rebuild" | { hurry: number } | { talk: TalkPatterns[] };

const path = process.argv[2]!;
const report = (message: IndexerMessage) => {
  if (process.connected) process.send!(message);
};

process.on("disconnect", () => process.exit(0));
mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
if (process.argv[3]) setTalkPatterns(JSON.parse(process.argv[3]) as TalkPatterns[]);
if (hasRoom(path)) {
  const indexer = new Indexer(path, report, () => process.disconnect());
  process.on("message", (order: IndexerOrder) => {
    if (order === "rebuild") indexer.rebuild();
    else if ("hurry" in order) indexer.hurry(order.hurry);
    else setTalkPatterns(order.talk);
  });
  indexer.start();
} else report({ state: "off", reason: "not enough disk space" });
