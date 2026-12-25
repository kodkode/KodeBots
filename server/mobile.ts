import https from "node:https";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes, timingSafeEqual, X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import QRCode from "qrcode";
import { DATA_DIR, all, getSetting, run, setSetting, uid } from "./db.ts";
import { bus } from "./agent.ts";
import { PHONE_EVENTS, trimForPhone } from "./phone-policy.ts";
import { dropActivities, pushReady, setActivityAddress, setPushAddress, validActivityAddress, validPushAddress } from "./push.ts";

// Phone access. This is a second, separate door into the app, for a paired phone on the same network:
//  - off until the user switches it on in Settings;
//  - its own listener, so the main server keeps listening on this Mac only, with its checks unchanged;
//  - encrypted, with a certificate made on this Mac whose fingerprint the phone learns when pairing and
//    insists on afterwards;
//  - each phone gets its own token at pairing (only a hash is stored) and can be removed;
//  - it serves "/m/api/...", the same routes as the Mac's interface, but only the ones named in
//    phone-policy.ts. Keys, the vault, connector and channel setup, phone pairing, wiping the workspace
//    and anything that needs the Mac's screen are not among them, and never will be.
//
// Another Mac pairs the same way (its KodeBots app pastes the pairing text instead of scanning the code) and
// then opens this Mac's own interface through this door, with the same limits as a phone:
//  - the interface's files, "/api/..." (the same routes as "/m/api/...", so the interface works unchanged)
//    and "/api/events" are served here only to a paired device;
//  - a web view cannot add a header to every request (pictures, the live stream), so the token may also come
//    in the "kb_device" cookie. The Mac app sets that cookie itself, marked HttpOnly, Secure and SameSite=Strict,
//    so the page's own scripts never see the token. Because a cookie travels by itself, a request carrying
//    one is refused if it says it comes from any other page than this door's own.
//
// Away from home, an already paired phone reaches the same door through a Cloudflare tunnel
// (scripts/tunnel.sh). The tunnel's program runs on this Mac and hands requests to a third listener that
// only this Mac can connect to. That listener:
//  - exists only while phone access is on, a tunnel address is set up and "away from home" is on;
//  - answers only for the tunnel's own address, and only to a paired phone's token;
//  - never pairs a phone. Pairing needs the Mac's certificate, which a phone can only check at home.
// Cloudflare ends the encryption at its edge and starts it again to this Mac, so unlike at home, what
// passes through is readable to Cloudflare. That is what using a tunnel means.

const CERT = path.join(DATA_DIR, "phone-cert.pem");
const KEY = path.join(DATA_DIR, "phone-key.pem");
export const MOBILE_PORT = Number(process.env.PORT ?? 8787) + 10;
export const REMOTE_PORT = MOBILE_PORT + 1;   // this Mac only: where the tunnel hands requests over
// A development copy can keep its phone access to this Mac: a simulator needs no more, and nothing on the home network can knock.
const LOCAL_ONLY = process.env.BOTCLAW_DEV === "1" && process.env.BOTCLAW_PHONE_LOCAL === "1";
const doorAddress = () => (LOCAL_ONLY ? "127.0.0.1" : lanAddress());
const TUNNEL_READY = `http://127.0.0.1:${MOBILE_PORT + 2}/ready`; // the tunnel program's own "am I connected"

/** The tunnel's address ("bots.example.com"), written by scripts/tunnel.sh, or "" when none is set up. */
function remoteHost(): string {
  try {
    const host = fs.readFileSync(path.join(DATA_DIR, "tunnel", "hostname"), "utf8").trim().toLowerCase();
    return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host) ? host : "";
  } catch { return ""; }
}
const remoteWanted = () => getSetting("phone_access") === "1" && getSetting("phone_remote") === "1" && !!remoteHost();
/** Where a paired phone can reach this Mac from away ("https://..."), or "" when it cannot. */
export const remoteAddress = () => (remoteWanted() ? `https://${remoteHost()}` : "");

function ensureCert(): { cert: Buffer; key: Buffer; fingerprint: string } {
  if (!fs.existsSync(CERT) || !fs.existsSync(KEY)) {
    // A P-256 key written as a named curve, and a version 3 certificate marked for server use: the form
    // Apple's networking accepts. (Keys written with explicit curve parameters are refused by iOS.)
    const conf = path.join(DATA_DIR, "phone-cert.cnf");
    fs.writeFileSync(conf, [
      "[req]", "distinguished_name=dn", "x509_extensions=v3", "prompt=no",
      "[dn]", "CN=BotClaw on this Mac",
      "[v3]", "basicConstraints=critical,CA:FALSE", "keyUsage=critical,digitalSignature", "extendedKeyUsage=serverAuth", "subjectAltName=DNS:botclaw.local",
    ].join("\n"));
    try {
      execFileSync("/usr/bin/openssl", ["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", KEY], { stdio: "ignore" });
      fs.chmodSync(KEY, 0o600);
      execFileSync("/usr/bin/openssl", ["req", "-x509", "-new", "-key", KEY, "-sha256", "-days", "3650", "-config", conf, "-out", CERT], { stdio: "ignore" });
    } finally { fs.rmSync(conf, { force: true }); }
  }
  const cert = fs.readFileSync(CERT);
  return { cert, key: fs.readFileSync(KEY), fingerprint: createHash("sha256").update(new X509Certificate(cert).raw).digest("hex") };
}
const lanAddress = () => Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address ?? "";
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

// --- Pairing -------------------------------------------------------------------------------
let pairing: { code: string; until: number } | null = null;
const attempts: number[] = [];

export async function startPhonePairing() {
  const { fingerprint } = ensureCert();
  pairing = { code: randomBytes(5).toString("hex").toUpperCase(), until: Date.now() + 10 * 60_000 };
  const payload = { host: doorAddress(), port: MOBILE_PORT, fp: fingerprint, code: pairing.code };
  return { ...payload, qr: await QRCode.toString(JSON.stringify(payload), { type: "svg", margin: 1 }) };
}
export async function phoneStatus() {
  const enabled = getSetting("phone_access") === "1";
  // Whether the tunnel's program is up and connected to Cloudflare. It is a separate program (see
  // scripts/tunnel.sh), so this asks it; no answer means it is not running.
  let connected = false;
  if (remoteServer) {
    try { connected = (await fetch(TUNNEL_READY, { signal: AbortSignal.timeout(700) })).ok; } catch { /* not running */ }
  }
  return {
    enabled, listening: !!server, address: doorAddress(), port: MOBILE_PORT,
    fingerprint: enabled && fs.existsSync(CERT) ? ensureCert().fingerprint : "",
    // "notified" says whether a phone asked for notifications; its push address itself stays in the database.
    devices: all("SELECT id, name, kind, created, last_seen, push_token != '' AS notified FROM phone_devices ORDER BY created"),
    push: pushReady(),
    remote: { host: remoteHost(), enabled: getSetting("phone_remote") === "1", listening: !!remoteServer, connected },
  };
}
export function removeDevice(id: string) { run("DELETE FROM phone_devices WHERE id = ?", id); dropActivities(id); }

type Device = { id: string; name: string; kind: string };
const COOKIE = "kb_device";
/** The paired phone or Mac a request comes from, by its token, or null. `byCookie` says the token came in the cookie. */
function deviceFor(req: http.IncomingMessage): (Device & { byCookie: boolean }) | null {
  let token = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""), byCookie = false;
  if (!token) {
    const found = (req.headers.cookie ?? "").split(";").map((c) => c.trim()).find((c) => c.startsWith(COOKIE + "="));
    if (found) { token = decodeURIComponent(found.slice(COOKIE.length + 1)); byCookie = true; }
  }
  if (token.length < 20) return null;
  const want = Buffer.from(hash(token));
  for (const d of all<{ id: string; name: string; kind: string; token_hash: string }>("SELECT id, name, kind, token_hash FROM phone_devices")) {
    const have = Buffer.from(d.token_hash);
    if (have.length === want.length && timingSafeEqual(have, want)) { run("UPDATE phone_devices SET last_seen = ? WHERE id = ?", Date.now(), d.id); return { id: d.id, name: d.name, kind: d.kind, byCookie }; }
  }
  return null;
}

// Routines started by a webhook (hooks.ts), handed over by index.ts. Only the tunnel's listener serves them.
type Hooks = (req: http.IncomingMessage, res: http.ServerResponse, id: string) => Promise<unknown>;
let hooks: Hooks | null = null;
export function attachHooks(serve: Hooks) { hooks = serve; }

// Pages shared by link (share.ts), handed over by index.ts. Only the tunnel's listener serves them.
type Shared = (req: http.IncomingMessage, res: http.ServerResponse, token: string) => void;
let shared: Shared | null = null;
export function attachShared(serve: Shared) { shared = serve; }

// The interface's own files, handed over by index.ts like the routes are. Served only to a paired device.
type Files = (req: http.IncomingMessage, res: http.ServerResponse, pathname: string) => void;
let files: Files | null = null;
export function attachInterface(serve: Files) { files = serve; }

/** The live stream: only the kinds of event a phone shows, with chat items cut the same way as when it asks for a chat. */
function stream(req: http.IncomingMessage, res: http.ServerResponse) {
  // "no-transform" and the accel header keep anything in between from holding the stream back to compress or batch it.
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" });
  res.write(": connected\n\n");
  const onEvent = (e: any) => {
    // The phone looks at its lists again on "read". An app from before "setup" does so too, told in the word it knows.
    if (e.type === "setup" || e.type === "connectors") e = { botId: "*", type: "read" };
    if (!PHONE_EVENTS.has(e.type)) return;
    res.write(`data: ${JSON.stringify(e.type === "item" && e.item ? { ...e, item: trimForPhone(e.item) } : e)}\n\n`);
  };
  const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
  bus.on("event", onEvent);
  req.on("close", () => { bus.off("event", onEvent); clearInterval(ping); });
}

// --- What a phone can see and do -----------------------------------------------------------
// The routes themselves are in api.ts. index.ts hands the phone's part of them over at startup, which keeps
// this file free of the app's inner workings.
type PhoneApi = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, device: Device) => Promise<void>;
let phoneApi: PhoneApi | null = null;
export function attachPhoneApi(api: PhoneApi) { phoneApi = api; }

async function readJson(req: http.IncomingMessage): Promise<any> {
  let raw = "";
  for await (const c of req) { raw += c; if (raw.length > 200_000) throw new Error("too large"); }
  return raw ? JSON.parse(raw) : {};
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse, away = false) {
  const url = new URL(req.url ?? "/", "https://phone");
  const send = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  try {
    if (away) {
      // Only what the tunnel passes on for its own address. Anything else that finds this port (a page open
      // in a browser on this Mac, say) is not the tunnel.
      if ((req.headers.host ?? "").toLowerCase() !== remoteHost()) return send(403, { error: "forbidden" });
      // The tunnel says how the request reached Cloudflare. One that came unencrypted is not answered.
      if (req.headers["x-forwarded-proto"] === "http") return send(403, { error: "Use https." });
      if (url.pathname === "/m/pair") return send(403, { error: "Pairing works only at home: join the same Wi-Fi as your Mac and try again." });
      // GitHub, Linear or a script calling a routine's webhook. It carries no device token: the routine's key
      // or the service's signature is checked instead (hooks.ts).
      const hook = req.method === "POST" && url.pathname.match(/^\/hooks\/([\w-]+)$/);
      if (hook && hooks) { await hooks(req, res, hook[1]); return; }
      // A Page someone shared: readable with its link alone (share.ts), with no device token.
      const page = (req.method === "GET" || req.method === "HEAD") && url.pathname.match(/^\/p\/([\w-]+)$/);
      if (page && shared) return shared(req, res, page[1]);
      // Nothing here slows down wrong tokens: a token is 32 random bytes, so guessing is not a way in, and a
      // limit that strangers could fill up would only be a way to lock the owner out.
    }
    if (req.method === "POST" && url.pathname === "/m/pair") {
      const now = Date.now();
      while (attempts.length && attempts[0] < now - 10 * 60_000) attempts.shift();
      if (attempts.length >= 8) return send(429, { error: "Too many attempts. Start pairing again on the Mac in a few minutes." });
      attempts.push(now);
      const body = await readJson(req);
      const given = Buffer.from(String(body.code ?? "").toUpperCase()), want = Buffer.from(pairing?.code ?? "");
      if (!pairing || pairing.until < now || given.length !== want.length || !timingSafeEqual(given, want)) return send(403, { error: "That pairing code is not valid. Start pairing again on the Mac." });
      pairing = null; // single use
      const token = randomBytes(32).toString("base64url");
      const kind = body.kind === "mac" ? "mac" : "phone";
      run("INSERT INTO phone_devices (id, name, kind, token_hash, created, last_seen) VALUES (?, ?, ?, ?, ?, ?)",
        uid(), String(body.name ?? (kind === "mac" ? "Mac" : "iPhone")).slice(0, 60), kind, hash(token), now, now);
      bus.emit("event", { botId: "*", type: "phone" });
      return send(200, { token });
    }
    const device = deviceFor(req);
    if (!device) return send(401, { error: "This device is not paired, or was removed on the Mac." });
    if (device.byCookie) {
      // A cookie goes along by itself, so only this door's own page may use it: a change must say it comes from
      // here, and nothing may say it comes from anywhere else.
      const origin = req.headers.origin, own = `https://${req.headers.host ?? ""}`;
      if (origin ? origin !== own : !["GET", "HEAD"].includes(req.method ?? "GET")) return send(403, { error: "forbidden origin" });
    }

    // How the apps find out which way they can reach this Mac: any answer here means "this way works".
    // The tunnel address rides along, for a Mac app to learn over its pinned connection at home.
    if (req.method === "GET" && url.pathname === "/m/ping") return send(200, { ok: true, remote: remoteAddress() });
    if (req.method === "GET" && (url.pathname === "/m/events" || url.pathname === "/api/events")) return stream(req, res);
    // A phone's own Notifications switch: on hands over the address Apple reaches it at, off takes it back.
    // The answer says whether this Mac can send notifications at all, so the app can say so honestly.
    if (url.pathname === "/m/push" && (req.method === "PUT" || req.method === "DELETE")) {
      const address = req.method === "PUT" ? (await readJson(req)).address : "";
      if (req.method === "PUT" && !validPushAddress(address)) return send(400, { error: "That is not a push address." });
      setPushAddress(device.id, address);
      bus.emit("event", { botId: "*", type: "phone" });
      return send(200, { ok: true, push: pushReady() });
    }
    // A phone's Live Activity for one Bot's run: on hands over the address Apple reaches that activity at, off takes
    // back every one this phone handed over (it is back in the app, or the activity ended).
    if (url.pathname === "/m/push/activity" && (req.method === "PUT" || req.method === "DELETE")) {
      if (req.method === "DELETE") { dropActivities(device.id); return send(200, { ok: true, push: pushReady() }); }
      const { address, bot } = await readJson(req);
      if (!validActivityAddress(address) || typeof bot !== "string" || !/^[\w-]{1,64}$/.test(bot)) return send(400, { error: "That is not a Live Activity address." });
      setActivityAddress(device.id, bot, address);
      return send(200, { ok: true, push: pushReady() });
    }
    if (url.pathname.startsWith("/m/api/") && phoneApi) return await phoneApi(req, res, url, device);
    // The interface opened from another Mac asks for "/api/...": the same routes, with the same limits.
    if (url.pathname.startsWith("/api/") && phoneApi) { url.pathname = "/m" + url.pathname; return await phoneApi(req, res, url, device); }
    if ((req.method === "GET" || req.method === "HEAD") && !url.pathname.startsWith("/m/") && files) return files(req, res, url.pathname);
    send(404, { error: "not found" });
  } catch (e) {
    send(400, { error: e instanceof Error ? e.message : "error" });
  }
}

let server: https.Server | null = null;
let remoteServer: http.Server | null = null;
export function applyPhoneAccess() {
  const want = getSetting("phone_access") === "1";
  if (want && !server) {
    const { cert, key } = ensureCert();
    server = https.createServer({ cert, key, minVersion: "TLSv1.2" }, (req, res) => void handle(req, res));
    server.on("error", (e) => { console.error("phone access:", e.message); server = null; });
    server.listen(MOBILE_PORT, LOCAL_ONLY ? "127.0.0.1" : "0.0.0.0");
  } else if (!want && server) {
    server.closeAllConnections();
    server.close();
    server = null;
    pairing = null;
  }
  // The tunnel's side of the door. Plain HTTP, because it never leaves this Mac: the tunnel's program
  // connects to it from this Mac, and carries it to Cloudflare encrypted.
  const away = remoteWanted();
  if (away && !remoteServer) {
    const listener = http.createServer((req, res) => void handle(req, res, true));
    remoteServer = listener;
    listener.on("error", (e) => { console.error("phone access from away:", e.message); if (remoteServer === listener) remoteServer = null; });
    listener.listen(REMOTE_PORT, "127.0.0.1");
  } else if (!away && remoteServer) {
    remoteServer.closeAllConnections();
    remoteServer.close();
    remoteServer = null;
  }
}
export function setPhoneAccess(on: boolean) { setSetting("phone_access", on ? "1" : "0"); applyPhoneAccess(); }
export function setPhoneRemote(on: boolean) { setSetting("phone_remote", on ? "1" : "0"); applyPhoneAccess(); }
