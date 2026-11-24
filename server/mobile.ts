import https from "node:https";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes, timingSafeEqual, X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import QRCode from "qrcode";
import { DATA_DIR, all, get, getSetting, run, setSetting, uid } from "./db.ts";
import { bus, isRunning, queued, resolveApproval, stopBot, submit } from "./agent.ts";
import type { BotRow } from "./tool-types.ts";

// Phone access. This is a second, separate door into the app, for a paired phone on the same network:
//  - off until the user switches it on in Settings;
//  - its own listener, so the main server keeps listening on this Mac only, with its checks unchanged;
//  - encrypted, with a certificate made on this Mac whose fingerprint the phone learns when pairing and
//    insists on afterwards;
//  - each phone gets its own token at pairing (only a hash is stored) and can be removed;
//  - a short list of things a phone can do: see Bots, read and send chat, stop a Bot, answer a card.
//    No keys, vault, connectors, settings, files, browser control or reset.

const CERT = path.join(DATA_DIR, "phone-cert.pem");
const KEY = path.join(DATA_DIR, "phone-key.pem");
export const MOBILE_PORT = Number(process.env.PORT ?? 8787) + 10;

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
export function phoneStatus() {
  const enabled = getSetting("phone_access") === "1";
  return {
    enabled, listening: !!server, address: lanAddress(), port: MOBILE_PORT,
    fingerprint: enabled && fs.existsSync(CERT) ? ensureCert().fingerprint : "",
    devices: all("SELECT id, name, created, last_seen FROM phone_devices ORDER BY created"),
  };
}
export function removeDevice(id: string) { run("DELETE FROM phone_devices WHERE id = ?", id); }

function deviceFor(req: http.IncomingMessage): { id: string } | null {
  const token = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
  if (token.length < 20) return null;
  const want = Buffer.from(hash(token));
  for (const d of all<{ id: string; token_hash: string }>("SELECT id, token_hash FROM phone_devices")) {
    const have = Buffer.from(d.token_hash);
    if (have.length === want.length && timingSafeEqual(have, want)) { run("UPDATE phone_devices SET last_seen = ? WHERE id = ?", Date.now(), d.id); return d; }
  }
  return null;
}

// --- What a phone can see and do -----------------------------------------------------------
function botView(b: BotRow) {
  const last = get("SELECT ts, kind, data FROM items WHERE bot_id = ? AND group_id = '' AND kind IN ('assistant', 'user', 'handoff', 'error') ORDER BY ts DESC, rowid DESC LIMIT 1", b.id);
  const d = last ? JSON.parse(last.data) : null;
  return {
    id: b.id, name: b.name.trim(), color: b.color, shape: b.shape, label: b.label, primary: !!b.is_primary, hidden: !!b.hidden,
    running: isRunning(b.id), queued: queued(b.id),
    attention: !!get("SELECT 1 FROM items WHERE bot_id = ? AND kind = 'approval' AND json_extract(data, '$.status') = 'pending'", b.id),
    preview: d ? String(d.text ?? "").replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim().slice(0, 90) : "",
    lastTs: last?.ts ?? 0, unread: !!last && last.ts > b.read_at && !(last.kind === "user" && d.origin === "chat"),
  };
}
// Chat items as the phone shows them. Tool output is trimmed; nothing here carries secrets.
function itemView(i: any) {
  const d = typeof i.data === "string" ? JSON.parse(i.data) : i.data;
  const text = (s: unknown, n: number) => (typeof s === "string" ? s.slice(0, n) : undefined);
  return {
    id: i.id, botId: i.bot_id, ts: i.ts, kind: i.kind,
    text: text(d.text, 20_000), origin: d.origin, label: d.routineName ?? d.from ?? d.to, via: d.via,
    tool: d.tool, summary: text(d.summary, 2000), status: d.status, title: d.title, reason: d.reason, warning: d.warning, site: d.site,
  };
}

async function readJson(req: http.IncomingMessage): Promise<any> {
  let raw = "";
  for await (const c of req) { raw += c; if (raw.length > 200_000) throw new Error("too large"); }
  return raw ? JSON.parse(raw) : {};
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? "/", "https://phone");
  const send = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  try {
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
    if (!deviceFor(req)) return send(401, { error: "This phone is not paired, or was removed on the Mac." });

    const m = (re: RegExp) => url.pathname.match(re);
    let x: RegExpMatchArray | null;
    if (req.method === "GET" && url.pathname === "/m/state") {
      return send(200, { bots: all<BotRow>("SELECT * FROM bots ORDER BY is_primary DESC, created").map(botView) });
    }
    if (req.method === "GET" && (x = m(/^\/m\/bots\/([\w-]+)$/))) {
      const b = get<BotRow>("SELECT * FROM bots WHERE id = ?", x[1]);
      if (!b) return send(404, { error: "no such bot" });
      run("UPDATE bots SET read_at = ? WHERE id = ?", Date.now(), b.id);
      const rows = all("SELECT * FROM (SELECT *, rowid AS r FROM items WHERE bot_id = ? AND group_id = '' ORDER BY ts DESC, rowid DESC LIMIT 200) ORDER BY ts, r", b.id);
      return send(200, { bot: botView(b), items: rows.map(itemView) });
    }
    if (req.method === "POST" && (x = m(/^\/m\/bots\/([\w-]+)\/messages$/))) {
      const b = get<BotRow>("SELECT * FROM bots WHERE id = ?", x[1]);
      const text = String((await readJson(req)).text ?? "").trim().slice(0, 100_000);
      if (!b || !text) return send(400, { error: "Write a message first." });
      run("UPDATE bots SET read_at = ? WHERE id = ?", Date.now(), b.id);
      void submit(b.id, { text, origin: "chat", via: "iPhone" });
      return send(200, {});
    }
    if (req.method === "POST" && (x = m(/^\/m\/bots\/([\w-]+)\/stop$/))) { stopBot(x[1]); return send(200, {}); }
    if (req.method === "POST" && (x = m(/^\/m\/approvals\/([\w-]+)$/))) {
      // A phone can allow once or deny. Saving an "always allow" rule stays on the Mac.
      const decision = (await readJson(req)).decision;
      if (decision !== "once" && decision !== "deny") return send(400, { error: "bad decision" });
      return resolveApproval(x[1], decision) ? send(200, {}) : send(410, { error: "This card is no longer waiting." });
    }
    if (req.method === "GET" && url.pathname === "/m/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      const onEvent = (e: any) => {
        // Only what the phone shows: chat items from one-to-one chats, status and streaming text.
        if (e.type === "item") { if (!e.item.group_id) res.write(`data: ${JSON.stringify({ type: "item", botId: e.botId, item: itemView(e.item) })}\n\n`); }
        else if (e.type === "status" || e.type === "delta" || e.type === "activity") { if (!e.groupId) res.write(`data: ${JSON.stringify(e)}\n\n`); }
      };
      const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
      bus.on("event", onEvent);
      req.on("close", () => { bus.off("event", onEvent); clearInterval(ping); });
      return;
    }
    send(404, { error: "not found" });
  } catch (e) {
    send(400, { error: e instanceof Error ? e.message : "error" });
  }
}

let server: https.Server | null = null;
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
}
export function setPhoneAccess(on: boolean) { setSetting("phone_access", on ? "1" : "0"); applyPhoneAccess(); }
