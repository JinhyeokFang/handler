const WINDOWS_PATH = /^(?:[a-z]:|\\\\)/i;

let home = "";

export function setHome(folder: string): void {
  home = folder;
}

export function withinFolder(path: string, folder: string): string | null {
  const windows = WINDOWS_PATH.test(folder);
  const bare = folder.replace(windows ? /[\\/]+$/ : /\/+$/, "");
  const rest = path.slice(bare.length);
  return path.startsWith(bare) && (windows ? /^[\\/]/ : /^\//).test(rest) ? rest.slice(1) : null;
}

export function lastPart(path: string): string {
  return path.split(WINDOWS_PATH.test(path) ? /[\\/]/ : "/").pop()!;
}

export function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || WINDOWS_PATH.test(path);
}

export function folderOf(path: string): string {
  return path.replace(WINDOWS_PATH.test(path) || /^~\\/.test(path) ? /[\\/][^\\/]*$/ : /\/[^/]*$/, "");
}

export function nameOf(path: string): string {
  return lastPart(path.replace(WINDOWS_PATH.test(path) ? /[\\/]+$/ : /\/+$/, "")) || "/";
}

export function pathIn(folder: string, rest: string): string {
  return `${folder.replace(WINDOWS_PATH.test(folder) ? /[\\/]+$/ : /\/+$/, "")}/${rest}`;
}

export function fileUrl(path: string): string {
  const parts = (WINDOWS_PATH.test(path) ? `/${path.replaceAll("\\", "/").replace(/^\/\//, "")}` : path).split("/");
  return `file://${parts.map((part) => (/^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part))).join("/")}`;
}

export function shortenHome(path: string): string {
  if (!home || path === home) return home ? "~" : path;
  const rest = withinFolder(path, home);
  return rest === null ? path : `~${path.slice(-rest.length - 1)}`;
}
