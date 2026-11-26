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
import { pushReady, setPushAddress, validPushAddress } from "./push.ts";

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
  const payload = { host: lanAddress(), port: MOBILE_PORT, fp: fingerprint, code: pairing.code };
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
    enabled, listening: !!server, address: lanAddress(), port: MOBILE_PORT,
    fingerprint: enabled && fs.existsSync(CERT) ? ensureCert().fingerprint : "",
    // "notified" says whether a phone asked for notifications; its push address itself stays in the database.
    devices: all("SELECT id, name, created, last_seen, push_token != '' AS notified FROM phone_devices ORDER BY created"),
    push: pushReady(),
    remote: { host: remoteHost(), enabled: getSetting("phone_remote") === "1", listening: !!remoteServer, connected },
  };
}
export function removeDevice(id: string) { run("DELETE FROM phone_devices WHERE id = ?", id); }

type Device = { id: string; name: string };
/** The paired phone a request comes from, by its token, or null. */
function deviceFor(req: http.IncomingMessage): Device | null {
  const token = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
  if (token.length < 20) return null;
  const want = Buffer.from(hash(token));
  for (const d of all<{ id: string; name: string; token_hash: string }>("SELECT id, name, token_hash FROM phone_devices")) {
    const have = Buffer.from(d.token_hash);
    if (have.length === want.length && timingSafeEqual(have, want)) { run("UPDATE phone_devices SET last_seen = ? WHERE id = ?", Date.now(), d.id); return { id: d.id, name: d.name }; }
  }
  return null;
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
      run("INSERT INTO phone_devices (id, name, token_hash, created, last_seen) VALUES (?, ?, ?, ?, ?)", uid(), String(body.name ?? "iPhone").slice(0, 60), hash(token), now, now);
      bus.emit("event", { botId: "*", type: "phone" });
      return send(200, { token });
    }
    const device = deviceFor(req);
    if (!device) return send(401, { error: "This phone is not paired, or was removed on the Mac." });

    // How the phone app finds out which way it can reach this Mac: any answer here means "this way works".
    if (req.method === "GET" && url.pathname === "/m/ping") return send(200, { ok: true });
    if (req.method === "GET" && url.pathname === "/m/events") {
      // "no-transform" and the accel header keep anything in between from holding the stream back to compress or batch it.
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" });
      res.write(": connected\n\n");
      const onEvent = (e: any) => {
        // Only the kinds of event a phone shows, with chat items cut the same way as when it asks for a chat.
        if (!PHONE_EVENTS.has(e.type)) return;
        res.write(`data: ${JSON.stringify(e.type === "item" && e.item ? { ...e, item: trimForPhone(e.item) } : e)}\n\n`);
      };
      const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
      bus.on("event", onEvent);
      req.on("close", () => { bus.off("event", onEvent); clearInterval(ping); });
      return;
    }
    // A phone's own Notifications switch: on hands over the address Apple reaches it at, off takes it back.
    // The answer says whether this Mac can send notifications at all, so the app can say so honestly.
    if (url.pathname === "/m/push" && (req.method === "PUT" || req.method === "DELETE")) {
      const address = req.method === "PUT" ? (await readJson(req)).address : "";
      if (req.method === "PUT" && !validPushAddress(address)) return send(400, { error: "That is not a push address." });
      setPushAddress(device.id, address);
      bus.emit("event", { botId: "*", type: "phone" });
      return send(200, { ok: true, push: pushReady() });
    }
    if (url.pathname.startsWith("/m/api/") && phoneApi) return await phoneApi(req, res, url, device);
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
    server.listen(MOBILE_PORT, "0.0.0.0");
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
