import type { Daemon } from "../daemon.js";
import { PaneActivity } from "./activity.js";
import { extMethods } from "./index.js";

export function registerExtMethods(daemon: Daemon): void {
  const activity = new PaneActivity(daemon);
  const methods = extMethods({
    pane(paneId) {
      const pane = daemon.state.panes.get(paneId);
      if (!pane) return null;
      const info = daemon.paneInfo(pane);
      const terminal = daemon.terminals.get(paneId);
      return {
        cwd: info.foreground_cwd ?? info.cwd ?? pane.cwd,
        shellPid: terminal ? terminal.pid : null,
        agentPid: daemon.agentPanes?.processId(paneId) ?? null,
        agent: info.agent ?? null,
        agentSession: pane.agentSession ? { kind: pane.agentSession.kind, value: pane.agentSession.value } : null,
      };
    },
    paneActivity: () => activity.all(),
    talk(paneId) {
      const chat = daemon.agentPanes?.chat(paneId);
      return chat ? { messages: chat.messages, requests: chat.requests() } : null;
    },
    sessionPanes() {
      const panes = new Map<string, string>();
      for (const pane of daemon.state.panes.values()) if (pane.agentSession?.kind === "id") panes.set(pane.agentSession.value, pane.id);
      return panes;
    },
  });
  daemon.registerMethods(Object.fromEntries(Object.entries(methods).map(([name, handler]) => [name, (params) => handler(params)])));
}
