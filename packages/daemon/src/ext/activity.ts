import type { AgentUiRequest, EventEnvelope, PaneRequest } from "@handler/shared";
import type { Daemon } from "../daemon.js";
import type { ExtHost, ExtPaneActivity } from "./host.js";
import { transcriptTimes } from "./transcripts.js";

interface Entry {
  movedAt: number | null;
  statusAt: number | null;
  status: string | null;
  requests: Map<string, Omit<PaneRequest, "id">>;
}

function firstQuestion(input: Record<string, unknown>): string | null {
  const questions = Array.isArray(input.questions) ? (input.questions as { question?: unknown }[]) : [];
  const question = questions[0]?.question;
  return typeof question === "string" ? question : null;
}

export function describeRequest(request: AgentUiRequest): Omit<PaneRequest, "id"> {
  const input = request.input ?? {};
  const text = [firstQuestion(input), input.command, input.file_path, input.url, input.plan, request.description, request.title].find((value): value is string => typeof value === "string" && value.trim().length > 0);
  return { tool: request.tool_name, text: (text ?? "").trim().split("\n")[0]!.slice(0, 300), ...(request.decision_reason ? { reason: request.decision_reason } : {}) };
}

export class PaneActivity {
  private readonly panes = new Map<string, Entry>();

  constructor(private readonly daemon: Daemon) {
    daemon.on("output", (paneId: string) => {
      this.entry(paneId).movedAt = Date.now();
    });
    daemon.on("event", (event: EventEnvelope) => this.onEvent(event));
  }

  private entry(paneId: string): Entry {
    let entry = this.panes.get(paneId);
    if (!entry) {
      entry = { movedAt: null, statusAt: null, status: null, requests: new Map() };
      this.panes.set(paneId, entry);
    }
    return entry;
  }

  private onEvent(event: EventEnvelope): void {
    const data = event.data as Record<string, unknown>;
    const paneId = data.pane_id;
    if (typeof paneId !== "string") return;
    switch (event.event) {
      case "agent_message":
        this.entry(paneId).movedAt = Date.now();
        return;
      case "agent_request": {
        const request = data.request as AgentUiRequest;
        this.entry(paneId).requests.set(request.id, describeRequest(request));
        return;
      }
      case "agent_request_resolved":
        this.entry(paneId).requests.delete(String(data.request_id));
        return;
      case "pane_agent_status_changed": {
        const entry = this.entry(paneId);
        if (entry.status === data.agent_status) return;
        entry.status = String(data.agent_status);
        entry.statusAt = Date.now();
        return;
      }
      case "pane_exited":
        this.panes.get(paneId)?.requests.clear();
        return;
      case "pane_closed":
        this.panes.delete(paneId);
        return;
    }
  }

  all(): Record<string, ExtPaneActivity> {
    const out: Record<string, ExtPaneActivity> = {};
    for (const [paneId, entry] of this.panes) {
      if (!this.daemon.state.panes.has(paneId)) continue;
      out[paneId] = { moved_at: entry.movedAt, status_at: entry.statusAt, request: [...entry.requests.values()][0] ?? null };
    }
    return out;
  }
}

export async function paneActivity(host: ExtHost) {
  const panes = host.paneActivity();
  const sessions = host.sessionPanes();
  for (const [sessionId, at] of await transcriptTimes(sessions.keys())) {
    const paneId = sessions.get(sessionId)!;
    const activity = panes[paneId] ?? { moved_at: null, status_at: null, request: null };
    panes[paneId] = { ...activity, moved_at: Math.max(activity.moved_at ?? 0, at) };
  }
  return { type: "ext_pane_activity", panes };
}
