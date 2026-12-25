import { createHash, randomBytes } from "node:crypto";
import http from "node:http";

/** A stand-in for a service with a hosted MCP server that lets an app register itself and then asks you to sign in,
 *  as Notion, Linear and Todoist describe theirs. "Signing in" is agreeing at once. Used by the checks. */
export async function signInStand(port = 0) {
  const said = { registered: 0, signedIn: 0, calls: [] as string[] };
  const codes = new Map<string, { challenge: string; redirect: string }>(), clients = new Map<string, string[]>(), tokens = new Set<string>();
  const server = http.createServer(async (req, res) => {
    const me = `http://127.0.0.1:${(server.address() as any).port}`, url = new URL(req.url!, me);
    let raw = ""; for await (const c of req) raw += c;
    const json = (status: number, body: unknown, headers = {}) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return json(200, { resource: `${me}/mcp`, authorization_servers: [me] });
    if (url.pathname === "/.well-known/oauth-authorization-server") return json(200, {
      issuer: me, authorization_endpoint: `${me}/authorize`, token_endpoint: `${me}/token`, registration_endpoint: `${me}/register`,
      response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"],
    });
    if (url.pathname === "/register") {
      const client_id = "c-" + randomBytes(6).toString("hex"), asked = JSON.parse(raw);
      clients.set(client_id, asked.redirect_uris); said.registered++;
      return json(201, { ...asked, client_id });
    }
    if (url.pathname === "/authorize") {
      const q = url.searchParams, redirect = q.get("redirect_uri")!;
      if (!clients.get(q.get("client_id") ?? "")?.includes(redirect) || q.get("code_challenge_method") !== "S256") return json(400, { error: "invalid_request" });
      const code = randomBytes(12).toString("hex");
      codes.set(code, { challenge: q.get("code_challenge")!, redirect }); said.signedIn++;
      return res.writeHead(302, { location: `${redirect}?${new URLSearchParams({ code, state: q.get("state") ?? "" })}` }).end();
    }
    if (url.pathname === "/token") {
      const f = new URLSearchParams(raw), held = codes.get(f.get("code") ?? "");
      codes.delete(f.get("code") ?? "");
      if (!held || held.redirect !== f.get("redirect_uri") || createHash("sha256").update(f.get("code_verifier") ?? "").digest("base64url") !== held.challenge) return json(400, { error: "invalid_grant" });
      const access_token = "t-" + randomBytes(12).toString("hex"); tokens.add(access_token);
      return json(200, { access_token, token_type: "Bearer", expires_in: 3600, refresh_token: "r-" + randomBytes(12).toString("hex") });
    }
    if (url.pathname !== "/mcp") return json(404, {});
    if (!tokens.has((req.headers.authorization ?? "").replace("Bearer ", ""))) return json(401, { error: "invalid_token" }, { "www-authenticate": `Bearer resource_metadata="${me}/.well-known/oauth-protected-resource"` });
    if (req.method !== "POST") return res.writeHead(405).end();
    const m = JSON.parse(raw); said.calls.push(m.method);
    if (m.id === undefined) return res.writeHead(202).end();
    const result = m.method === "initialize" ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "stand", version: "1" } }
      : m.method === "tools/list" ? { tools: [{ name: "search_pages", description: "Search your pages.", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }, { name: "write_page", description: "Write a page.", inputSchema: { type: "object" } }] }
      : m.method === "tools/call" ? { content: [{ type: "text", text: `${m.params.name} was called` }] } : {};
    return json(200, { jsonrpc: "2.0", id: m.id, result });
  });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  return { said, /** Every sign-in so far stops counting, as when one runs out. */ expire: () => tokens.clear(), url: `http://127.0.0.1:${(server.address() as any).port}/mcp`, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}
