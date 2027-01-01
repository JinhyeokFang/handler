import { realpathSync, statSync } from "node:fs";
import type { SavedTalk } from "@handler/shared/agent-link";
import { filesOf, TALK_FORMATS } from "./talk-formats.js";

const LOOKED = 200;
const SHOWN = 50;

const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

export const keepsTalks = (agent: string): boolean => TALK_FORMATS.some((format) => format.agent === agent);

export async function pastTalks(agent: string, cwd: string): Promise<SavedTalk[]> {
  const found: SavedTalk[] = [];
  const here = real(cwd);
  for (const format of TALK_FORMATS.filter((each) => each.agent === agent)) {
    const files = filesOf(format).map((path) => ({ path, at: statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0 })).sort((a, b) => b.at - a.at);
    for (const { path, at } of files.slice(0, LOOKED)) {
      const about = await format.about(path);
      if (about.hidden || !about.id || (about.cwd !== null && real(about.cwd) !== here)) continue;
      found.push({ sessionId: about.id, summary: about.title || about.id, lastModified: at, cwd });
    }
  }
  return found.sort((a, b) => b.lastModified - a.lastModified).slice(0, SHOWN);
}
