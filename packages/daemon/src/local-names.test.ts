import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { namedServers } from "./local-names.js";

test("only the list of a name server is read, and any other answer counts as empty", async () => {
  let body = "";
  const server = createServer((_, answer) => answer.end(body));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  body = JSON.stringify({ running: [{ port: 5173, path: "/web", hosts: ["web.shop.localhost", null] }, { hosts: [] }, null].filter(Boolean) });
  assert.deepEqual(await namedServers(port), [{ port: 5173, hosts: ["web.shop.localhost"] }]);
  for (body of ["<html></html>", "{}", "null", "[]", JSON.stringify({ running: 3 }), "x".repeat(1_100_000)]) assert.deepEqual(await namedServers(port), []);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  assert.deepEqual(await namedServers(port), []);
});
