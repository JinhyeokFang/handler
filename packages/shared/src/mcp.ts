import { tr } from "./i18n.js";

export type McpStatus = "connected" | "failed" | "needs-auth" | "pending" | "disabled" | "blocked" | "unapproved" | "rejected" | "unknown";

export interface McpTool {
  name: string;
  full_name: string;
  read_only: boolean;
  destructive: boolean;
  open_world: boolean;
}

export interface McpServer {
  name: string;
  status: McpStatus;
  usable: boolean;
  error: string | null;
  scope: string | null;
  path: string | null;
  target: string;
  config: Record<string, unknown> | null;
  tools: McpTool[];
  approval: "approved" | "rejected" | "pending" | null;
  sign_in: "oauth" | "claudeai" | null;
  signing: boolean;
  watching: boolean;
  sign_in_error: string | null;
}

export interface McpList {
  type: "mcp_list";
  source: "pane" | "probe" | null;
  profile: string | null;
  servers: McpServer[];
  problems: string[];
  claude_json: string;
}

export interface McpSignIn {
  type: "mcp_sign_in";
  url: string | null;
}

export const MCP_METHODS = {
  list: "mcp.list",
  toggle: "mcp.toggle",
  reconnect: "mcp.reconnect",
  signIn: "mcp.sign_in",
  finishSignIn: "mcp.finish_sign_in",
  cancelSignIn: "mcp.cancel_sign_in",
  signOut: "mcp.sign_out",
} as const;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function safeMcpPage(address: unknown): string | null {
  if (typeof address !== "string" || !/^https?:\/\/[^\s\u0000-\u0020\u007f-\u009f]+$/i.test(address)) return null;
  try {
    const { protocol, hostname, href } = new URL(address);
    return protocol === "https:" || LOCAL_HOSTS.has(hostname) ? href : null;
  } catch {
    return null;
  }
}

export type McpTone = "good" | "warn" | "bad" | "plain";

const STATUS = {
  connected: ["mcp.connected", "good"],
  failed: ["mcp.failed", "bad"],
  "needs-auth": ["mcp.needs_sign_in", "warn"],
  pending: ["mcp.connecting", "plain"],
  disabled: ["mcp.off", "plain"],
  blocked: ["mcp.blocked", "bad"],
  unapproved: ["mcp.unapproved", "warn"],
  rejected: ["mcp.rejected", "plain"],
  unknown: ["mcp.not_checked", "plain"],
} as const satisfies Record<McpStatus, readonly [string, McpTone]>;

const SCOPE = {
  user: "mcp.scope_user",
  local: "mcp.scope_local",
  project: "mcp.scope_project",
  plugin: "mcp.scope_plugin",
  claudeai: "mcp.scope_claudeai",
  managed: "mcp.scope_managed",
  enterprise: "mcp.scope_managed",
} as const;

export function mcpStatus({ status, signing }: McpServer): { text: string; tone: McpTone } {
  if (signing) return { text: tr("mcp.waiting_for_sign_in"), tone: "warn" };
  const [key, tone] = STATUS[status];
  return { text: tr(key), tone };
}

export function mcpScope(scope: string | null): string {
  return scope && Object.hasOwn(SCOPE, scope) ? tr(SCOPE[scope as keyof typeof SCOPE]) : tr("mcp.scope_other");
}

export function mcpToolMarks(tool: McpTool): string[] {
  return [...(tool.read_only ? [tr("mcp.read_only")] : []), ...(tool.destructive ? [tr("mcp.destructive")] : []), ...(tool.open_world ? [tr("mcp.open_world")] : [])];
}

export interface McpHooks {
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  place(): Record<string, unknown>;
  open(url: string): boolean;
  say(text: string, tone: "plain" | "bad"): void;
  changed(): void;
}

const POLL_MS = 1_000;
const PENDING_POLLS = 60;
const ACTIONS = ["reconnect", "enable", "disable"] as const;

export class McpDesk {
  list: McpList | null = null;
  problem: string | null = null;
  private readonly busy = new Set<string>();
  loading = false;
  readonly signIns = new Map<string, McpSignIn & { opened: boolean }>();
  readonly pages = new Map<string, string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private polls = 0;
  private turn = 0;
  private closed = false;

  constructor(private readonly hooks: McpHooks) {}

  server(name: string): McpServer | undefined {
    return this.list?.servers.find((server) => server.name === name);
  }

  isBusy(name: string): boolean {
    return this.busy.has(name) || this.busy.has("");
  }

  forget(): void {
    this.turn += 1;
    this.list = null;
    this.problem = null;
    this.signIns.clear();
    this.pages.clear();
  }

  async load(probe = false): Promise<void> {
    const turn = ++this.turn;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.polls = 0;
    this.loading = true;
    if (probe || !this.list) this.hooks.changed();
    await this.read(turn, probe);
  }

  private async read(turn: number, probe: boolean): Promise<void> {
    const before = JSON.stringify([this.list, this.problem, this.loading]);
    let next: McpList | null = null;
    let problem: string | null = null;
    try {
      next = (await this.hooks.request(MCP_METHODS.list, { ...this.hooks.place(), probe })) as McpList;
    } catch (error) {
      problem = (error as Error).message;
    }
    if (this.closed || turn !== this.turn) return;
    this.loading = false;
    this.problem = problem;
    if (next) this.take(next);
    else if (problem === tr("mcp.session_ended")) {
      this.list = null;
      this.signIns.clear();
    }
    if (JSON.stringify([this.list, this.problem, this.loading]) !== before) this.hooks.changed();
    this.pollLater();
  }

  private take(next: McpList): void {
    for (const name of this.signIns.keys()) {
      const server = next.servers.find((each) => each.name === name);
      if (server?.signing) continue;
      this.signIns.delete(name);
      if (server?.status === "connected" && !server.sign_in_error) this.hooks.say(tr("mcp.signed_in", { name }), "plain");
    }
    this.list = next;
  }

  private pollLater(): void {
    const servers = this.list?.servers ?? [];
    const waiting = this.busy.size > 0 || servers.some(({ signing, watching }) => signing || watching);
    const unsettled = servers.some(({ status }) => status === "pending") || (!this.list && this.problem === tr("mcp.no_session"));
    if (!waiting && !(unsettled && this.polls < PENDING_POLLS)) return;
    this.polls += waiting ? 0 : 1;
    this.timer = setTimeout(() => void this.read(this.turn, false), POLL_MS);
  }

  private async act(name: string | null, method: string, params: Record<string, unknown>, done: (result: Record<string, unknown>) => void): Promise<boolean> {
    const key = name ?? "";
    if (this.isBusy(key)) return false;
    this.busy.add(key);
    this.pages.delete(key);
    this.hooks.changed();
    if (this.list) void this.load();
    let ok = true;
    try {
      done((await this.hooks.request(method, { ...this.hooks.place(), ...(name === null ? {} : { name }), ...params })) as Record<string, unknown>);
    } catch (error) {
      ok = false;
      this.hooks.say((error as Error).message, "bad");
    }
    this.busy.delete(key);
    if (this.closed) return ok;
    this.hooks.changed();
    await this.load();
    return ok;
  }

  reconnect(name: string, explain = false): Promise<boolean> {
    return this.act(name, MCP_METHODS.reconnect, {}, ({ status, error }) => {
      if (status === "connected") this.hooks.say(tr("mcp.reconnected", { name }), "plain");
      else if (status === "needs-auth") this.hooks.say(tr("mcp.sign_in_first", { name }), "bad");
      else if (status !== "pending") this.hooks.say(explain && typeof error === "string" ? tr("mcp.couldnt_connect_because", { name, error }) : tr("mcp.couldnt_connect", { name }), "bad");
    });
  }

  toggle(name: string, enabled: boolean): Promise<boolean> {
    return this.act(name, MCP_METHODS.toggle, { enabled }, () => this.hooks.say(tr(enabled ? "mcp.turned_on" : "mcp.turned_off", { name }), "plain"));
  }

  openPage(name: string, address: string): boolean {
    const page = safeMcpPage(address);
    if (page) return this.hooks.open(page);
    this.hooks.say(tr("mcp.unsafe_page", { name }), "bad");
    return false;
  }

  signIn(name: string): Promise<boolean> {
    return this.act(name, MCP_METHODS.signIn, {}, (result) => {
      const signIn = result as unknown as McpSignIn;
      this.signIns.set(name, { ...signIn, opened: signIn.url !== null && this.openPage(name, signIn.url) });
    });
  }

  finish(name: string, address: string): Promise<boolean> {
    return this.act(name, MCP_METHODS.finishSignIn, { address }, () => undefined);
  }

  cancel(name: string): Promise<boolean> {
    this.signIns.delete(name);
    return this.act(name, MCP_METHODS.cancelSignIn, {}, () => undefined);
  }

  signOut(name: string): Promise<boolean> {
    return this.act(name, MCP_METHODS.signOut, {}, ({ url }) => {
      if (typeof url !== "string") this.hooks.say(tr("mcp.signed_out", { name }), "plain");
      else if (!this.openPage(name, url) && safeMcpPage(url)) this.pages.set(name, url);
    });
  }

  async command(args: string): Promise<void> {
    const [, word = "", rest = ""] = /^(\S+)\s*([\s\S]*)$/.exec(args.trim()) ?? [];
    const action = ACTIONS.find((each) => each === word);
    const name = rest.trim();
    if (!action) return this.hooks.say(tr("mcp.unknown_action"), "bad");
    if (name && name !== "all") {
      if (action === "reconnect") await this.reconnect(name, true);
      else await this.toggle(name, action === "enable");
      return;
    }
    await this.act(null, action === "reconnect" ? MCP_METHODS.reconnect : MCP_METHODS.toggle, action === "reconnect" ? {} : { enabled: action === "enable" }, ({ changed, failed }) => {
      const count = Number(changed);
      const done = { reconnect: "mcp.reconnected_all", enable: "mcp.turned_on_all", disable: "mcp.turned_off_all" } as const;
      const none = { reconnect: "mcp.nothing_to_reconnect", enable: "mcp.all_on", disable: "mcp.all_off" } as const;
      const left = Array.isArray(failed) ? failed.join(", ") : "";
      this.hooks.say([...(count > 0 ? [tr(done[action], { count })] : left ? [] : [tr(none[action])]), ...(left ? [tr("mcp.not_connected", { names: left })] : [])].join(" "), left ? "bad" : "plain");
    });
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
  }
}
