import type { HandlerBridge } from "./bridge.js";

export interface FarPane {
  id: string;
  name(): string;
  home(): string | null;
  cwd(): string | null;
}

const PATH_KEY = /(?:^|_)(?:cwd|path|root|folder|dir|file|repo_key)$/;
const WEB = /^(?:https?|mailto):/i;

export function farPath(name: string, path: string, cwd: string | null = null, home: string | null = null): string {
  const mark = `/${name}:`;
  const bare = (folder: string | null) => (folder?.startsWith(`${mark}/`) ? folder.slice(mark.length) : folder?.startsWith("/") ? folder : null);
  if (path.startsWith(`${mark}/`)) return path;
  if (path === mark) return `${mark}/`;
  if (path.startsWith("/")) return `${mark}${path}`;
  const own = path === "~" || path.startsWith("~/");
  const base = (own ? null : bare(cwd)) ?? bare(home) ?? "/";
  return `${mark}${base.replace(/\/+$/, "")}/${own ? path.slice(2) : path}`;
}

function mapPaths(params: Record<string, unknown>, at: (path: string) => string): Record<string, unknown> {
  const walk = (value: unknown, key: string): unknown => {
    if (typeof value === "string") return PATH_KEY.test(key) && value.startsWith("/") ? at(value) : value;
    if (Array.isArray(value)) return value.map((each) => walk(each, key));
    if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([own, each]) => [own, walk(each, own)]));
    return value;
  };
  return walk(params, "") as Record<string, unknown>;
}

export function farBridge(bridge: HandlerBridge, far: FarPane): HandlerBridge {
  const names = new Set<string>();
  const at = (path: string) => {
    const now = far.name();
    names.add(now);
    const old = [...names].find((name) => name !== now && path.startsWith(`/${name}:/`));
    return farPath(now, old ? path.slice(old.length + 2) : path, far.cwd(), far.home());
  };
  const whole = (path: string) => (path.startsWith("/") ? at(path) : path);
  const cwdOf = (cwd: string | null) => (cwd === null ? null : at(cwd));
  const own = <T extends { pane_id: string | null; pane_cwd: string | null }>(active: T): T => ({ ...active, pane_id: active.pane_id ?? far.id, pane_cwd: cwdOf(active.pane_cwd) });
  const openPath: HandlerBridge["openPath"] = (path, line, column) => bridge.openPath(at(path), line, column);
  at("/");
  return {
    ...bridge,
    get home() {
      return at(far.home() ?? "/");
    },
    request: (method, params = {}) => bridge.request(method, { ...mapPaths(params, at), for_pane_id: far.id }),
    notify: (method, params) => bridge.notify(method, mapPaths(params, at)),
    runShell: (command, active) => bridge.runShell(command, own(active)),
    runStatus: (command, timeout, active, input) => bridge.runStatus(command, timeout, own(active), input),
    gitInfo: (cwd) => bridge.gitInfo(at(cwd)),
    resolvePaths: (paths, cwd) => bridge.resolvePaths(paths.map(whole), cwdOf(cwd) ?? at("/")),
    findFiles: (paths, cwd) => bridge.findFiles(paths.map(whole), cwdOf(cwd) ?? at("/")),
    openPath,
    openExternal: (url) => {
      if (WEB.test(url)) return bridge.openExternal(url);
      if (/^file:/i.test(url) && URL.canParse(url)) void openPath(decodeURIComponent(new URL(url).pathname), null, null);
    },
    readFileData: (path) => bridge.readFileData(at(path)),
    readSheet: (path, sheet) => bridge.readSheet(at(path), sheet),
    pickFiles: async () => bridge.sendFiles(far.id, await bridge.pickFiles()),
    stageDrop: async (files) => bridge.sendFiles(far.id, await bridge.stageDrop(files)),
  };
}
