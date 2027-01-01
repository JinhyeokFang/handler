import { configDir } from "@handler/shared";
import { protocol } from "electron";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PLUGIN_SCHEME, pluginFile, type PluginRoot } from "./plugin-path.js";

const PARTS_URL = `${PLUGIN_SCHEME}://local/app.js`;

export function allowPluginScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: PLUGIN_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
}

async function installed(): Promise<PluginRoot[]> {
  return JSON.parse(await readFile(join(configDir(), "plugins.json"), "utf8")) as PluginRoot[];
}

export function servePluginFiles(): void {
  protocol.handle(PLUGIN_SCHEME, async (request) => {
    try {
      const own = request.url === PARTS_URL ? { path: join(import.meta.dirname, "plugin-app.js"), type: "text/javascript; charset=utf-8" } : null;
      const file = request.method === "GET" ? (own ?? (await pluginFile(request.url, await installed()))) : null;
      if (!file) return new Response("not found", { status: 404 });
      return new Response(new Uint8Array(await readFile(file.path)), { headers: { "Content-Type": file.type, "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
    } catch (error) {
      console.error(`plugin file ${request.url}`, error);
      return new Response("not found", { status: 404 });
    }
  });
}
