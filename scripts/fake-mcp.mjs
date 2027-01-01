import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const TOOLS = [
  { name: "say_hello", description: "Says hello to the given name.", inputSchema: { type: "object", properties: { name: { type: "string" } } }, annotations: { readOnlyHint: true } },
  { name: "delete_note", description: "Deletes a note.", inputSchema: { type: "object", properties: {} }, annotations: { destructiveHint: true } },
];

function answer({ id, method, params }, name) {
  if (id === undefined) return null;
  const reply = (result) => ({ jsonrpc: "2.0", id, result });
  if (method === "initialize") return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name, version: "1.0.0" } });
  if (method === "tools/list") return reply({ tools: TOOLS });
  if (method === "tools/call") return reply({ content: [{ type: "text", text: `hello ${params.arguments?.name ?? ""}` }] });
  if (method === "ping") return reply({});
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `no method ${method}` } };
}

const bodyOf = async (request) => {
  let text = "";
  for await (const chunk of request) text += chunk;
  return text;
};

export async function startSilentServer() {
  const server = createServer(() => undefined);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, close: () => (server.closeAllConnections(), server.close()) };
}

export async function startFakeMcp({ name = "fake", port = 0 } = {}) {
  const codes = new Map();
  const seen = { revoked: [], calls: [], registered: 0, tokens: new Set(), codes: [] };
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url, `http://127.0.0.1:${server.address().port}`);
      const base = url.origin;
      const send = (status, body, headers = {}) => {
        response.writeHead(status, { "content-type": typeof body === "string" ? "text/html; charset=utf-8" : "application/json", ...headers });
        response.end(typeof body === "string" ? body : JSON.stringify(body));
      };
      if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return send(200, { resource: `${base}/mcp`, authorization_servers: [base] });
      if (url.pathname.startsWith("/.well-known/oauth-authorization-server"))
        return send(200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, revocation_endpoint: `${base}/revoke`, response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] });
      if (url.pathname === "/register") {
        seen.registered += 1;
        return send(201, { ...JSON.parse(await bodyOf(request)), client_id: randomUUID(), client_id_issued_at: Math.floor(Date.now() / 1000) });
      }
      if (url.pathname === "/authorize") {
        const code = randomUUID();
        seen.codes.push(code);
        codes.set(code, url.searchParams.get("code_challenge"));
        const back = new URL(url.searchParams.get("redirect_uri"));
        const refused = new URL(back);
        for (const target of [back, refused]) target.searchParams.set("state", url.searchParams.get("state") ?? "");
        back.searchParams.set("code", code);
        refused.searchParams.set("error", "access_denied");
        return send(200, `<!doctype html><title>${name}</title><h1>${name}</h1><p><a id="allow" href="${back.href.replaceAll("&", "&amp;")}">Allow</a></p><p><a id="refuse" href="${refused.href.replaceAll("&", "&amp;")}">Refuse</a></p>`);
      }
      if (url.pathname === "/token") {
        const form = new URLSearchParams(await bodyOf(request));
        if (form.get("grant_type") === "authorization_code") {
          const challenge = codes.get(form.get("code"));
          codes.delete(form.get("code"));
          if (!challenge || createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") !== challenge) return send(400, { error: "invalid_grant" });
        }
        const token = `fake-token-${randomUUID()}`;
        seen.tokens.add(token);
        return send(200, { access_token: token, refresh_token: `fake-refresh-${randomUUID()}`, token_type: "Bearer", expires_in: 3600 });
      }
      if (url.pathname === "/revoke") {
        const token = new URLSearchParams(await bodyOf(request)).get("token");
        seen.revoked.push(token);
        seen.tokens.delete(token);
        return send(200, {});
      }
      if (url.pathname !== "/mcp") return send(404, {});
      const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1];
      if (!seen.tokens.has(token)) return send(401, { error: "unauthorized" }, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` });
      if (request.method !== "POST") return send(405, {});
      const message = JSON.parse(await bodyOf(request));
      seen.calls.push(message.method);
      const reply = answer(message, name);
      if (reply) send(200, reply);
      else response.writeHead(202).end();
    })().catch((error) => {
      response.writeHead(500).end(String(error));
    });
  });
  await new Promise((done) => server.listen(port, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, seen, close: () => server.close() };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv[2] === "http") console.log((await startFakeMcp({ name: process.argv[3] })).url);
  else
    for await (const line of createInterface({ input: process.stdin })) {
      const reply = line.trim() ? answer(JSON.parse(line), process.argv[2] ?? "fake") : null;
      if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
    }
}
