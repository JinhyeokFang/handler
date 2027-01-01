import { request } from "node:http";
import type { NamedServer } from "./made-reading.js";

const WAIT_MS = 3_000;
const MOST_BYTES = 1_000_000;

export function namedServers(port: number): Promise<NamedServer[]> {
  return new Promise((resolve) => {
    const asked = request({ host: "localhost", port, headers: { host: "localhost", accept: "application/json" }, timeout: WAIT_MS }, (answer) => {
      let body = "";
      answer.setEncoding("utf8");
      answer.on("data", (part: string) => {
        body += part;
        if (body.length > MOST_BYTES) asked.destroy();
      });
      answer.on("error", () => resolve([]));
      answer.on("end", () => resolve(listed(body)));
    });
    asked.on("timeout", () => asked.destroy());
    asked.on("error", () => resolve([]));
    asked.on("close", () => resolve([]));
    asked.end();
  });
}

function listed(body: string): NamedServer[] {
  try {
    const { running } = JSON.parse(body) as { running?: unknown };
    if (!Array.isArray(running)) return [];
    return (running as Partial<NamedServer>[]).flatMap(({ port, hosts }) => (typeof port === "number" && Array.isArray(hosts) ? [{ port, hosts: hosts.filter((host) => typeof host === "string") }] : []));
  } catch {
    return [];
  }
}
