import { randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { all, get, getKey, run, setKey } from "./db.ts";
import { whyNot } from "./plain-error.ts";

// Connectors are MCP servers: the standard way apps (mail, calendars, chat, trackers...) expose tools.
// The MCP client runs here, in the app, for every model provider, so each call passes an approval card.
// Only the user adds connectors. A "command" connector is a program started on this Mac with the user's
// own privileges, outside the Bots' sandbox; a "remote" one is a URL this app connects to.

export type ConnectorRow = {
  id: string; name: string; description: string; kind: "remote" | "command";
  url: string | null; command: string | null; args: string; created: number;
};
type Secrets = {
  headers?: Record<string, string>; env?: Record<string, string>;
  clientId?: string; clientSecret?: string;
  oauthClient?: any; oauthTokens?: any;
};

export const REDIRECT_PATH = "/oauth/callback";
let redirectUrl = "";
export function setRedirectBase(origin: string) { redirectUrl = origin + REDIRECT_PATH; }

const secretsOf = (id: string): Secrets => {
  try { return JSON.parse(getKey(`connector:${id}`) ?? "{}"); } catch { return {}; }
};
const saveSecrets = (id: string, patch: Partial<Secrets>) => setKey(`connector:${id}`, JSON.stringify({ ...secretsOf(id), ...patch }));
export function storeSecrets(id: string, s: Secrets) { setKey(`connector:${id}`, JSON.stringify(s)); }

/** Remove any stored secret value from text before the model or the UI sees it. */
export function scrub(id: string, text: string): string {
  const s = secretsOf(id);
  const values = [
    ...Object.values(s.headers ?? {}), ...Object.values(s.env ?? {}), s.clientSecret,
    s.oauthTokens?.access_token, s.oauthTokens?.refresh_token, s.oauthClient?.client_secret,
  ].filter((v): v is string => typeof v === "string" && v.length >= 6);
  for (const v of values) {
    text = text.split(v).join("[secret]");
    const bare = v.replace(/^Bearer\s+/i, "");
    if (bare.length >= 6) text = text.split(bare).join("[secret]");
  }
  return text;
}

// --- OAuth (remote connectors that ask for sign-in) ----------------------------------------
// The user opens the sign-in page themselves. The callback is a plain GET any website could trigger,
// so it only counts with the single-use `state` issued for that connector; the PKCE verifier stays here.

const pendingStates = new Map<string, string>(); // state -> connector id
const verifiers = new Map<string, string>();
const authUrls = new Map<string, string>();

function oauthProvider(id: string): OAuthClientProvider {
  return {
    get redirectUrl() { return redirectUrl; },
    get clientMetadata() {
      return {
        client_name: "KodeBots", redirect_uris: [redirectUrl],
        grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
        token_endpoint_auth_method: "none",
      };
    },
    state() {
      const state = randomBytes(24).toString("hex");
      for (const [s, c] of pendingStates) if (c === id) pendingStates.delete(s);
      pendingStates.set(state, id);
      return state;
    },
    clientInformation() {
      const s = secretsOf(id);
      // A client id the user pasted wins: some services do not let apps register themselves.
      if (s.clientId) return { client_id: s.clientId, ...(s.clientSecret ? { client_secret: s.clientSecret } : {}) };
      return s.oauthClient;
    },
    saveClientInformation(info) { saveSecrets(id, { oauthClient: info }); },
    tokens() { return secretsOf(id).oauthTokens; },
    saveTokens(tokens) { saveSecrets(id, { oauthTokens: tokens }); },
    redirectToAuthorization(url) {
      const news = !authUrls.has(id);
      authUrls.set(id, url.toString());
      // A sign-in can run out in the middle of a Bot's work: open windows hear it at once and offer to sign in.
      if (news) signInNeeded();
    },
    saveCodeVerifier(v) { verifiers.set(id, v); },
    // The service said that what is kept here no longer counts: a sign-in that ran out, or an app it has forgotten.
    // Dropping it is what makes the next step a new sign-in; kept, the app would be refused the same way for good.
    // A client ID the user pasted stays.
    invalidateCredentials(scope) {
      if (scope === "all" || scope === "tokens") saveSecrets(id, { oauthTokens: undefined });
      if (scope === "all" || scope === "client") saveSecrets(id, { oauthClient: undefined });
      if (scope === "all" || scope === "verifier") verifiers.delete(id);
    },
    codeVerifier() {
      const v = verifiers.get(id);
      if (!v) throw new Error("sign-in was not started from this app");
      return v;
    },
  };
}

function remoteTransport(c: ConnectorRow) {
  const headers = secretsOf(c.id).headers ?? {};
  const hasAuthHeader = Object.keys(headers).some((h) => h.toLowerCase() === "authorization");
  return new StreamableHTTPClientTransport(new URL(c.url!), {
    requestInit: { headers },
    // With a fixed token there is nothing to sign in to; otherwise let the server ask for OAuth.
    authProvider: hasAuthHeader ? undefined : oauthProvider(c.id),
  });
}

/** Finish a sign-in from the OAuth callback. Returns the connector's name. */
export async function finishOAuth(state: string, code: string): Promise<string> {
  const id = pendingStates.get(state);
  if (!id) throw new Error("This sign-in link is not valid any more. Start again from Connect apps.");
  pendingStates.delete(state);
  const c = get<ConnectorRow>("SELECT * FROM connectors WHERE id = ?", id);
  if (!c) throw new Error("That connector was removed.");
  await remoteTransport(c).finishAuth(code);
  verifiers.delete(id); authUrls.delete(id);
  await disconnect(id);
  return c.name;
}

// --- Connections ---------------------------------------------------------------------------

type Live = { client: Client; close: () => Promise<void> };
const live = new Map<string, Live>();
const connecting = new Map<string, Promise<Live>>();
const lastError = new Map<string, string>();

export class NeedsSignIn extends Error {}

let signInNeeded = () => {};
/** Who to tell when an app starts asking for a sign-in (set at the door, in index.ts). */
export const onSignInNeeded = (f: () => void) => { signInNeeded = f; };

// Turns a failure into what the user (or the model) should hear. A service may ask for sign-in at any
// point, not only on connect: some accept the first request and refuse the next.
function explain(c: ConnectorRow, e: unknown, doing: string): Error {
  const message = (e instanceof Error ? e.message || (e.name !== "Error" ? e.name : "") : String(e)) || "it gave no reason";
  if (e instanceof UnauthorizedError || authUrls.has(c.id)) {
    return new NeedsSignIn(`"${c.name}" needs the user to sign in. In this chat they now see a "Sign in" button above the message box (it is also under Connect apps). Ask them to press it and then tell you to go on; do not try again before that.`);
  }
  if (/dynamic client registration|registration_endpoint/i.test(message)) {
    return new Error(`"${c.name}" needs a client ID before anyone can sign in. Remove this connector and add it again with the client ID and secret from the service, under "Sign-in (OAuth) options".`);
  }
  // An address that answers with a web page is a website, or a server in trouble: its page is not something to read out.
  const page = /<(!doctype|html|head|body)\b/i.test(message), status = (e as { code?: unknown })?.code;
  const why = whyNot(e) ?? (page ? `that address answers with a web page, not as an app${typeof status === "number" && status > 0 ? ` (error ${status})` : ""}. Check the address` : message);
  return new Error(scrub(c.id, `${doing} "${c.name}": ${why}`));
}
async function failed(c: ConnectorRow, e: unknown, doing: string): Promise<never> {
  const err = explain(c, e, doing);
  if (err instanceof NeedsSignIn) await disconnect(c.id);
  else lastError.set(c.id, err.message);
  throw err;
}

async function connect(c: ConnectorRow): Promise<Live> {
  const existing = live.get(c.id);
  if (existing) return existing;
  let p = connecting.get(c.id);
  if (!p) {
    p = (async () => {
      const client = new Client({ name: "botclaw", version: "0.1.0" });
      const transport = c.kind === "command"
        // The SDK gives the child only a short list of ordinary variables (PATH, HOME, ...) plus what is
        // passed here: it does not inherit this app's environment.
        ? new StdioClientTransport({ command: c.command!, args: JSON.parse(c.args || "[]"), env: secretsOf(c.id).env ?? {}, stderr: "ignore" })
        : remoteTransport(c);
      try {
        authUrls.delete(c.id);
        await client.connect(transport, { timeout: 30_000 });
      } catch (e) {
        await transport.close().catch(() => {});
        throw explain(c, e, "Could not connect to");
      }
      const entry: Live = { client, close: () => client.close().catch(() => {}) };
      client.onclose = () => { if (live.get(c.id) === entry) live.delete(c.id); };
      live.set(c.id, entry);
      lastError.delete(c.id);
      return entry;
    })().catch((e) => {
      lastError.set(c.id, e instanceof NeedsSignIn ? "" : e.message);
      throw e;
    }).finally(() => connecting.delete(c.id));
    connecting.set(c.id, p);
  }
  return p;
}

export async function disconnect(id: string) {
  const entry = live.get(id);
  live.delete(id);
  if (entry) await entry.close();
}
export async function shutdownConnectors() { await Promise.all([...live.keys()].map(disconnect)); }

export function connectorStatus(id: string) {
  if (authUrls.has(id)) return { state: "needs-sign-in" as const, authUrl: authUrls.get(id) };
  if (live.has(id)) return { state: "connected" as const };
  if (lastError.get(id)) return { state: "error" as const, error: lastError.get(id) };
  return { state: "idle" as const };
}

/** `reads`: the app itself says that this one only reads. */
export type ConnectorTool = { name: string; description: string; inputSchema: unknown; reads: boolean };
export async function listTools(c: ConnectorRow, signal?: AbortSignal): Promise<ConnectorTool[]> {
  const { client } = await connect(c);
  const tools: ConnectorTool[] = [];
  let cursor: string | undefined;
  try {
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: 30_000, signal });
      for (const t of page.tools) tools.push({ name: t.name, description: t.description ?? "", inputSchema: t.inputSchema, reads: t.annotations?.readOnlyHint === true });
      cursor = page.nextCursor;
    } while (cursor && tools.length < 500);
  } catch (e) { return failed(c, e, "Could not list the tools of"); }
  lastError.delete(c.id);
  return tools;
}

/**
 * What an app itself says about one of its tools: true if it only reads, false if it changes things, and
 * undefined when it does not say (most do not). Used before a routine is allowed to call the tool on its own.
 */
export async function readsOnly(c: ConnectorRow, tool: string): Promise<boolean | undefined> {
  try {
    const { client } = await connect(c);
    let cursor: string | undefined, pages = 0;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: 30_000 });
      const found = page.tools.find((t) => t.name === tool);
      if (found) { const a = found.annotations; return a?.readOnlyHint === true ? true : a?.readOnlyHint === false || a?.destructiveHint === true ? false : undefined; }
      cursor = page.nextCursor;
    } while (cursor && ++pages < 20);
  } catch {}
  return undefined;
}

const MAX_RESULT = 50_000;
export async function callTool(c: ConnectorRow, tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<string> {
  const { client } = await connect(c);
  let res: any;
  try {
    res = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 120_000, signal });
  } catch (e) {
    // The caller gave up (Stop, or a read that took too long): that says nothing about the app's health.
    if (signal.aborted) throw new Error(`${c.name} did not answer in time.`);
    return failed(c, e, `${tool} failed on`);
  }
  const parts: string[] = [];
  for (const block of Array.isArray(res.content) ? res.content : []) {
    if (block.type === "text") parts.push(String(block.text));
    else if (block.type === "resource" && typeof block.resource?.text === "string") parts.push(block.resource.text);
    else parts.push(`[${block.type} content left out: only text is passed on]`);
  }
  if (!parts.length && res.structuredContent !== undefined) parts.push(JSON.stringify(res.structuredContent, null, 2));
  let text = scrub(c.id, parts.join("\n") || "(the tool returned nothing)");
  if (text.length > MAX_RESULT) text = text.slice(0, MAX_RESULT) + `\n[result cut at ${MAX_RESULT} characters]`;
  if (res.isError) throw new Error(text);
  return text;
}

// --- Which Bot may use which connector -----------------------------------------------------

export function connectorsFor(botId: string): ConnectorRow[] {
  return all<ConnectorRow>(
    "SELECT c.* FROM connectors c JOIN bot_connectors b ON b.connector_id = c.id WHERE b.bot_id = ? ORDER BY c.name", botId);
}

/** The Bots that may only read in this app. */
export const readersOf = (connector: string) => all<{ bot_id: string }>("SELECT bot_id FROM app_reads WHERE connector_id = ?", connector).map((b) => b.bot_id);
export const onlyReads = (botId: string, connector: string) => !!get("SELECT 1 FROM app_reads WHERE bot_id = ? AND connector_id = ?", botId, connector);
/** Why this Bot may not call this tool although it has the app, or "" when it may ask. Looked at before every call and before
 *  any approval, so no "Always allow", no Auto Review and no button on a Page gets round it. An app that does not say
 *  whether a tool only reads is taken at its worst. Throws when the app cannot be asked (signed out, not answering), so
 *  that is what is said, and not that the tool may change something. */
export async function refusal(botId: string, c: ConnectorRow, tool: string, signal?: AbortSignal): Promise<string> {
  if (!onlyReads(botId, c.id) || (await listTools(c, signal)).find((t) => t.name === tool)?.reads) return "";
  return `This Bot may only read in ${c.name}, and ${c.name} does not say that ${tool} only reads. Nothing was called. This is set in the Bot's Details, under Connected apps.`;
}

export async function removeConnector(id: string) {
  await disconnect(id);
  authUrls.delete(id); verifiers.delete(id); lastError.delete(id);
  run("DELETE FROM connectors WHERE id = ?", id);
  run("DELETE FROM bot_connectors WHERE connector_id = ?", id);
  run("DELETE FROM app_reads WHERE connector_id = ?", id);
  // Saved "always allow" answers belonged to this exact connector; they must not carry to a new one.
  run("DELETE FROM rules WHERE kind = 'connector' AND pattern LIKE ?", `${id}:%`);
  setKey(`connector:${id}`, "");
}
