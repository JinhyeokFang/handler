import type { ResponseResult } from "@handler/shared";
import { agentFlow, agentReplies, agentSessions, paneAges } from "./agent.js";
import { paneActivity } from "./activity.js";
import { fsFind } from "./find-files.js";
import { fsComplete, fsCreate, fsRead, fsRename, fsSearch, fsSearchStop, fsTrash, fsTree, fsWrite, gitChanges, gitChangeset, gitDefinition, gitDiff, gitFile, gitRevert, gitStatus, gitWorkdiff, gitWorktrees } from "./files.js";
import { conversationRead, conversationSearch } from "./conversations.js";
import type { ExtHost, Params } from "./host.js";
import { usageInsights } from "./insights.js";
import { paneTalk } from "./pane-talk.js";
import { mediaList } from "./media.js";
import { claudeUsage, claudeUsageDetails } from "./usage.js";

export type { ExtHost, ExtPane, ExtAgentSession } from "./host.js";

export type ExtHandler = (params: Params) => Promise<ResponseResult>;

export function extMethods(host: ExtHost): Record<string, ExtHandler> {
  return {
    "ext.fs.tree": fsTree,
    "ext.fs.read": fsRead,
    "ext.fs.write": fsWrite,
    "ext.fs.create": fsCreate,
    "ext.fs.rename": fsRename,
    "ext.fs.trash": fsTrash,
    "ext.fs.search": fsSearch,
    "ext.fs.search.stop": fsSearchStop,
    "ext.fs.find": fsFind,
    "ext.fs.complete": fsComplete,
    "ext.git.status": gitStatus,
    "ext.git.diff": gitDiff,
    "ext.git.workdiff": gitWorkdiff,
    "ext.git.worktrees": gitWorktrees,
    "ext.git.changes": gitChanges,
    "ext.git.changeset": gitChangeset,
    "ext.git.revert": gitRevert,
    "ext.git.file": gitFile,
    "ext.git.definition": gitDefinition,
    "ext.agent.replies": (params) => agentReplies(host, params),
    "ext.agent.flow": (params) => agentFlow(host, params),
    "ext.agent.sessions": agentSessions,
    "ext.conversation.search": (params) => conversationSearch(host, params),
    "ext.conversation.read": conversationRead,
    "ext.pane.talk": (params) => paneTalk(host, params),
    "ext.pane.ages": (params) => paneAges(host, params),
    "ext.pane.activity": () => paneActivity(host),
    "ext.usage.claude": claudeUsage,
    "ext.usage.details": claudeUsageDetails,
    "ext.usage.insights": () => usageInsights(),
    "ext.media.list": () => mediaList(host),
  };
}
