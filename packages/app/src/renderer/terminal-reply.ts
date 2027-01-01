import type { PaneInfo } from "@handler/shared";
import { QUOTE_LIMIT } from "@handler/shared/quote";
import { workPane } from "./side/follow.js";
import { focusPane } from "./actions.js";
import { bridge } from "./bridge.js";
import { kindOf } from "./workspace-kinds.js";
import { renderers } from "./panes-view.js";
import { store } from "./store.js";

const FILE_CHARS = 50_000;

function agentIn(tabId: string | null | undefined): PaneInfo | null {
  const pane = workPane(store.snapshot, tabId);
  return pane?.kind === "agent" ? pane : null;
}

export function replyTarget(terminalId: string): string | null {
  const tabs = store.snapshot?.tabs ?? [];
  const tab = store.tab(store.pane(terminalId)?.tab_id) ?? tabs.find((candidate) => candidate.side?.console_pane_id === terminalId);
  if (!tab) return null;
  const near = agentIn(tab.tab_id);
  if (near) return near.pane_id;
  const kind = kindOf(store.workspace(tab.workspace_id));
  if (kind) return agentIn(kind.replyTab?.())?.pane_id ?? null;
  const previous = store.pane(store.previousPane);
  if (previous?.kind === "agent" && previous.workspace_id === tab.workspace_id) return previous.pane_id;
  return tabs.filter((other) => other.workspace_id === tab.workspace_id).map((other) => agentIn(other.tab_id)).find((pane) => pane !== null)?.pane_id ?? null;
}

export async function replyWith(terminalId: string, text: string): Promise<void> {
  const target = replyTarget(terminalId);
  const said = text.replace(/^\s*\n|\s+$/g, "");
  if (!target || !said) return;
  const file = said.length > FILE_CHARS ? await bridge.savePaste(target, said).catch(() => null) : null;
  await focusPane(target).catch(() => undefined);
  const renderer = renderers.get(target);
  if (file) renderer?.paste?.(`@"${file}" `);
  else if (said.length <= QUOTE_LIMIT) renderer?.quote?.(said);
  else {
    const fence = "`".repeat(Math.max(3, ...[...said.matchAll(/`+/g)].map(([run]) => run.length + 1)));
    renderer?.paste?.(`${fence}\n${said}\n${fence}\n`);
  }
}
