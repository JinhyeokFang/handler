export interface Place {
  id: string;
  name: string;
}

const TAGGED_ID = /^([0-9a-f]{8})~(.+)$/s;
const TAGGED_PATH = /^\/([^/]+):(?:\/|$)/;
const LOCAL_ID = /^w[1-9A-HJ-NP-TV-Z0]+(?::[tp][1-9A-HJ-NP-TV-Z0]+)?$/;
const ID_KEY = /(?:^|_)(?:(?:workspace|tab|pane|terminal|popup)_ids?|target_pane|repo_key)$/;
const PATH_KEY = /(?:^|_)(?:cwd|path|root|folder|dir|file)$/;
const SAID = new Set(["messages", "message", "content", "input"]);
const WRITTEN = new Set(["text", "data", "content", "prompt", "message", "base"]);

export function placeName(label: string, taken: Iterable<string> = []): string {
  const used = new Set(taken);
  const plain = label.trim().replace(/[/:\s]+/g, "-") || "machine";
  let name = plain;
  for (let count = 2; used.has(name); count += 1) name = `${plain}-${count}`;
  return name;
}

export function placeId(profileId: string): string {
  return profileId.slice(0, 8);
}

export function placeOfId(id: string): string | null {
  return TAGGED_ID.exec(id)?.[1] ?? null;
}

export function placeOfPath(path: string): string | null {
  return TAGGED_PATH.exec(path)?.[1] ?? null;
}

export function nameId(place: Place, id: string): string {
  return `${place.id}~${id}`;
}

export function namePath(place: Place, path: string): string {
  return `/${place.name}:${path}`;
}

export function ownPath(place: Place, path: string): string {
  const start = `/${place.name}:`;
  return path === start ? "/" : path.startsWith(`${start}/`) ? path.slice(start.length) : path;
}

export function nameAll<T>(place: Place, value: T, paths = true): T {
  const walk = (each: unknown, key: string, inEnv = false): unknown => {
    if (!paths && SAID.has(key)) return each;
    if (ID_KEY.test(key) && typeof each !== "string" && !Array.isArray(each)) return each === undefined ? undefined : null;
    if (typeof each === "string") {
      if (ID_KEY.test(key)) return each === "" ? null : nameId(place, each);
      if (inEnv && LOCAL_ID.test(each)) return nameId(place, each);
      if (inEnv && each.startsWith("/")) return namePath(place, each);
      return paths && PATH_KEY.test(key) && each.startsWith("/") ? namePath(place, each) : each;
    }
    if (Array.isArray(each)) return ID_KEY.test(key) ? each.filter((item) => typeof item === "string" && item !== "").map((item) => walk(item, key)) : each.map((item) => walk(item, key));
    if (typeof each === "object" && each !== null) return Object.fromEntries(Object.entries(each).map(([name, item]) => [name, walk(item, name, paths && key === "env")]));
    return each;
  };
  return walk(value, "") as T;
}

export function nameTop<T extends Record<string, unknown>>(place: Place, data: T): T {
  return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, typeof value === "string" ? nameAll(place, { [key]: value }, false)[key] : value])) as T;
}

export function ownAll<T>(place: Place, value: T): T {
  const id = `${place.id}~`;
  const walk = (each: unknown): unknown => {
    if (typeof each === "string") return each.startsWith(id) ? each.slice(id.length) : ownPath(place, each.replaceAll(`/${place.name}:/`, "/"));
    if (Array.isArray(each)) return each.map(walk);
    if (typeof each === "object" && each !== null) return Object.fromEntries(Object.entries(each).map(([name, item]) => [name, walk(item)]));
    return each;
  };
  return walk(value) as T;
}

export interface Mentions {
  ids: Set<string>;
  names: Set<string>;
  here: boolean;
  herePath: boolean;
}

export function placesIn(value: unknown): Mentions {
  const found: Mentions = { ids: new Set(), names: new Set(), here: false, herePath: false };
  const walk = (each: unknown, key: string): void => {
    if (typeof each === "string") {
      if (WRITTEN.has(key)) return;
      const id = placeOfId(each);
      const name = placeOfPath(each);
      if (id) found.ids.add(id);
      else if (name) found.names.add(name);
      else if (ID_KEY.test(key) && LOCAL_ID.test(each)) found.here = true;
      else if (PATH_KEY.test(key) && each.startsWith("/")) found.herePath = true;
    } else if (Array.isArray(each)) for (const item of each) walk(item, key);
    else if (typeof each === "object" && each !== null) for (const [name, item] of Object.entries(each)) walk(item, name);
  };
  walk(value, "");
  return found;
}
