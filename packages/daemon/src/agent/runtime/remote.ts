import { tr, type MessageKey } from "@handler/shared/i18n";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Query } from "@anthropic-ai/claude-agent-sdk";
import type { AgentUiRemote } from "@handler/shared";

interface RemoteAnswer {
  session_url?: string;
  bridge_session_id?: string;
  bridge_epoch?: number;
}

interface RemoteOptions {
  reattachSessionId?: string;
  keepSessionOnExit?: boolean;
}

export type RemoteQuery = Pick<Query, "close"> & { enableRemoteControl(enabled: boolean, name?: string, options?: RemoteOptions): Promise<RemoteAnswer | undefined> };

interface BridgeState {
  state?: string;
  bridge_epoch?: number;
  failure_kind?: string;
  failure_cause?: string;
  detail?: string;
  recovered?: boolean;
}

const LEAVE_WAIT_MS = 2_000;
const OFF: AgentUiRemote = { status: "off", url: null, name: null, reason: null };

const REASONS: [RegExp, MessageKey][] = [
  [/previous session is unavailable|couldn't reconnect/i, "agent.remote_resume"],
  [/ended_elsewhere/, "agent.remote_elsewhere"],
  [/trusted.?device|below_device_policy/i, "agent.remote_device"],
  [/couldn't verify your organization|policy_unverified/i, "agent.remote_policy_unknown"],
  [/policy|disableRemoteControl/i, "agent.remote_policy"],
  [/full-scope/i, "agent.remote_scope"],
  [/determine your organization|verify the signed-in account|failure:auth\b/i, "agent.remote_account"],
  [/flags_disabled|feature-flag evaluation/i, "agent.remote_flags"],
  [/eligibility|flags_unreachable/i, "agent.remote_eligibility"],
  [/isn't enabled for this account|gate_off/i, "agent.remote_not_enabled"],
  [/subscription|api\.anthropic\.com|with that sign-in/i, "agent.remote_subscription"],
  [/_floor_|version/i, "agent.remote_version"],
  [/could not reach|fetch failed|network|ECONN|ENOTFOUND|ETIMEDOUT|unexpected server response/i, "agent.remote_network"],
];

export function remoteReason(text: string): string {
  return tr(REASONS.find(([pattern]) => pattern.test(text))?.[1] ?? "agent.remote_failed");
}

function errorText(err: unknown): string {
  const { errorCode, refusalCause, message } = err as { errorCode?: unknown; refusalCause?: unknown; message?: unknown };
  return [errorCode, refusalCause, message].filter((part) => typeof part === "string").join(" ");
}

function errorCodeOf(err: unknown): string {
  const code = (err as { errorCode?: unknown }).errorCode;
  return typeof code === "string" ? code : "unknown";
}

export function folderRefusesRemote(cwd: string): boolean {
  let refused = false;
  for (const file of ["settings.json", "settings.local.json"]) {
    try {
      const value = (JSON.parse(readFileSync(join(cwd, ".claude", file), "utf8")) as { remoteControlAtStartup?: unknown }).remoteControlAtStartup;
      if (typeof value === "boolean") refused = !value;
    } catch {
      continue;
    }
  }
  return refused;
}

export class RemoteControl {
  private current: AgentUiRemote = OFF;
  private epoch: number | null = null;
  private attempt = 0;

  constructor(
    private readonly paneId: string,
    private sessionId: string | null,
    private readonly changed: () => void,
  ) {}

  view(): AgentUiRemote {
    return this.current;
  }

  get session(): string | null {
    return this.sessionId;
  }

  get active(): boolean {
    return this.current.status !== "off" && this.current.status !== "failed";
  }

  reset(waiting: boolean): void {
    this.attempt += 1;
    this.epoch = null;
    this.current = waiting ? { ...OFF, status: "connecting" } : OFF;
  }

  async connect(q: RemoteQuery, name: string, adopted: boolean): Promise<boolean> {
    const attempt = (this.attempt += 1);
    const reattach = adopted ? this.sessionId : null;
    this.sessionId = reattach;
    this.show({ status: "connecting", url: null, name, reason: null });
    try {
      const answer = await q.enableRemoteControl(true, name, { keepSessionOnExit: true, ...(reattach ? { reattachSessionId: reattach } : {}) });
      if (attempt !== this.attempt) return false;
      if (!answer?.session_url) throw new Error("no session url");
      this.epoch = answer.bridge_epoch ?? null;
      this.sessionId = answer.bridge_session_id ?? null;
      this.show({ status: "on", url: answer.session_url, name, reason: null });
      return true;
    } catch (err) {
      if (attempt !== this.attempt) return false;
      console.error(`agent ${this.paneId}: remote control: ${errorCodeOf(err)}`);
      this.sessionId = null;
      this.show({ status: "failed", url: null, name, reason: remoteReason(errorText(err)) });
      return false;
    }
  }

  async leave(q: RemoteQuery): Promise<void> {
    this.attempt += 1;
    this.epoch = null;
    this.sessionId = null;
    this.show(OFF);
    const left = q.enableRemoteControl(false, undefined, { keepSessionOnExit: false }).catch((err: unknown) => console.error(`agent ${this.paneId}: remote control off: ${errorCodeOf(err)}`));
    await Promise.race([left, new Promise((resolve) => setTimeout(resolve, LEAVE_WAIT_MS))]);
  }

  apply(message: BridgeState): "ended" | null {
    if (!this.active || this.current.status === "connecting") return null;
    if (message.state === "connected" && message.recovered && message.bridge_epoch !== undefined) {
      this.epoch = message.bridge_epoch;
      this.show({ ...this.current, status: "on", reason: null });
      return null;
    }
    if (message.bridge_epoch !== undefined && message.bridge_epoch !== this.epoch) return null;
    const ended = message.state === "policy_disabled" || (message.state === "failed" && message.failure_kind === "ended_elsewhere");
    if (!ended && message.state !== "failed") return null;
    const reason = remoteReason([message.state, `failure:${message.failure_kind ?? ""}`, message.failure_kind, message.failure_cause, message.detail].filter(Boolean).join(" "));
    if (!ended) {
      this.show({ ...this.current, status: "lost", reason: reason === remoteReason("") ? tr("agent.the_remote_connection_was_lost") : reason });
      return null;
    }
    this.epoch = null;
    this.sessionId = null;
    this.show({ ...OFF, status: "failed", reason });
    return "ended";
  }

  private show(next: AgentUiRemote): void {
    this.current = next;
    this.changed();
  }
}
