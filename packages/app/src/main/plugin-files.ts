import { configDir } from "@handler/shared";
import { protocol } from "electron";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { ownThemeRoots } from "./themes.js";
import { byteRange, PLUGIN_SCHEME, pluginFile, type PluginRoot } from "./plugin-path.js";

const WHOLE_BYTES = 8_000_000;
const PARTS_URL = `${PLUGIN_SCHEME}://local/app.js`;

export function allowPluginScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: PLUGIN_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
}

async function installed(): Promise<PluginRoot[]> {
  const plugins = JSON.parse(await readFile(join(configDir(), "plugins.json"), "utf8").catch(() => "[]")) as PluginRoot[];
  return [...plugins, ...ownThemeRoots()];
}

export function servePluginFiles(): void {
  protocol.handle(PLUGIN_SCHEME, async (request) => {
    try {
      const own = request.url === PARTS_URL ? { path: join(import.meta.dirname, "plugin-app.js"), type: "text/javascript; charset=utf-8" } : null;
      const file = request.method === "GET" ? (own ?? (await pluginFile(request.url, await installed()))) : null;
      if (!file) return new Response("not found", { status: 404 });
      const headers = { "Content-Type": file.type, "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Accept-Ranges": "bytes" };
      const { size } = await stat(file.path);
      const range = byteRange(request.headers.get("Range"), size);
      if (range === "bad") return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
      if (!range && size <= WHOLE_BYTES) return new Response(new Uint8Array(await readFile(file.path)), { headers });
      const body = Readable.toWeb(createReadStream(file.path, range ?? {})) as unknown as ReadableStream;
      const length = range ? range.end - range.start + 1 : size;
      return new Response(body, { status: range ? 206 : 200, headers: { ...headers, "Content-Length": String(length), ...(range ? { "Content-Range": `bytes ${range.start}-${range.end}/${size}` } : {}) } });
    } catch (error) {
      console.error(`plugin file ${request.url}`, error);
      return new Response("not found", { status: 404 });
    }
  });
}
