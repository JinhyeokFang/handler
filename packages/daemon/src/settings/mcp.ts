import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import { maskJson, maskText, MCP_METHODS, type ClaudeMcpServer, type ClaudeSettingsFile, type McpList, type McpServer, type McpStatus, type McpTool, type ResponseResult, safeMcpPage } from "@handler/shared";
import { tr } from "@handler/shared/i18n";
import { claudeProfiles, profileEnv, profileNamed } from "../agent/runtime/profiles.js";
import type { MethodHandler } from "../daemon.js";
import { optBool, optStr, reqStr } from "../methods/params.js";
import { ApiFailure } from "../state.js";
import { readJson, readSettings } from "./files.js";
import { heldProbe, openProbe, probeEnv, type Probe, type SettingsPort } from "./live.js";
import { deniedRules, isDenied, scanMcp, scanPluginServers } from "./scan.js";

type Json = Record<string, unknown>;
type RawServer = Omit<McpServerStatus, "config"> & { config?: Json };

interface Link {
  key: string;
  source: "pane" | "probe" | null;
  cwd: string;
  profile: string | null;
  env: Record<string, string>;
  others: Control[];
  control: Control | null;
}

type Control = (op: string, args: unknown[]) => Promise<unknown>;

interface SignIn {
  waiting: boolean;
  cancelled: boolean;
  error: string | null;
}

interface Known {
  configured: ClaudeMcpServer[];
  denied: Json[];
  file: string;
}

const CONNECTORS = "https://claude.ai/customize/connectors";
const SIGN_IN_MS = 10 * 60_000;
const LOOK_MS = 500;
const CONNECTOR_LOOK_MS = 4_000;
const SETTLE_MS = 1_500;
const SETTLE_TRIES = 8;
const CARRY_MS = 2_000;
const CARRY_TRIES = 4;
const SCOPES = ["user", "project", "local", "managed"] as const;
const CONNECTOR_PREFIX = "claude.ai ";

function object(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
}

export function withoutSecrets(text: string): string {
  return maskText(text.replace(/([a-z][a-z0-9+.-]*:\/\/[^\s"'<>?#]+)[?#][^\s"'<>]*/gi, "$1").replace(/\b(code|state|access_token|refresh_token|id_token|client_secret)=[^&\s"']+/gi, "$1=…"));
}

function messageOf(error: unknown): string {
  return withoutSecrets(error instanceof Error ? error.message : String(error));
}

export function toolFullName(server: string, tool: string): string {
  const plain = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, "_");
  const prefix = server.startsWith(CONNECTOR_PREFIX) ? plain(server).replace(/_+/g, "_").replace(/^_|_$/g, "") : plain(server);
  return `mcp__${prefix}__${plain(tool)}`;
}

function targetOf(config: Json): string {
  if (config.type === "claudeai-proxy") return "claude.ai";
  if (typeof config.url === "string") return withoutSecrets(config.url);
  return ((maskJson([config.command, ...(Array.isArray(config.args) ? config.args : [])]) as unknown[]) ?? []).filter((part) => part !== undefined).map(String).join(" ");
}

function shownConfig(config: Json): Json {
  return typeof config.url === "string" ? { ...config, url: withoutSecrets(config.url) } : config;
}

function signInKind(config: Json): McpServer["sign_in"] {
  if (config.type === "claudeai-proxy") return "claudeai";
  if (config.type !== "http" && config.type !== "sse") return null;
  return Object.keys(object(config.headers)).some((name) => name.toLowerCase() === "authorization") ? null : "oauth";
}

function toolsOf(server: RawServer): McpTool[] {
  return (server.tools ?? []).map(({ name, annotations }) => ({ name, full_name: toolFullName(server.name, name), read_only: annotations?.readOnly === true, destructive: annotations?.destructive === true, open_world: annotations?.openWorld === true }));
}

const NOTHING = { error: null, tools: [], sign_in: null, signing: false, watching: false, sign_in_error: null, approval: null, path: null, config: null };

function blocked(known: Known, { name, config }: Pick<RawServer, "name" | "config">): boolean {
  return isDenied(known.denied, name, object(config)) || (!config && known.configured.some((each) => each.name === name && each.denied));
}

export function mergeServers(live: RawServer[] | null, known: Known, problems: string[]): McpServer[] {
  const out: McpServer[] = [];
  for (const server of live ?? []) {
    const config = object(server.config);
    const scope = server.source === "plugin" ? "plugin" : (server.scope ?? null);
    const denied = blocked(known, server);
    const saved = known.configured.find((each) => each.name === server.name && each.source === scope);
    out.push({
      ...NOTHING,
      name: server.name,
      status: denied ? "blocked" : server.status,
      usable: !denied,
      error: server.error ? withoutSecrets(server.error) : null,
      scope,
      path: saved?.path ?? null,
      target: targetOf(config),
      config: saved ? shownConfig(saved.config) : null,
      tools: toolsOf(server),
      approval: saved?.approval ?? null,
      sign_in: signInKind(config),
    });
  }
  const names = new Set(out.map(({ name }) => name));
  for (const { name, source, path, config, disabled_here, denied, approval } of known.configured) {
    if (names.has(name)) continue;
    if (source === "plugin" && live !== null && !denied) continue;
    names.add(name);
    const problem = problems.find((text) => text.includes(`"${name}"`)) ?? null;
    const status: McpStatus = denied ? "blocked" : problem ? "unknown" : approval === "rejected" ? "rejected" : live !== null && approval === "pending" ? "unapproved" : disabled_here ? "disabled" : "unknown";
    out.push({ ...NOTHING, name, status, usable: live === null && (status === "unknown" || status === "disabled"), error: problem, scope: source, path, target: targetOf(config), config: shownConfig(config), approval });
  }
  for (const { serverName } of known.denied) {
    if (typeof serverName !== "string" || names.has(serverName)) continue;
    names.add(serverName);
    out.push({ ...NOTHING, name: serverName, status: "blocked", usable: false, scope: serverName.startsWith(CONNECTOR_PREFIX) ? "claudeai" : serverName.startsWith("plugin:") ? "plugin" : null, target: "" });
  }
  return out;
}

async function readKnown(link: Link): Promise<Known> {
  const file = link.env.CLAUDE_CONFIG_DIR ? join(link.env.CLAUDE_CONFIG_DIR, ".claude.json") : join(homedir(), ".claude.json");
  const [claudeJson, settings, plugins] = await Promise.all([readJson(file), Promise.all(SCOPES.map((scope) => readSettings(scope, link.cwd))) as Promise<ClaudeSettingsFile[]>, scanPluginServers(link.cwd)]);
  return {
    configured: await scanMcp(link.cwd, claudeJson ?? {}, settings, plugins, file),
    denied: deniedRules(settings),
    file,
  };
}

async function readLive(control: Control): Promise<{ servers: RawServer[]; problems: string[] }> {
  const { mcpServers, configErrors } = (await control("getMcpStatus", [{ withConfigErrors: true }])) as { mcpServers: RawServer[]; configErrors?: string[] };
  return { servers: mcpServers, problems: (configErrors ?? []).map(withoutSecrets) };
}

function controlOf(probe: Probe): Control {
  return async (op, args) => {
    const method = (probe.q as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[op]!;
    return await method.apply(probe.q, args);
  };
}

export function mcpMethods(port: SettingsPort): Record<string, MethodHandler> {
  const signIns = new Map<string, SignIn>();
  const homeOf = (env: Record<string, string>) => env.CLAUDE_CONFIG_DIR ?? "";

  const linkOf = (params: Json, allowProbe: boolean): Link => {
    const paneId = optStr(params, "pane_id");
    if (paneId) {
      const session = port.sessions().find((each) => each.paneId === paneId);
      if (!session) throw port.ended(paneId) ? new ApiFailure("mcp_session_ended", tr("mcp.session_ended")) : new ApiFailure("mcp_no_session", tr("mcp.no_session"));
      return { ...session, key: paneId, source: "pane", others: [], control: session.control };
    }
    const cwd = reqStr(params, "cwd");
    if (!isAbsolute(cwd)) throw new ApiFailure("invalid_request", "cwd must be an absolute path");
    const asked = optStr(params, "profile");
    const here = port.sessions().filter((session) => session.cwd === cwd);
    const profile = asked ? profileNamed(asked) : (here[0]?.profile ?? null);
    const [first, ...rest] = here.filter((session) => session.profile === profile);
    if (first) return { ...first, key: first.paneId, source: "pane", others: rest.map(({ control }) => control), control: first.control };
    const key = `${cwd}\0${profile ?? ""}`;
    const probe = allowProbe ? openProbe(cwd, profile, port.claudeExecutable()) : heldProbe(cwd, profile);
    if (probe) return { key, source: "probe", cwd, profile, env: probe.env, others: [], control: controlOf(probe) };
    return { key, source: null, cwd, profile, env: profileEnv(probeEnv(), profile), others: [], control: null };
  };

  const list = async (link: Link): Promise<McpList> => {
    const started = new Map([...signIns].map(([key, signIn]) => [key, { ...signIn }]));
    const [known, live] = await Promise.all([readKnown(link), link.control ? readLive(link.control) : null]);
    const problems = live?.problems ?? [];
    const servers = mergeServers(live?.servers ?? null, known, problems).map((server) => {
      const key = `${link.key}\0${server.name}`;
      const signIn = started.get(key) ?? signIns.get(key);
      if (signIn?.cancelled) return { ...server, watching: true };
      return signIn && (signIn.waiting || server.status !== "connected") ? { ...server, signing: signIn.waiting, sign_in_error: signIn.error } : server;
    });
    return { type: "mcp_list", source: link.source, profile: link.profile, servers, problems: problems.filter((text) => !servers.some(({ error }) => error === text)), claude_json: known.file };
  };

  const find = async (link: Link, name: string): Promise<{ server: RawServer; known: Known }> => {
    const [known, { servers }] = await Promise.all([readKnown(link), readLive(link.control!)]);
    const server = servers.find((each) => each.name === name);
    if (blocked(known, server ?? { name })) throw new ApiFailure("mcp_blocked", tr("mcp.is_blocked", { name }));
    if (!server) throw new ApiFailure("mcp_not_found", tr("mcp.not_found", { name }));
    return { server, known };
  };

  const allOf = async (link: Link, wanted: (server: RawServer) => boolean): Promise<string[]> => {
    const [known, { servers }] = await Promise.all([readKnown(link), readLive(link.control!)]);
    return servers.filter((server) => wanted(server) && !blocked(known, server)).map(({ name }) => name);
  };

  const statusOf = async (control: Control, name: string): Promise<RawServer | undefined> => (await readLive(control)).servers.find((each) => each.name === name);

  const change = async (link: Link, op: "toggleMcpServer" | "reconnectMcpServer", names: string[], args: unknown[]) => {
    await Promise.all(
      names.flatMap((name) =>
        [link.control!, ...link.others].map((control) =>
          control(op, [name, ...args]).catch((error: unknown) => {
            if (!/^Server status: /.test((error as Error).message)) console.error(`mcp ${name}: ${messageOf(error)}`);
          }),
        ),
      ),
    );
    return (await readLive(link.control!)).servers.filter(({ name }) => names.includes(name));
  };

  const carryOver = async (link: Link, { name, config }: RawServer, from: McpStatus[]) => {
    const url = object(config).url;
    await Promise.all(
      port
        .sessions()
        .filter((session) => session.paneId !== link.key && homeOf(session.env) === homeOf(link.env))
        .map(async ({ paneId, control }) => {
          for (let tries = CARRY_TRIES; tries > 0; tries -= 1) {
            try {
              const server = await statusOf(control, name);
              if (server && object(server.config).url === url && from.includes(server.status)) await control("reconnectMcpServer", [name]);
              return;
            } catch (error) {
              if (/^Server status: /.test((error as Error).message)) return;
              if (tries === 1) console.error(`agent ${paneId}: mcp ${name}: ${messageOf(error)}`);
              else await sleep(CARRY_MS);
            }
          }
        }),
    );
  };

  const flowOf = (control: Control, name: string): Promise<"open" | "ended" | "failed"> =>
    control("mcpSubmitOAuthCallbackUrl", [name, ""]).then(
      () => "open",
      (error: unknown) => (!/no active oauth flow/i.test((error as Error).message) ? "open" : (error as { errorCode?: string }).errorCode === "mcp_sign_in_failed" ? "failed" : "ended"),
    );

  const watch = async (link: Link, server: RawServer, signIn: SignIn) => {
    const { name } = server;
    const control = link.control!;
    const connector = object(server.config).type === "claudeai-proxy";
    const key = `${link.key}\0${name}`;
    const current = () => signIns.get(key) === signIn;
    const connected = async () => (await statusOf(control, name))?.status === "connected";
    const retry = () => control("reconnectMcpServer", [name]).catch(() => undefined);
    let signedIn = false;
    try {
      for (const end = Date.now() + SIGN_IN_MS; Date.now() < end && !signedIn; ) {
        await sleep(connector ? CONNECTOR_LOOK_MS : LOOK_MS);
        if (!current()) return;
        if (link.source === "probe") heldProbe(link.cwd, link.profile);
        if (connector) {
          await retry();
          signedIn = await connected();
          continue;
        }
        const flow = await flowOf(control, name);
        if (flow === "open") {
          signedIn = server.status !== "connected" && (await connected());
          continue;
        }
        for (let tries = flow === "failed" || signIn.error ? 1 : SETTLE_TRIES; tries > 0 && !signedIn && current(); tries -= 1) {
          await sleep(SETTLE_MS);
          if (server.status === "connected" || !(await connected())) await retry();
          signedIn = await connected();
        }
        break;
      }
    } catch (error) {
      console.error(`mcp ${name}: ${messageOf(error)}`);
    }
    if (signedIn) await carryOver(link, server, ["needs-auth", "failed"]);
    if (!current()) return;
    if (signedIn || signIn.cancelled) signIns.delete(key);
    else Object.assign(signIn, { waiting: false, error: signIn.error ?? tr("mcp.sign_in_not_finished") });
  };

  const guarded =
    (run: (params: Json) => Promise<ResponseResult>): MethodHandler =>
    async (params) => {
      try {
        return await run(params);
      } catch (error) {
        throw error instanceof ApiFailure ? error : new ApiFailure("mcp_failed", messageOf(error));
      }
    };

  return {
    [MCP_METHODS.list]: guarded(async (params) => ({ ...(await list(linkOf(params, optBool(params, "probe")))) })),
    [MCP_METHODS.reconnect]: guarded(async (params) => {
      const link = linkOf(params, true);
      const name = optStr(params, "name");
      if (name) {
        await find(link, name);
        signIns.delete(`${link.key}\0${name}`);
        const [server] = await change(link, "reconnectMcpServer", [name], []);
        return { type: "mcp_changed", changed: 1, failed: [], status: server?.status ?? null, error: server?.error ? withoutSecrets(server.error) : null };
      }
      const names = await allOf(link, ({ status }) => status === "failed" || status === "needs-auth");
      const after = await change(link, "reconnectMcpServer", names, []);
      const failed = after.filter(({ status }) => status === "failed" || status === "needs-auth").map((server) => server.name);
      return { type: "mcp_changed", changed: names.length - failed.length, failed };
    }),
    [MCP_METHODS.toggle]: guarded(async (params) => {
      const enabled = params.enabled;
      if (typeof enabled !== "boolean") throw new ApiFailure("invalid_request", "enabled must be a boolean");
      const link = linkOf(params, true);
      const name = optStr(params, "name");
      if (name) await find(link, name);
      const names = name ? [name] : await allOf(link, ({ status }) => (status === "disabled") === enabled);
      for (const each of names) signIns.delete(`${link.key}\0${each}`);
      const after = await change(link, "toggleMcpServer", names, [enabled]);
      const failed = after.filter(({ status }) => (status === "disabled") === enabled).map((server) => server.name);
      if (name && failed.length > 0) throw new ApiFailure("mcp_failed", tr(enabled ? "mcp.couldnt_turn_on" : "mcp.couldnt_turn_off", { name }));
      return { type: "mcp_changed", changed: names.length - failed.length, failed };
    }),
    [MCP_METHODS.signIn]: guarded(async (params) => {
      const link = linkOf(params, true);
      const name = reqStr(params, "name");
      const { server, known } = await find(link, name);
      const config = object(server.config);
      const kind = signInKind(config);
      if (!kind) throw new ApiFailure("mcp_no_sign_in", tr("mcp.no_sign_in", { name }));
      const signIn: SignIn = { waiting: true, cancelled: false, error: null };
      const key = `${link.key}\0${name}`;
      if (kind === "claudeai") {
        if (server.status === "connected") throw new ApiFailure("mcp_signed_in", tr("mcp.already_signed_in", { name }));
        signIns.set(key, signIn);
        void watch(link, server, signIn);
        const id = String(config.id).replace(/^mcprs/, "mcpsrv");
        return { type: "mcp_sign_in", url: claudeProfiles()?.connectorPage?.(id, link.profile) ?? CONNECTORS };
      }
      signIns.delete(key);
      const started = (await link.control!("mcpAuthenticate", [name])) as { authUrl?: string; requiresUserAction?: boolean; error?: string } | undefined;
      if (started?.error) throw new Error(started.error);
      const url = started?.authUrl ? safeMcpPage(started.authUrl) : null;
      if (started?.authUrl && !url) throw new ApiFailure("mcp_unsafe_page", tr("mcp.unsafe_page", { name }));
      signIns.set(key, signIn);
      void watch(link, server, signIn);
      return { type: "mcp_sign_in", url };
    }),
    [MCP_METHODS.finishSignIn]: guarded(async (params) => {
      const link = linkOf(params, true);
      const name = reqStr(params, "name");
      const signIn = signIns.get(`${link.key}\0${name}`);
      if (!signIn?.waiting) throw new ApiFailure("mcp_no_sign_in", tr("mcp.start_sign_in_again"));
      const address = reqStr(params, "address").trim();
      let given: URL | null = null;
      try {
        given = new URL(address);
      } catch {
        given = null;
      }
      if (!given?.searchParams.has("state") || !(given.searchParams.has("code") || given.searchParams.has("error"))) throw new ApiFailure("mcp_wrong_address", tr("mcp.paste_whole_address"));
      try {
        const result = (await link.control!("mcpSubmitOAuthCallbackUrl", [name, address])) as { error?: string } | undefined;
        if (result?.error) throw new Error(result.error);
      } catch (error) {
        if (/state mismatch|different sign-in/i.test((error as Error).message)) throw new ApiFailure("mcp_wrong_address", tr("mcp.address_from_another_sign_in"));
        signIn.error = tr("mcp.sign_in_failed", { error: messageOf(error) });
      }
      return { type: "ok" };
    }),
    [MCP_METHODS.cancelSignIn]: guarded(async (params) => {
      const link = linkOf(params, false);
      const name = reqStr(params, "name");
      const key = `${link.key}\0${name}`;
      const signIn = signIns.get(key);
      const server = signIn && link.control ? await statusOf(link.control, name) : undefined;
      if (signIn && server && signInKind(object(server.config)) === "oauth") Object.assign(signIn, { waiting: false, cancelled: true });
      else signIns.delete(key);
      return { type: "ok" };
    }),
    [MCP_METHODS.signOut]: guarded(async (params) => {
      const link = linkOf(params, true);
      const name = reqStr(params, "name");
      const { server } = await find(link, name);
      const kind = signInKind(object(server.config));
      if (!kind) throw new ApiFailure("mcp_no_sign_in", tr("mcp.no_sign_in", { name }));
      if (kind === "claudeai") return { type: "mcp_signed_out", url: CONNECTORS };
      signIns.delete(`${link.key}\0${name}`);
      const result = (await link.control!("mcpClearAuth", [name])) as { error?: string } | undefined;
      if (result?.error) throw new Error(result.error);
      void carryOver(link, server, ["connected"]);
      return { type: "mcp_signed_out", url: null };
    }),
  };
}
