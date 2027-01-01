import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { configDir } from "@handler/shared";
import { inodeOf, openToRead, stateOf } from "./index-file.js";

const VERSION = 1;
const FOLDER = "search-index";

export const MESSAGES_PER_FILE = 2 ** 24;
export const CHAT = 1;
export const CHATS_READY = "chats_ready";

const CHAT_TABLES = `
create table if not exists message(id integer primary key, at text not null, start integer not null, length integer not null);
create virtual table if not exists chat using fts5(text, tokenize='trigram', content='', contentless_delete=1);
create virtual table if not exists chat_terms using fts5vocab(chat, row);
`;

export function searchIndexPath(): string {
  return join(configDir(), FOLDER, `v${VERSION}.db`);
}

export function shapeChats(db: DatabaseSync): void {
  db.exec(CHAT_TABLES);
}

export function chatsKept(path: string): boolean {
  if (inodeOf(path) === null) return false;
  const db = openToRead(path);
  try {
    return stateOf(db, CHATS_READY) === 1;
  } finally {
    db.close();
  }
}
