import { bridge } from "./bridge.js";

export function homeFolder(): string {
  return bridge.home;
}

export function shortenHome(path: string): string {
  const home = homeFolder();
  if (/^\/[^/]+:\//.test(path)) return path.slice(1);
  if (path === home) return "~";
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}
