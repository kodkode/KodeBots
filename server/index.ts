import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { ROOT, closeUnfinished } from "./db.ts";
import { anyRunning, bus, isRunning, resumeWaiting } from "./agent.ts";
import { applyPhoneAccess, attachHooks, attachInterface, attachPhoneApi, attachShared } from "./mobile.ts";
import { serveShared } from "./share.ts";
import { handleHook } from "./hooks.ts";
import { startChannels } from "./channels.ts";
import { shutdownBrowser, startIdleSweeper } from "./browser.ts";
import { REDIRECT_PATH, finishOAuth, onSignInNeeded, setRedirectBase, shutdownConnectors } from "./connectors.ts";
import { startScheduler } from "./scheduler.ts";
import { startWatching } from "./watch.ts";
import { startBackups } from "./backup.ts";
import { priceOldUsage } from "./costs.ts";
import { HttpError, PORT, findRoute, runRoute, servePhone, writeAnswer, writeError } from "./api.ts";

// The web server on this Mac. What the app can do lives in api.ts; this file is the door: who may talk to it,
// the interface's files, the live event stream, the sign-in callback and webhooks.

const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const ORIGINS = new Set([...HOSTS].map((h) => `http://${h}`));


// Development (BOTCLAW_DEV=1) serves the interface live from web/src. Otherwise the app serves the built
// copy in web/dist, read once at startup, so editing source files never changes a running app.
const DEV = process.env.BOTCLAW_DEV === "1";
const vite = DEV ? await (await import("vite")).createServer({
  root: path.join(ROOT, "web"),
  configFile: path.join(ROOT, "web", "vite.config.ts"),
  server: { middlewareMode: true, hmr: { port: PORT + 1, host: "127.0.0.1" } },
  appType: "spa",
}) : null;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon", ".woff2": "font/woff2", ".json": "application/json",
};
const built = new Map<string, { type: string; body: Buffer; packed?: Buffer }>();
const PACKS = new Set([".html", ".js", ".css", ".svg", ".json"]);
if (!DEV) {
  const dist = path.join(ROOT, "web", "dist");
  if (!fs.existsSync(path.join(dist, "index.html"))) throw new Error("web/dist is missing. Run `npm start` (it builds the interface first).");
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else {
        // Scripts and styles are also kept compressed (about a third of the size), for whoever asks for that.
        const body = fs.readFileSync(full), ext = path.extname(e.name);
        built.set("/" + path.relative(dist, full).split(path.sep).join("/"), { type: TYPES[ext] ?? "application/octet-stream", body, packed: PACKS.has(ext) && body.length > 1024 ? zlib.gzipSync(body, { level: 9 }) : undefined });
      }
    }
  };
  walk(dist);
}
// Through the phone door the files go only to a paired device, so they are marked private: the tunnel's
// Cloudflare would otherwise keep a copy of the scripts and hand it to anyone.
function serveBuilt(pathname: string, res: http.ServerResponse, door = false) {
  const file = built.get(pathname) ?? built.get("/index.html")!;
  const cache = pathname.startsWith("/assets/") ? `${door ? "private" : "public"}, max-age=31536000, immutable` : door ? "private, no-cache" : "no-cache";
  const packed = file.packed && /\bgzip\b/.test(String(res.req?.headers["accept-encoding"] ?? "")) ? file.packed : null;
  res.writeHead(200, { "content-type": file.type, "cache-control": cache, ...(file.packed ? { vary: "accept-encoding" } : {}), ...(packed ? { "content-encoding": "gzip" } : {}) }).end(packed ?? file.body);
}

const server = http.createServer(async (req, res) => {
  // This server can run shell commands, so only this machine's own browser tabs may talk to it.
  // The Host check stops DNS-rebinding; the Origin check stops other sites from posting to it.
  if (!HOSTS.has(req.headers.host ?? "")) { res.writeHead(403).end("forbidden host"); return; }
  const origin = req.headers.origin;
  if (origin && !ORIGINS.has(origin)) { res.writeHead(403).end("forbidden origin"); return; }

  const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
  if (!url.pathname.startsWith("/api/") && !url.pathname.startsWith("/hooks/") && url.pathname !== REDIRECT_PATH) {
    if (vite) vite.middlewares(req, res); else serveBuilt(url.pathname, res);
    return;
  }

  if (url.pathname === "/api/events") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.write(": connected\n\n");   // so the stream opens at once, not at the first event
    const send = (e: unknown) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
    bus.on("event", send);
    req.on("close", () => { bus.off("event", send); clearInterval(ping); });
    return;
  }

  // Where a service sends the user back after sign-in. Only a `state` this app issued is accepted.
  if (req.method === "GET" && url.pathname === REDIRECT_PATH) {
    // The text can come from the address bar, so it is set as text and "<" is escaped inside the script.
    const safe = (s: string) => JSON.stringify(s).replace(/</g, "\\u003c");
    const page = (title: string, text: string) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      .end(`<!doctype html><meta charset="utf-8"><title>KodeBots</title><body style="font: 16px system-ui; padding: 3rem; max-width: 32rem; margin: auto"><h1 style="font-size: 1.3rem"></h1><p></p><script>document.querySelector("h1").textContent=${safe(title)};document.querySelector("p").textContent=${safe(text)};</script>`);
    try {
      const code = url.searchParams.get("code"), state = url.searchParams.get("state");
      if (!code || !state) throw new Error(url.searchParams.get("error_description") || url.searchParams.get("error") || "The service did not complete the sign-in.");
      const name = await finishOAuth(state, code);
      bus.emit("event", { botId: "*", type: "connectors" });
      page("Signed in", `${name} is connected. You can close this tab and go back to KodeBots.`);
    } catch (e) {
      page("Sign-in did not finish", e instanceof Error ? e.message : "Unknown error");
    }
    return;
  }

  // Webhook trigger: the one write path that needs no browser Origin, because scripts call it. It needs the
  // routine's secret key instead, the payload is only ever passed on as data, and the run counts as unattended.
  const hook = req.method === "POST" && url.pathname.match(/^\/hooks\/([\w-]+)$/);
  if (hook) { await handleHook(req, res, hook[1]); return; }   // checked there, by key or by signature (see hooks.ts)
  if (url.pathname.startsWith("/hooks/")) { res.writeHead(404).end(); return; }

  // Everything else is a named route in api.ts. A change needs this Mac's own Origin, uploads included.
  try {
    if (req.method !== "GET" && !origin) throw new HttpError(403, "missing origin");
    const route = findRoute(req.method ?? "GET", url.pathname);
    if (!route) throw new HttpError(404, "not found");
    writeAnswer(res, await runRoute(route, req, url, { via: "web" }));
  } catch (e) {
    writeError(res, e);
  }
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => { void Promise.all([shutdownBrowser(), shutdownConnectors()]).finally(() => process.exit(0)); });
}

onSignInNeeded(() => bus.emit("event", { botId: "*", type: "connectors" }));
setRedirectBase(`http://localhost:${PORT}`);
attachPhoneApi(servePhone);
// The same interface files, for another Mac that opens this one through the phone door (see mobile.ts).
// Webhooks through the tunnel, so GitHub and Linear can start routines (see hooks.ts).
attachHooks(handleHook);
// Pages shared by link, through the tunnel (see share.ts).
attachShared(serveShared);
attachInterface((req, res, pathname) => { if (vite) vite.middlewares(req, res); else serveBuilt(pathname, res, true); });
closeUnfinished();
server.listen(PORT, "127.0.0.1", () => {
  priceOldUsage();
  resumeWaiting(); // messages sent while a Bot worked, when the app stopped before their turn
  startScheduler();
  startWatching();
  startBackups();
  startChannels();
  // The Browser panel hears that its page is gone. (A phone's stream does not carry browser events; see phone-policy.ts.)
  startIdleSweeper({ isRunning, anyRunning, onClosed: () => bus.emit("event", { botId: "*", type: "browser" }) });
  applyPhoneAccess();
  console.log(`KodeBots is running at http://localhost:${PORT}`);
});
