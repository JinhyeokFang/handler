import { realpath, stat } from "node:fs/promises";
import { extname, join, sep } from "node:path";

export const PLUGIN_SCHEME = "handler-plugin";

const TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".txt": "text/plain; charset=utf-8",
};

export interface PluginRoot {
  plugin_id: string;
  plugin_root: string;
  enabled: boolean;
}

export function byteRange(header: string | null, size: number): { start: number; end: number } | "bad" | null {
  const found = header && /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!found || (!found[1] && !found[2])) return null;
  const start = found[1] ? Number(found[1]) : Math.max(0, size - Number(found[2]));
  const end = found[1] && found[2] ? Math.min(size - 1, Number(found[2])) : size - 1;
  return start > end || start >= size ? "bad" : { start, end };
}

export async function pluginFile(url: string, plugins: PluginRoot[]): Promise<{ path: string; type: string } | null> {
  const { protocol, host, pathname } = new URL(url);
  if (protocol !== `${PLUGIN_SCHEME}:` || host !== "local") return null;
  const [id, , ...parts] = pathname.slice(1).split("/").map(decodeURIComponent);
  const plugin = plugins.find((row) => row.plugin_id === id && row.enabled);
  if (!plugin || parts.length === 0 || parts.some((part) => part === "" || part.startsWith(".") || /[/\\\0]/.test(part))) return null;
  const root = await realpath(plugin.plugin_root);
  const path = await realpath(join(root, ...parts)).catch(() => null);
  if (!path || !path.startsWith(root + sep) || !(await stat(path)).isFile()) return null;
  return { path, type: TYPES[extname(path).toLowerCase()] ?? "application/octet-stream" };
}
