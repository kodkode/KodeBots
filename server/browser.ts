import http from "node:http";
import net from "node:net";
import dns from "node:dns/promises";
import fs from "node:fs";
import path from "node:path";
import type { BrowserContext, Frame, Locator, Page } from "playwright-core";
import { DATA_DIR } from "./db.ts";
import { scrubSecrets } from "./vault.ts";

// The Bots' browser is Playwright's Chrome for Testing on its own profile (not the user's), kept outside
// the workspace so shell commands cannot read its cookies. It runs outside the shell sandbox, so the
// protection is rebuilt here: every byte Chrome sends goes through the filtering proxy below.
// It is not the installed Google Chrome, so it has an app ID of its own (com.google.chrome.for.testing).
// With both as com.google.Chrome, the user's own AppleScript for their Chrome reached this hidden browser.
// A script addressing Chrome by name ("Google Chrome") still can; one addressing it by app ID cannot.

const PROFILE = path.join(DATA_DIR, "browser-profile");
// scripts/release.sh installs the browser here. Not Playwright's default (~/Library/Caches), which macOS
// empties when disk space runs low. Playwright reads this once, when it is first loaded (see context()).
process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.join(DATA_DIR, "browsers");
// Development only: another Chrome to drive (a test machine's own) instead of the one release.sh installs.
const CHROME = process.env.BOTCLAW_CHROME || "";
// Chrome forgets session-only cookies whenever it closes, and many sites keep a sign-in in one. They are
// saved here (owner-only, outside the workspace) and put back on the next launch, so a sign-in survives
// "Hand back" and app restarts.
const COOKIES = path.join(DATA_DIR, "browser-cookies.json");

async function saveCookies(c: BrowserContext) {
  try {
    fs.writeFileSync(COOKIES, JSON.stringify(await c.cookies()), { mode: 0o600 });
    fs.chmodSync(COOKIES, 0o600);
  } catch {}
}
// Only the session-only ones are put back. The others are in Chrome's own profile already, and may be newer
// there than in the file (a site that renewed a sign-in just before the app was stopped).
async function restoreCookies(c: BrowserContext) {
  try {
    const kept = JSON.parse(fs.readFileSync(COOKIES, "utf8")) as Awaited<ReturnType<BrowserContext["cookies"]>>;
    await c.addCookies(kept.filter((k) => !(Number(k.expires) > 0)));
  } catch {}
}
async function closeContext() {
  if (closing) return closing;
  const c = ctx;
  if (!c) return;
  closing = (async () => {
    closingOnPurpose = true;
    await saveCookies(c);
    await c.close().catch(() => {});
    closingOnPurpose = false;
    ctx = null; pages.clear(); lastActive.clear();
  })().finally(() => { closing = null; });
  return closing;
}
let closingOnPurpose = false;
// Set while the browser is closing. A Bot that needs it in that moment waits and gets a new one, not a tab
// in a browser that is going away.
let closing: Promise<void> | null = null;

// --- Filtering proxy -----------------------------------------------------------------------
// Chrome is launched with this as its only route out. The proxy resolves each hostname itself, refuses
// anything on this Mac or the local network, and connects only to addresses it checked, so redirects,
// WebSockets, service workers and DNS tricks all meet the same rule. Without it a Bot could open this
// app's own page and approve its own requests.

const blocked = new net.BlockList();
for (const [addr, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
] as const) blocked.addSubnet(addr, bits, "ipv4");
for (const [addr, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96]] as const) {
  blocked.addSubnet(addr, bits, "ipv6");
}
function ipBlocked(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return blocked.check(mapped[1], "ipv4");
  return blocked.check(ip, net.isIPv6(ip) ? "ipv6" : "ipv4");
}

// Development only (BOTCLAW_TEST_PAGES=1): a made-up site answered from memory, so sign-in can be tested
// without a real account. Nothing is fetched for it and the proxy's rules are unchanged. Names under it
// (shop.botclaw-test.example) count as made up too, for tests that need more than one site.
export const TEST_SITE = process.env.BOTCLAW_TEST_PAGES === "1" ? "login.botclaw-test.example" : null;
const madeUp = (host: string) => !!TEST_SITE && (host === TEST_SITE || host.endsWith(".botclaw-test.example"));
const TEST_PAGE = `<!doctype html><title>Test sign-in</title><body><h1>Sign in to Test Site</h1>
<form id="f"><input type="email" name="email" placeholder="Email"><input type="password" name="password" placeholder="Password">
<button>Continue</button></form><script>document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault();
const d = new FormData(e.target); document.body.innerHTML = "<h1>Welcome</h1><p>Signed in as " + d.get("email") + ". Your password is " + d.get("password") + "</p>"; });</script>`;

type Addr = { address: string; family: number };
const BLOCKED = "local addresses are blocked";
// A name's addresses are kept for a minute. A page with sixty things on it asks about the same few names again
// and again, and each lookup waits its turn for one of Node's four lookup threads. What is kept is the list
// that was checked, so a name that changes its answer meanwhile gains nothing.
const lookedUp = new Map<string, { at: number; addrs: Promise<Addr[]> }>();

/** Every address of a hostname, IPv4 first, each of them public; throws if any is not. The caller connects only to these. */
export async function resolveAllPublic(hostname: string): Promise<Addr[]> {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (madeUp(host)) return [{ address: "203.0.113.1", family: 4 }];
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error(BLOCKED);
  }
  if (net.isIP(host)) {
    if (ipBlocked(host)) throw new Error(BLOCKED);
    return [{ address: host, family: net.isIP(host) }];
  }
  const kept = lookedUp.get(host);
  if (kept && Date.now() - kept.at < 60_000) return kept.addrs;
  const addrs = dns.lookup(host, { all: true }).then((found) => {
    // One address on this Mac or the local network among them refuses the whole name.
    if (!found.length || found.some((a) => ipBlocked(a.address))) throw new Error(BLOCKED);
    // IPv4 first: a Mac whose network has no IPv6 route still gets IPv6 addresses for most large sites.
    return [...found.filter((a) => a.family === 4), ...found.filter((a) => a.family !== 4)].slice(0, 8);
  });
  if (lookedUp.size > 500) lookedUp.clear();
  lookedUp.set(host, { at: Date.now(), addrs });
  addrs.catch(() => { if (lookedUp.get(host)?.addrs === addrs) lookedUp.delete(host); }); // a failure is asked again
  return addrs;
}
/** Resolve a hostname to one public address, or throw. The caller connects to exactly this address. */
export async function resolvePublic(hostname: string): Promise<Addr> {
  return (await resolveAllPublic(hostname))[0];
}

/**
 * A connection to the first of these addresses that answers. One that neither answers nor refuses does not hold
 * the others up: the next is tried beside it after a moment, and whichever connects first is used.
 */
function connectAny(addrs: Addr[], port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const tries = new Set<net.Socket>();
    let next = 0, done = false, timer: NodeJS.Timeout | undefined;
    const start = () => {
      clearTimeout(timer);
      if (done || next >= addrs.length) return;
      const a = addrs[next++];
      const s = net.connect({ host: a.address, family: a.family, port });
      tries.add(s);
      const failed = () => {
        s.destroy(); tries.delete(s);
        if (done) return;
        if (next < addrs.length) start();
        else if (!tries.size) { done = true; reject(new Error("no address answered")); }
      };
      s.setTimeout(10_000, failed);
      s.once("error", failed);
      s.once("connect", () => {
        if (done) return void s.destroy();
        done = true; clearTimeout(timer);
        s.setTimeout(0); s.removeListener("error", failed); s.removeAllListeners("timeout");
        tries.delete(s);
        for (const other of tries) other.destroy();
        resolve(s);
      });
      timer = setTimeout(start, 1500);
    };
    if (!addrs.length || !(port > 0 && port < 65536)) return reject(new Error("no address"));
    start();
  });
}

let proxyPort = 0;
async function startProxy(): Promise<number> {
  if (proxyPort) return proxyPort;
  // Anything that is not plainly "the site did not answer" counts as refused.
  const refused = (e: unknown) => !((e as Error)?.message === "no address answered" || /^(ENOTFOUND|EAI_|ESERVFAIL|ETIMEOUT|ECONN|EHOST|ENET)/.test(String((e as NodeJS.ErrnoException)?.code ?? "")));
  const server = http.createServer(async (req, res) => {
    let sock: net.Socket, url: URL;
    try {
      url = new URL(req.url ?? "");
      if (url.protocol !== "http:") throw new Error("unsupported");
      sock = await connectAny(await resolveAllPublic(url.hostname), Number(url.port) || 80);
    } catch (e) {
      // The header lets browser_open tell this refusal from a site's own 403. A site that cannot be reached gets no
      // made-up answer: the connection is dropped, and Chrome reports that the site did not answer, which is so.
      if (refused(e)) res.writeHead(403, { "content-type": "text/plain", "x-kodebots": "blocked" }).end("Blocked by KodeBots: this address is not reachable from a Bot's browser.");
      else req.socket.destroy();
      return;
    }
    if (res.destroyed) return void sock.destroy(); // Chrome gave up while the site was being reached
    const headers = { ...req.headers };
    delete headers["proxy-connection"];
    const upstream = http.request({ createConnection: () => sock, method: req.method, path: url.pathname + url.search, headers },
      (up) => { res.writeHead(up.statusCode ?? 502, up.headers); up.pipe(res); });
    upstream.on("error", () => req.socket.destroy()); // the site hung up: so does the proxy, and Chrome says what happened
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });
  server.on("connect", async (req, socket, head) => {
    let up: net.Socket | undefined;
    socket.on("error", () => {});
    socket.on("close", () => up?.destroy());
    try {
      const m = /^(.+):(\d+)$/.exec(req.url ?? "");
      if (!m) throw new Error("bad target");
      const sock = await connectAny(await resolveAllPublic(m[1]), Number(m[2]));
      // Chrome hung up while the site was being reached: nothing is left to carry.
      if (socket.destroyed) return void sock.destroy();
      up = sock;
      up.on("error", () => socket.destroy());
      up.on("close", () => socket.destroy());
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head?.length) up.write(head); // bytes Chrome sent along with the request belong to the site
      up.pipe(socket); socket.pipe(up);
    } catch (e) {
      socket.end(refused(e) ? "HTTP/1.1 403 Forbidden\r\n\r\n" : "HTTP/1.1 502 Bad Gateway\r\n\r\n");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  proxyPort = (server.address() as net.AddressInfo).port;
  return proxyPort;
}

// --- Chrome --------------------------------------------------------------------------------

let ctx: BrowserContext | null = null;
let launching: Promise<BrowserContext> | null = null;
let headed = false;
const pages = new Map<string, Page>();
const shots = new Map<string, Buffer>();
// When each Bot's tab was last used, and when the browser as a whole was. The idle sweeper reads these.
const lastActive = new Map<string, number>();
let lastUse = 0;
function touch(botId?: string) {
  lastUse = Date.now();
  if (botId) lastActive.set(botId, lastUse);
}

// The hidden browser names itself "HeadlessChrome", and many sites (shops above all) turn such a visitor away
// or put a robot check in front of it. So it is given the name the visible window has: the same string with
// "Chrome" in that one place, and beside it everything else this Chrome says about itself (version, system,
// processor), read from the browser itself and not made up. A site then sees one and the same browser whether
// the person signed in with "Take control" or a Bot reads a page later.
type Identity = { userAgent: string; userAgentMetadata: Record<string, unknown> };
let identity: Identity | null | undefined; // undefined: not asked yet; null: could not be read, or nothing to change
const WHO = "https://whoami.kodebots.invalid/";
async function learnIdentity(c: BrowserContext) {
  if (identity !== undefined) return;
  identity = null;
  const page = await c.newPage();
  try {
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: "<title></title>" })); // nothing leaves for this
    await page.goto(WHO, { timeout: 8000 });
    const own = await page.evaluate(async () => {
      const d = (navigator as any).userAgentData;
      return { ua: navigator.userAgent, hints: d ? await d.getHighEntropyValues(["architecture", "bitness", "model", "platformVersion", "fullVersionList", "wow64", "formFactors"]) : null };
    });
    if (!/Headless/.test(own.ua)) return;
    const plain = (list: unknown) => (Array.isArray(list) ? list.map((b) => ({ brand: String(b.brand).replace(/Headless\s?Chrome/i, "Google Chrome"), version: String(b.version) })) : undefined);
    const h = own.hints;
    identity = {
      userAgent: own.ua.replace(/Headless\s?Chrome\//, "Chrome/"),
      userAgentMetadata: h ? {
        brands: plain(h.brands), fullVersionList: plain(h.fullVersionList), platform: h.platform ?? "", platformVersion: h.platformVersion ?? "",
        architecture: h.architecture ?? "", model: h.model ?? "", mobile: !!h.mobile, bitness: h.bitness ?? "", wow64: !!h.wow64,
        ...(Array.isArray(h.formFactors) ? { formFactors: h.formFactors } : {}),
      } : {},
    };
  } catch (e) {
    console.warn(`[browser] ${new Date().toISOString()} could not read the browser's own name; the hidden browser keeps "HeadlessChrome": ${String((e as Error)?.message ?? e).split("\n")[0]}`);
  } finally {
    await page.close().catch(() => {});
  }
}
// The name is set per tab, and holds for everything in it (frames from other sites, workers) for as long as
// the connection it was set over stays open, which is the life of the tab.
const named = new WeakMap<Page, Promise<void>>();
function nameTab(page: Page): Promise<void> {
  if (headed || !identity) return Promise.resolve();
  let done = named.get(page);
  if (!done) {
    const id = identity;
    done = (async () => {
      try {
        const session = await page.context().newCDPSession(page);
        await session.send("Emulation.setUserAgentOverride", { userAgent: id.userAgent, ...(Object.keys(id.userAgentMetadata).length ? { userAgentMetadata: id.userAgentMetadata as any } : {}) });
      } catch {}
    })();
    named.set(page, done);
  }
  return done;
}

async function context(): Promise<BrowserContext> {
  if (closing) await closing;
  if (ctx) return ctx;
  launching ??= (async () => {
    const port = await startProxy();
    const { chromium } = await import("playwright-core");
    const c = await chromium.launchPersistentContext(PROFILE, {
      // The full build in both modes, so hidden and "Take control" windows are the same browser.
      ...(CHROME ? { executablePath: CHROME } : { channel: "chromium" }),
      headless: !headed,
      // "<-loopback>" removes Chrome's default of skipping the proxy for localhost.
      proxy: { server: `http://127.0.0.1:${port}`, bypass: "<-loopback>" },
      serviceWorkers: "block",
      acceptDownloads: false,
      viewport: headed ? null : { width: 1200, height: 800 },
      // A hidden browser otherwise reports a screen exactly the size of its page, which no real one is.
      ...(headed ? {} : { screen: { width: 1920, height: 1080 } }),
      // The last one: a browser driven by a program says so to every page (navigator.webdriver), and sites
      // that look for it refuse the visit. The language and the time zone are Chrome's own, taken from the Mac.
      args: ["--disable-quic", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--disable-blink-features=AutomationControlled"],
    });
    c.setDefaultTimeout(15_000);
    c.setDefaultNavigationTimeout(30_000);
    // If the user closes the visible window themselves, go back to the hidden browser next time.
    c.on("close", () => { ctx = null; pages.clear(); lastActive.clear(); if (!closingOnPurpose) { headed = false; recording = null; } });
    await restoreCookies(c);
    if (!headed) {
      await learnIdentity(c);
      c.on("page", (p) => void nameTab(p)); // also a tab a page opens by itself, in the moment before it is closed
      await Promise.all(c.pages().map(nameTab));
    }
    if (recording) await installRecorder(c);
    if (TEST_SITE) await c.route(`https://${TEST_SITE}/**`, (route) => route.fulfill({ contentType: "text/html", body: TEST_PAGE }));
    ctx = c;
    touch();
    return c;
  })().finally(() => { launching = null; });
  return launching;
}

// Cookies are saved as the browser is used, too, and not only on a close this app asked for: the person may
// shut the visible window themselves right after signing in, and the app can be stopped without warning.
let cookiesAt = 0;
setInterval(() => {
  if (!ctx || closing || launching || !(headed || lastUse > cookiesAt)) return;
  cookiesAt = Date.now();
  void saveCookies(ctx);
}, 20_000).unref();

// A tab whose page process died stays "open" to Playwright, and every later goto on it fails at once with
// "Page crashed", even on a tiny page. Such a tab is dropped here, so the Bot's next step gets a new one.
const crashed = new WeakSet<Page>();

// The Bots whose browser step is running now. A new tab or a message box that appears then is that step's doing.
const busy = new Map<string, number>();
/** Says a browser step of this Bot has begun; call what it returns when the step is over. */
export function working(botId: string): () => void {
  // What an earlier step left unread (it failed before it got that far) is not this step's.
  if (!busy.has(botId)) { popups.delete(botId); said.delete(botId); }
  busy.set(botId, (busy.get(botId) ?? 0) + 1);
  let over = false;
  return () => {
    if (over) return;
    over = true;
    const n = (busy.get(botId) ?? 1) - 1;
    if (n > 0) busy.set(botId, n); else busy.delete(botId);
  };
}
// A new tab a Bot's step opened: where it was going, once that is known ("" when it had no web address).
const popups = new Map<string, Promise<string>>();
// What message boxes said while a Bot's step ran.
const said = new Map<string, string[]>();

// A new tab starts out blank and gets its address a moment later, so the address is waited for: it shows
// either as the tab's first request or as the page it lands on.
async function popupAddress(popup: Page): Promise<string> {
  const web = (u: string) => /^https?:/.test(u);
  try {
    if (web(popup.url())) return popup.url();
    return await Promise.any([
      popup.waitForURL((u) => web(u.href), { timeout: 6000, waitUntil: "commit" }).then(() => popup.url()),
      popup.waitForEvent("request", { timeout: 6000, predicate: (r) => r.isNavigationRequest() && r.frame() === popup.mainFrame() && web(r.url()) }).then((r) => r.url()),
    ]);
  } catch { return ""; }
}

export async function pageFor(botId: string): Promise<Page> {
  touch(botId);
  const existing = pages.get(botId);
  if (existing && !existing.isClosed() && !crashed.has(existing)) return existing;
  if (existing) { pages.delete(botId); void existing.close().catch(() => {}); }
  const c = await context();
  // The first Bot takes the blank tab Chrome opens with; later Bots get their own.
  const spare = c.pages().find((p) => ![...pages.values()].includes(p) && p.url() === "about:blank");
  const page = spare ?? await c.newPage();
  await nameTab(page);
  page.on("popup", (popup) => {
    // In the visible window, a tab the person opens is theirs: "Sign in with Google" opens one, for example.
    if (headed && !busy.has(botId)) return;
    // A Bot has one tab, and a new one would put content outside the approved page. It is closed, and when a
    // Bot's own click opened it, its address is kept: the step takes the Bot's tab there instead (takePopup).
    const address = popupAddress(popup).finally(() => void popup.close().catch(() => {}));
    if (busy.has(botId)) popups.set(botId, address);
  });
  page.on("dialog", (d) => {
    // "Leave this page?" is answered yes, or the tab could never go anywhere else.
    if (d.type() === "beforeunload") return void d.accept().catch(() => {});
    // Every other message box is closed the careful way (Cancel), and the Bot is told what it said.
    const list = said.get(botId) ?? [];
    if (busy.has(botId) && list.length < 4) {
      list.push(d.type() === "alert" ? `The page showed a message: “${d.message().slice(0, 300)}”` : `The page asked “${d.message().slice(0, 300)}” and was answered Cancel.`);
      said.set(botId, list);
    }
    void d.dismiss().catch(() => {});
  });
  page.on("crash", () => {
    crashed.add(page);
    console.warn(`[browser] ${new Date().toISOString()} tab crashed for Bot ${botId} at ${page.url()}; it will be replaced`);
  });
  pages.set(botId, page);
  touch(botId);
  return page;
}
/** The address a new tab was opened at by this Bot's last step: "" if it had none, undefined if no tab was opened. */
export async function takePopup(botId: string): Promise<string | undefined> {
  const address = popups.get(botId);
  popups.delete(botId);
  return address;
}
/** What message boxes said during this Bot's step, for its result. */
export function takeDialogs(botId: string): string[] {
  const list = said.get(botId) ?? [];
  said.delete(botId);
  return list;
}

export async function capture(botId: string): Promise<void> {
  const page = pages.get(botId);
  if (!page || page.isClosed()) return;
  touch(botId);
  try { shots.set(botId, await page.screenshot({ type: "jpeg", quality: 55, timeout: 5000 })); } catch {}
}
export const screenshot = (botId: string) => shots.get(botId);

/** The width and height of a JPEG, read from its header. */
function jpegSize(b: Buffer): { width: number; height: number } | null {
  for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
    const marker = b[i + 1], length = b.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + length;
  }
  return null;
}
/**
 * What the Bot's tab shows now, as a JPEG for a model to look at: the part in view, no more than 1568 pixels
 * on its long side (the visible window can be far larger than that, and twice as dense). Null when no page is open.
 */
export async function pageShot(botId: string): Promise<Buffer | null> {
  const page = pages.get(botId);
  if (!page || page.isClosed() || crashed.has(page) || !/^https?:/.test(page.url())) return null;
  touch(botId);
  const LONG = 1568;
  let session: Awaited<ReturnType<BrowserContext["newCDPSession"]>> | undefined;
  try {
    session = await page.context().newCDPSession(page);
    const view = (await session.send("Page.getLayoutMetrics")).cssVisualViewport;
    const take = async (scale: number) => Buffer.from((await session!.send("Page.captureScreenshot", {
      format: "jpeg", quality: 70, captureBeyondViewport: false,
      clip: { x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight, scale },
    })).data, "base64");
    let scale = Math.min(1, LONG / Math.max(view.clientWidth, view.clientHeight, 1));
    let shot = await take(scale);
    // On a dense screen one page pixel is two or three in the picture: measure what came back and take it again smaller.
    const size = jpegSize(shot), long = size ? Math.max(size.width, size.height) : 0;
    if (long > LONG) { scale *= LONG / (long + 1); shot = await take(scale); }
    return shot;
  } catch {
    // Chrome would not take it that way: the plain picture is better than none when it is small enough.
    try {
      const shot = await page.screenshot({ type: "jpeg", quality: 70, scale: "css", timeout: 8000 });
      const size = jpegSize(shot);
      return size && Math.max(size.width, size.height) <= LONG ? shot : null;
    } catch { return null; }
  } finally {
    await session?.detach().catch(() => {});
  }
}

export const isCrash = (e: unknown) => /Page crashed|Target crashed/i.test(String((e as Error)?.message ?? e));
export function browserStatus(botId: string) {
  const page = pages.get(botId);
  const open = !!page && !page.isClosed();
  return { open, url: open ? page!.url() : "", headed, hasShot: shots.has(botId), recording: recordingStatus() };
}

/** Switch between the hidden browser and a visible window the user can sign in with. Same profile, same tabs. */
export async function setHeaded(want: boolean, relaunch = false): Promise<void> {
  if (want === headed && ctx && !relaunch) return;
  const urls = [...pages.entries()].filter(([, p]) => !p.isClosed()).map(([id, p]) => [id, p.url()] as const);
  switching++;
  try {
    await closeContext();
    headed = want;
    for (const [id, url] of urls) {
      const page = await pageFor(id);
      if (/^https?:/.test(url)) await page.goto(url, { waitUntil: "domcontentloaded" }).catch(() => {});
      await capture(id);
    }
    if (want && !urls.length) await context();
  } finally {
    switching--;
    touch();
  }
}
// Above zero while the browser is being relaunched with its tabs, when it briefly has none.
let switching = 0;

/** Whether the visible window can be opened for this Bot's page now: nobody has it open, and no other Bot would lose what it is doing. */
export function canShow(botId: string): boolean {
  const inUse = (id: string) => busy.has(id) || (pages.get(id)?.isClosed() === false && Date.now() - (lastActive.get(id) ?? 0) < 120_000);
  return !headed && !recording && switching === 0 && ![...new Set([...pages.keys(), ...busy.keys()])].some((id) => id !== botId && inUse(id));
}
/**
 * Shows this Bot's page in the visible window until the person has passed the robot check on it, then hides the
 * browser again. Nothing here touches the check. What the page said once it was passed comes back too (`text`), in
 * case the site asks again afterwards. "closed": the person shut the window themselves, perhaps having passed it.
 */
export async function showForCheck(botId: string, signal: AbortSignal, max = 5 * 60_000): Promise<{ end: "passed" | "closed" | "late"; text?: string; url?: string }> {
  const until = Date.now() + max;
  let end: "passed" | "closed" | "late" = "late", text: string | undefined, url: string | undefined;
  await setHeaded(true);
  try {
    const page = pages.get(botId);
    await page?.bringToFront().catch(() => {});
    for (let clear = 0; Date.now() < until && !signal.aborted;) {
      await new Promise((r) => setTimeout(r, 1200));
      if (!page || page.isClosed() || !headed) { end = "closed"; break; }
      const check = await robotCheck(page);
      // Twice in a row: a check is off the page for a moment while the next part of it, or the page itself, loads.
      clear = (check && check.kind !== "box") || !(await within(2000, page.evaluate(() => document.readyState !== "loading"))) ? 0 : clear + 1;
      if (clear < 2 || !(await arrived(page, 4000))) continue;
      await settled(page);
      if (await robotCheck(page).then((c) => c && c.kind !== "box")) { clear = 0; continue; }
      end = "passed"; url = page.url();
      text = await snapshot(page).catch(() => undefined);
      break;
    }
  } finally {
    if (headed) await setHeaded(false);
  }
  return { end, text, url };
}

// --- Teach a task --------------------------------------------------------------------------
// The user demonstrates a workflow in the visible browser while a small script in the page notes each
// click and each field they fill. This records the user, so: values of password, code and payment fields
// are never captured; addresses lose their query strings; everything passes the vault scrubber; and the
// steps are shown to the user before any model sees them. The recorder lives only in that browser session:
// finishing relaunches the browser without it.
export type Step = { type: "goto" | "click" | "type" | "press"; label?: string; what?: string; value?: string | null; url?: string; key?: string };
let recording: { botId: string; steps: Step[]; started: number } | null = null;
const MAX_STEPS = 300, MAX_MS = 10 * 60_000;

const RECORDER = `(() => {
  if (window.__bcRec) return; window.__bcRec = true;
  const secret = (el) => el.type === "password" || /^cc-|one-time-code|password/.test(el.autocomplete || "") || /card.?num|cvv|cvc|security.?code|passw|otp|token|secret/i.test((el.name || "") + " " + (el.id || ""));
  const label = (el) => String(el.getAttribute("aria-label") || el.innerText || el.placeholder || el.name || el.title || el.alt || el.tagName.toLowerCase()).replace(/\\s+/g, " ").trim().slice(0, 80);
  const kind = (el) => el.tagName === "A" ? "link" : el.tagName === "BUTTON" || el.getAttribute("role") === "button" || el.type === "submit" ? "button" : el.tagName.toLowerCase();
  document.addEventListener("click", (e) => {
    const el = e.target && e.target.closest && e.target.closest("a,button,[role=button],[role=link],[role=tab],[role=menuitem],input[type=submit],input[type=checkbox],input[type=radio],summary");
    if (el) window.__bcRecord({ type: "click", what: kind(el), label: label(el) });
  }, true);
  document.addEventListener("change", (e) => {
    const el = e.target;
    if (!el || !el.matches || !el.matches("input,textarea,select") || el.type === "checkbox" || el.type === "radio") return;
    window.__bcRecord({ type: "type", label: label(el), value: secret(el) ? null : String(el.tagName === "SELECT" ? (el.selectedOptions[0] || {}).text : el.value).slice(0, 200) });
  }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target && e.target.matches && e.target.matches("input")) window.__bcRecord({ type: "press", key: "Enter" }); }, true);
})()`;

const bare = (url: string) => { try { const u = new URL(url); return u.origin + u.pathname; } catch { return ""; } };
function note(step: Step) {
  if (!recording || recording.steps.length >= MAX_STEPS || Date.now() - recording.started > MAX_MS) return;
  const clean = (v: unknown) => (typeof v === "string" ? scrubSecrets(v).slice(0, 200) : undefined);
  const s: Step = { type: step.type, label: clean(step.label), what: clean(step.what), key: clean(step.key), url: step.url ? bare(step.url) : undefined,
    value: step.value === null ? null : clean(step.value) };
  const last = recording.steps[recording.steps.length - 1];
  if (s.type === "goto" && (!s.url || (last?.type === "goto" && last.url === s.url))) return;
  recording.steps.push(s);
}
async function installRecorder(c: BrowserContext) {
  await c.exposeBinding("__bcRecord", (_source, step: Step) => { if (step && ["click", "type", "press"].includes(step.type)) note(step); });
  await c.addInitScript(RECORDER);
  const watch = (p: Page) => p.on("framenavigated", (f) => { if (f === p.mainFrame() && /^https?:/.test(f.url())) note({ type: "goto", url: f.url() }); });
  c.pages().forEach(watch);
  c.on("page", watch);
}
export async function startRecording(botId: string) {
  recording = { botId, steps: [], started: Date.now() };
  await setHeaded(true, true);
  await pageFor(botId);
}
/** Stop recording and return what was captured. The browser is relaunched hidden, without the recorder. */
export async function stopRecording(): Promise<{ botId: string; steps: Step[] } | null> {
  const r = recording;
  recording = null;
  await setHeaded(false, true);
  return r ? { botId: r.botId, steps: r.steps } : null;
}
export const recordingStatus = () => (recording ? { botId: recording.botId, steps: recording.steps.length, started: recording.started } : null);

export async function closePage(botId: string) {
  shots.delete(botId);
  popups.delete(botId); said.delete(botId);
  const page = pages.get(botId);
  pages.delete(botId);
  lastActive.delete(botId);
  if (page && !page.isClosed()) await page.close().catch(() => {});
}
export async function shutdownBrowser() { await closeContext(); }

// --- Closing an idle browser ---------------------------------------------------------------
// Chrome and every Bot's tab used to stay open for the life of the server, with whatever page a routine
// left loaded still running. A tab nobody has used for IDLE_MIN minutes is closed, and when none is left
// the browser itself is closed, so the Chrome process exits. Cookies are saved on that close (closeContext),
// so sign-ins survive; the next browser tool launches it again.
// Nothing is closed while the user has the visible window ("Take control"), while a recording is in
// progress, while a launch is pending, or while any Bot is working.
const idleMin = Number(process.env.BOTCLAW_BROWSER_IDLE_MIN);
export const IDLE_MIN = Number.isFinite(idleMin) && idleMin > 0 ? idleMin : 10;
const IDLE_MS = IDLE_MIN * 60_000;

type Running = {
  isRunning: (botId: string) => boolean;
  anyRunning: () => boolean;
  /** Called after tabs were closed, so the interface can show that no page is open any more. */
  onClosed?: () => void;
};
let sweeping = false;

async function sweepIdle(running: Running) {
  if (sweeping) return;
  sweeping = true;
  let closed = false;
  try {
    // A Bot at work is using its tab even when one step takes a long time: its idle time starts when it stops.
    for (const id of pages.keys()) if (running.isRunning(id)) touch(id);
    const hold = () => headed || !!recording || !!launching || !!closing || switching > 0 || busy.size > 0 || running.anyRunning();
    if (!ctx || hold()) return;
    const now = Date.now();
    for (const id of [...pages.keys()]) {
      // A tab with no time against it counts as just used, never as expired.
      if (now - (lastActive.get(id) ?? now) < IDLE_MS) continue;
      await closePage(id);
      closed = true;
      if (hold()) return;   // something started while the tab was closing
    }
    if (!ctx || pages.size > 0 || Date.now() - lastUse < IDLE_MS || hold()) return;
    await closeContext();
    console.log(`[browser] ${new Date().toISOString()} closed after ${IDLE_MIN} minutes with no use; it opens again when a Bot next needs it`);
  } catch (e) {
    console.warn(`[browser] ${new Date().toISOString()} idle check failed: ${String((e as Error)?.message ?? e)}`);
  } finally {
    sweeping = false;
    if (closed) try { running.onClosed?.(); } catch {}
  }
}

/** Start closing idle tabs and the idle browser. The caller says which Bots are working (agent.ts imports this file's users, so it cannot be imported here). */
export function startIdleSweeper(running: Running) {
  setInterval(() => void sweepIdle(running), Math.min(60_000, IDLE_MS / 2)).unref();
}

// --- Waiting for a page, and what stands in its way ----------------------------------------

/** No longer than `ms` for this; null if it took longer or failed. A page that hangs must not hang the Bot. */
function within<T>(ms: number, work: Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([work.catch(() => null), new Promise<null>((r) => { timer = setTimeout(() => r(null), ms); })]).finally(() => clearTimeout(timer));
}

/**
 * Waits, a few seconds at most, until what the page says has stopped changing. Most shops and apps are built
 * by script after they "load", and a page read at that moment is a title and little else. (Waiting for the
 * network to go quiet does not work: many pages never stop talking.)
 */
export async function settled(page: Page, max = 6000): Promise<void> {
  const end = Date.now() + max;
  let last = "", since = Date.now();
  await page.waitForTimeout(250).catch(() => {});
  while (Date.now() < end) {
    const now = await within(2000, page.evaluate(() => {
      const text = document.body?.innerText ?? "";
      return { mark: `${text.length}/${document.getElementsByTagName("*").length}/${location.href}`, words: text.trim().length, loading: document.readyState === "loading" };
    }));
    if (page.isClosed()) return;
    if (!now || now.mark !== last) { last = now?.mark ?? ""; since = Date.now(); }
    // A page with almost nothing on it is given longer: its content is usually still on its way.
    else if (!now.loading && Date.now() - since >= (now.words >= 300 ? 500 : 1200)) return;
    await page.waitForTimeout(200).catch(() => {});
  }
}

/**
 * Some shops send an outline first (a header, a footer, no title) and ask for the page itself afterwards, which takes
 * seconds: read too early, it looks like an empty page. Waits until the page has come, or a robot check in its place.
 * False when neither did.
 */
export async function arrived(page: Page, max = 10_000): Promise<boolean> {
  const end = Date.now() + max;
  let done = 0;
  for (;;) {
    const now = await within(2000, page.evaluate(() => ({
      outline: document.contentType === "text/html" && !document.title.trim() && document.scripts.length > 3 && (document.body?.innerText.trim().length ?? 0) < 1500,
      loaded: document.readyState === "complete",
    })));
    if (!now?.outline || page.isClosed() || await robotCheck(page)) return true;
    // Everything was loaded and it still has no title some seconds later: nothing more is coming.
    if (now.loaded && !done) done = Date.now();
    if (Date.now() >= end || (done && Date.now() - done > 4000)) return false;
    await page.waitForTimeout(400).catch(() => {});
  }
}

// What a site shows a visitor it takes for a program, instead of its page. The Bot never tries to get past
// one: it is told what it is looking at, and that only the person can pass it, in the visible window.
// `over`: the check lies over a page that had arrived by then, so what the page says can be read, though not used.
export type Check = { kind: "check" | "refused" | "box"; what: string; passes?: boolean; over?: boolean };
const OVERLAY = "a check over the page, shown to visitors it takes for a program";
const CAPTCHA_FRAME = /google\.com\/recaptcha\/|recaptcha\.net\/recaptcha\/|hcaptcha\.com\/|challenges\.cloudflare\.com\/|captcha-delivery\.com\/|arkoselabs\.com\/|funcaptcha\.com\/|geetest\.com\//i;
const SLIDER_FRAME = /_____tmd_____|\/punish[?/]|x5secdata=/i;
const CHECK = `(() => {
  const title = document.title || "", url = location.href;
  const text = (document.body && document.body.innerText || "").slice(0, 6000), short = text.trim().length < 1500;
  const has = (sel) => { try { return !!document.querySelector(sel); } catch { return false; } };
  const shown = (sel) => { try { return [...document.querySelectorAll(sel)].some((e) => { const r = e.getBoundingClientRect(); return r.width > 120 && r.height > 40; }); } catch { return false; } };
  // A shop keeps its slider's parts in every page, out of sight, in case it wants them: only one that is drawn counts.
  const drawn = (sel) => { try { return [...document.querySelectorAll(sel)].some((e) => { const r = e.getBoundingClientRect(), st = getComputedStyle(e);
    return r.width > 20 && r.height > 15 && st.visibility !== "hidden" && st.display !== "none" && Number(st.opacity) > 0.05; }); } catch { return false; } };
  if (/^just a moment/i.test(title) || has("#challenge-running, #cf-challenge-running, #challenge-stage, #challenge-form, .cf-browser-verification, #cf-wrapper #challenge-error-title")
    || /checking (if the site connection is secure|your browser before accessing)|verifying you are human\\. this may take a few seconds/i.test(text))
    return { kind: "check", what: "Cloudflare is checking the browser", passes: true };
  if (/_____tmd_____|\\/punish[?/]|x5secdata=/i.test(url) || drawn("#nc_1_wrapper, #nc_1_n1z, .nc-container, .nc_wrapper, .baxia-dialog, #baxia-dialog-content, #baxia-punish")
    || short && /slide to (verify|complete)|please slide to verify|unusual traffic from your network|drag the slider/i.test(text))
    return { kind: "check", what: "${OVERLAY}", over: !short && !!title.trim() };
  if (has("#px-captcha, .px-captcha-container") || short && /press (&|and) hold/i.test(text)) return { kind: "check", what: "a press-and-hold check" };
  if (/\\/sorry\\/index|\\/sorry\\//.test(url) && /unusual traffic/i.test(text)) return { kind: "check", what: "Google's unusual-traffic check" };
  if (short && /enter the characters you see|type the characters you see in this image/i.test(text)) return { kind: "check", what: "a picture of letters to type" };
  const box = shown('iframe[src*="/recaptcha/"]:not([src*="size=invisible"]), iframe[src*="hcaptcha.com"], iframe[src*="challenges.cloudflare.com"], iframe[src*="captcha-delivery.com"], iframe[src*="arkoselabs.com"], iframe[src*="funcaptcha.com"], iframe[src*="geetest.com"]');
  const form = has("input[type=password], input[type=email], input[type=text], input:not([type]), textarea");
  if (short && (box && !form || /verify (that )?you(('| a)re| are) (a )?human|are you a (robot|human)|i('| a)m not a robot|unusual traffic|automated (access|queries|requests)|complete the (security check|captcha)|pardon our interruption|prove you('| a)re (not a robot|human)|bot (detection|protection)|human verification/i.test(title + " " + text)))
    return { kind: "check", what: box ? "a CAPTCHA" : "a check that the visitor is a person" };
  if (short && (/^(access denied|403 forbidden|forbidden|blocked|attention required)/i.test(title.trim()) || /access (to this page has been )?denied|you have been blocked|you don('|’)t have permission to access|request (was |has been )?blocked|sorry, you have been blocked|error 1020|error 1015/i.test(text)))
    return { kind: "refused", what: (title.trim() || "Access denied").slice(0, 80) };
  if (box) return { kind: "box", what: "a CAPTCHA box" };
  return null;
})()`;
/** What stands between the Bot and this page, if anything: a robot check, a refusal, or a CAPTCHA box inside a form. */
export async function robotCheck(page: Page): Promise<Check | null> {
  const found = await within(3000, page.evaluate(CHECK) as Promise<Check | null>);
  if (found && found.kind !== "box") return found;
  // The slider some shops put over the page lives in a frame of its own. The same shops also run a check out of
  // sight in such a frame on a first visit, with the page itself there in full: only a frame that is drawn counts.
  for (const f of page.frames()) {
    if (f === page.mainFrame() || !SLIDER_FRAME.test(f.url())) continue;
    const box = await within(1500, (async () => (await f.frameElement()).boundingBox())()).catch(() => null);
    if (!box || box.width <= 120 || box.height <= 40) continue;
    const over = await within(2000, page.evaluate(() => !!document.title.trim() && (document.body?.innerText.trim().length ?? 0) >= 1500));
    return { kind: "check", what: OVERLAY, over: !!over };
  }
  return found ?? null;
}

/** One more window-height down or up the page (or to its end or its top), by whatever on it scrolls. False if nothing moved. */
export async function scrollPage(page: Page, to: "down" | "up" | "bottom" | "top", screens = 1): Promise<boolean> {
  let moved = false;
  for (let i = 0; i < (to === "down" || to === "up" ? screens : 1); i++) {
    const did = await within(4000, page.evaluate((dir) => {
      const can = (el: Element) => el.scrollHeight > el.clientHeight + 20;
      const doc = document.scrollingElement ?? document.documentElement;
      let box: Element = doc;
      if (!can(doc)) {
        // The page itself does not scroll: an app with a list of its own in the middle. Take the largest such part in view.
        let best = 0;
        for (const el of document.querySelectorAll("*")) {
          if (!can(el) || !/auto|scroll|overlay/.test(getComputedStyle(el).overflowY)) continue;
          const r = el.getBoundingClientRect(), area = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
          if (area > best) { best = area; box = el; }
        }
      }
      const before = box.scrollTop, step = Math.round((box === doc ? innerHeight : box.clientHeight) * 0.85);
      box.scrollTo({ top: dir === "top" ? 0 : dir === "bottom" ? box.scrollHeight : before + (dir === "down" ? step : -step), behavior: "instant" });
      return Math.abs(box.scrollTop - before) > 2;
    }, to));
    if (!did) break;
    moved = true;
    await page.waitForTimeout(350).catch(() => {}); // pictures and further rows load as they come into view
  }
  return moved;
}

/** A browser failure in plain words. Playwright's own say which call failed and list everything it tried. */
export function plainError(e: unknown): Error {
  const raw = String((e as Error)?.message ?? e);
  const ours = !((e as Error)?.name === "TimeoutError" || /^(page|locator|frame|keyboard|mouse|elementHandle|jsHandle|browserContext|browser|browserType|cdpSession)\.\w+: /i.test(raw) || /\nCall log:/.test(raw));
  if (ours) return e instanceof Error ? e : new Error(raw);
  if (isCrash(e)) return new Error("The browser tab crashed. It has been replaced by a new one: open the page again with browser_open.");
  const net = /net::(ERR_[A-Z0-9_]+)/.exec(raw)?.[1];
  if (net) {
    if (net === "ERR_NAME_NOT_RESOLVED") return new Error("No site was found at that address. Check the spelling, and that this Mac is online.");
    if (net === "ERR_TUNNEL_CONNECTION_FAILED" || net === "ERR_PROXY_CONNECTION_FAILED") return new Error("The site could not be reached: it did not answer, there is no site by that name, or the address is on this Mac or the local network (blocked).");
    if (net === "ERR_INTERNET_DISCONNECTED" || net === "ERR_NETWORK_CHANGED") return new Error("This Mac seems to be offline, or its network changed just now. Try again in a moment.");
    if (net === "ERR_ABORTED") return new Error("The page stopped loading. The address may be a file to download and not a page: the browser does not download files.");
    if (net === "ERR_TOO_MANY_REDIRECTS") return new Error("The site sent the browser round in circles (too many redirects). It may need a sign-in or cookies it did not get.");
    if (/^ERR_(CERT|SSL|BAD_SSL)/.test(net)) return new Error("The site's security certificate is not valid, so the page was not opened.");
    if (/^ERR_BLOCKED_BY/.test(net)) return new Error("The page was blocked before it loaded.");
    if (/^ERR_(CONNECTION|TIMED_OUT|EMPTY_RESPONSE|ADDRESS_UNREACHABLE|HTTP2|QUIC|SOCKET|SPDY|INCOMPLETE|CONTENT_LENGTH|INVALID_(HTTP_)?RESPONSE)/.test(net)) {
      return new Error(`The site did not answer properly (${net.slice(4).toLowerCase().replace(/_/g, " ")}). It may be down, slow or turning visitors away; try once more later, or use another source.`);
    }
    if (net === "ERR_HTTP_RESPONSE_CODE_FAILURE") return new Error("The site answered with an error and no page at all. Usually there is no page at that address (any more): check it, or start from the site's home page.");
    return new Error(`The page could not be loaded (${net.slice(4).toLowerCase().replace(/_/g, " ")}).`);
  }
  if (/Download is starting/i.test(raw)) return new Error("That address is a file to download, not a page. The browser does not download files; the shell can (curl), when network access is on for this Bot.");
  if (/has been closed|Target closed|Browser closed|Protocol error.*closed/i.test(raw)) return new Error("The browser was closed or restarted while this ran (the person may have opened or closed the visible window). Read the page again with browser_read, or open it again.");
  if (/not attached|detached|Execution context was destroyed|Cannot find context|navigat(ed|ing)/i.test(raw) && !/Timeout/.test(raw)) return new Error("The page changed while this ran. Read it again with browser_read and use the new numbers.");
  if (/Timeout \d+ms exceeded/.test(raw)) {
    if (/goto|goBack|goForward|reload|waitForURL|waitForLoadState/i.test(raw.split("\n")[0])) return new Error("The page took more than 30 seconds to load and nothing of it had arrived. The site may be down or very slow; try once more later, or use another source.");
    return new Error("That did not work in time: the element may be hidden, covered or gone. Read the page again with browser_read and use the new numbers.");
  }
  if (/Malformed value|Cannot type text into input|not an <input>|does not have a role allowing|Element is not a <select>/i.test(raw)) return new Error("That element does not take this kind of value. Read the page again and pick the field itself.");
  const first = raw.split(/\n/)[0].replace(/^[\w.]+: /, "").replace(/^Error: /, "").slice(0, 300);
  return new Error(`The browser could not do that: ${first}`);
}

// --- What the model sees -------------------------------------------------------------------
// A text view of the page: its visible text, a numbered list of things that can be clicked or typed into, and
// the pictures on it. Password and payment fields are listed so the model knows they exist, but never their
// contents. The same script runs in the page and in each embedded frame, numbering on from where the last stopped.
// It also sees inside components that keep their content in an (open) shadow root, where much of a modern
// shop or app lives, and things that are clickable only because a script made them so (no link, no button).

type Part = {
  title: string; text: string; before: boolean; after: boolean; elements: string[]; unlisted: number; count: number;
  pictures: string[]; at: number; more: boolean; scrolls: boolean;
};
const SNAPSHOT = `((arg) => {
  const SEL = "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=combobox],[role=searchbox],[role=textbox],[contenteditable=''],[contenteditable=true],[contenteditable=plaintext-only]";
  const secret = (el) => /^(INPUT|TEXTAREA)$/.test(el.tagName) && (el.type === "password" || /^cc-|one-time-code|current-password|new-password/.test(el.autocomplete || "")
    || /card.?num|cvv|cvc|security.?code|passw/i.test((el.name || "") + " " + (el.id || "")));
  const squash = (s) => String(s || "").replace(/\\s+/g, " ").trim();
  const vh = innerHeight, vw = innerWidth;

  // Every element, in the order of the page, with what is inside open shadow roots where it stands.
  const all = [];
  (function walk(root) {
    for (const el of root.querySelectorAll("*")) {
      if (all.length >= 60000) return;
      all.push(el);
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  })(document);
  const above = (e) => e.parentElement || (e.getRootNode() instanceof ShadowRoot ? e.getRootNode().host : null);
  for (const el of all) if (el.hasAttribute("data-bc")) el.removeAttribute("data-bc");

  const label = (el) => {
    const tag = el.tagName;
    let t = squash(el.getAttribute("aria-label"));
    if (!t && el.getAttribute("aria-labelledby")) t = squash(el.getAttribute("aria-labelledby").split(/\\s+/).map((id) => { const n = (el.getRootNode().getElementById || document.getElementById.bind(document)).call(el.getRootNode(), id); return n ? n.innerText || n.textContent : ""; }).join(" "));
    if (!t && tag === "INPUT" && /^(submit|button|reset)$/.test(el.type)) t = squash(el.value);
    if (!t && /^(INPUT|SELECT|TEXTAREA)$/.test(tag)) t = squash(el.labels && el.labels[0] && el.labels[0].innerText) || squash(el.placeholder) || squash(el.name);
    if (!t && tag !== "SELECT") t = squash(el.innerText);
    if (!t) { const pic = el.querySelector && el.querySelector("img[alt]:not([alt='']), svg[aria-label], [title]"); t = squash(el.title || el.alt || (pic && (pic.getAttribute("alt") || pic.getAttribute("aria-label") || pic.getAttribute("title")))); }
    if (!t && /^svg$/i.test(tag)) t = squash(el.querySelector("title") && el.querySelector("title").textContent);
    if (!t && tag === "A") { try { const u = new URL(el.href); t = "(no label; goes to " + (u.host === location.host ? "" : u.host) + u.pathname.slice(0, 50) + ")"; } catch {} }
    return t.slice(0, 80);
  };

  // What can be clicked or typed into. A thing a script made clickable shows only by its pointer cursor: the
  // outermost element that has one, when no link or button is inside it or around it.
  const pointer = new WeakSet(), found = [];
  let scanned = 0;
  for (const el of all) {
    const std = el.matches(SEL);
    let st = null;
    if (!std) {
      if (++scanned > 25000 || /^(HTML|BODY|SCRIPT|STYLE|LINK|META|HEAD|BR|OPTION|IFRAME)$/.test(el.tagName)) continue;
      st = getComputedStyle(el);
      if (st.cursor !== "pointer") continue;
      pointer.add(el);
      const up = above(el);
      if (up && (pointer.has(up) || up.closest(SEL))) continue;
      if (el.querySelector(SEL)) continue;
    } else pointer.add(el);
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || el.disabled || el.type === "hidden" || r.right < 0 || r.left > vw) continue;
    st = st || getComputedStyle(el);
    if (st.visibility === "hidden" || st.display === "none") continue;
    const text = label(el);
    if (!std && !text) continue;
    // 0 to 5: in view or close to it before the rest; and among those, fields and buttons, then links in the
    // page's own content, then links in its menus, header and footer.
    found.push({ el, std, text, rank: (r.bottom > -vh * 0.5 && r.top < vh * 1.75 ? 0 : 3)
      + (el.tagName !== "A" ? 0 : el.closest("nav,header,footer,aside,[role=navigation],[role=banner],[role=contentinfo],[role=menu],[role=menubar]") ? 2 : 1) });
  }
  // When there are more than fit, the list keeps what matters most and stays in the order of the page. A shop's
  // menus alone can fill it, and then the product's own buttons would never be seen.
  let keep = found;
  if (found.length > arg.room) {
    const chosen = new Set();
    for (let rank = 0; rank < 6 && chosen.size < arg.room; rank++) for (const f of found) { if (chosen.size >= arg.room) break; if (f.rank === rank) chosen.add(f); }
    keep = found.filter((f) => chosen.has(f));
  }
  const elements = [];
  let n = arg.start;
  for (const { el, std, text } of keep) {
    el.setAttribute("data-bc", String(++n));
    const tag = el.tagName.toLowerCase(), role = el.getAttribute("role");
    const kind = !std ? "clickable" : role && tag !== "input" && tag !== "select" && tag !== "textarea" ? role
      : tag === "a" ? "link" : tag === "input" ? (/^(checkbox|radio|submit|button|reset|file|range|color|image)$/.test(el.type) ? (/^(submit|reset|image)$/.test(el.type) ? "button" : el.type) : (el.type || "text") + " field")
      : tag === "textarea" ? "text area" : tag === "select" ? "dropdown" : el.isContentEditable ? "text area" : tag;
    let extra = "";
    if (secret(el)) extra = " (sign-in or payment field: only the user can fill this)";
    else if (tag === "input" || tag === "textarea") { if (el.type === "checkbox" || el.type === "radio") extra = el.checked ? " (checked)" : ""; else if (el.value && !/^(submit|button|reset|file|image)$/.test(el.type)) extra = ' = "' + String(el.value).slice(0, 60) + '"'; }
    else if (tag === "select") {
      const opts = [...el.options].map((o) => squash(o.text).slice(0, 30)).filter(Boolean);
      extra = ' = "' + squash(el.selectedOptions[0] && el.selectedOptions[0].text).slice(0, 60) + '"' + (opts.length ? " (choices: " + opts.slice(0, 12).join(" | ") + (opts.length > 12 ? " | +" + (opts.length - 12) + " more" : "") + ")" : "");
    }
    if (/^true$/.test(el.getAttribute("aria-selected") || el.getAttribute("aria-checked") || el.getAttribute("aria-pressed") || "") || el.getAttribute("aria-current") && el.getAttribute("aria-current") !== "false") extra += " (selected)";
    if (el.getAttribute("aria-expanded") === "true") extra += " (open)";
    if (el.getAttribute("aria-disabled") === "true") extra += " (not available)";
    elements.push("[" + n + "] " + kind + ": " + (text || "(no label)") + extra);
  }

  // The text. The browser's own reading of a page (innerText) stops at every shadow root and every slot, so
  // the elements that have one inside them are read piece by piece here, each piece in its place, and
  // everything else is left to the browser.
  const pieced = new Set();
  for (const el of all) if (el.shadowRoot || el.tagName === "SLOT") for (let e = el; e && !pieced.has(e); e = above(e)) pieced.add(e);
  const read = (node) => {
    if (node.nodeType === 3) return node.nodeValue.replace(/\\s+/g, " ");
    if (node.nodeType !== 1 || /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|LINK|META|HEAD|TITLE)$/.test(node.tagName)) return "";
    if (node.tagName === "BR") return "\\n";
    const st = getComputedStyle(node);
    if (st.display === "none") return "";
    let out = "";
    if (!pieced.has(node)) out = st.visibility === "hidden" ? "" : node.innerText || "";
    else {
      const slotted = node.tagName === "SLOT" ? node.assignedNodes({ flatten: true }) : [];
      for (const k of node.shadowRoot ? node.shadowRoot.childNodes : slotted.length ? slotted : node.childNodes) out += read(k);
    }
    return /^(inline|inline-block|inline-flex|inline-grid|contents)$/.test(st.display) ? out : "\\n" + out + "\\n";
  };
  const text = (!document.body ? "" : pieced.size ? read(document.body) : document.body.innerText || "")
    .replace(/[ \\t\\u00a0]+/g, " ").replace(/ ?\\n ?/g, "\\n").replace(/\\n{3,}/g, "\\n\\n").trim();
  const doc = document.scrollingElement || document.documentElement;
  const sy = doc.scrollTop, range = Math.max(0, doc.scrollHeight - vh);
  // A long page is cut around what is in view, so scrolling shows the next part and not the first again.
  let from = 0;
  if (text.length > arg.textRoom && sy > 40) {
    const fixed = (el) => { for (let e = el; e && e !== document.body; e = e.parentElement) { const p = getComputedStyle(e).position; if (p === "fixed" || p === "sticky") return true; } return false; };
    let line = "";
    for (const fy of [0.22, 0.34, 0.48, 0.12]) { for (const fx of [0.5, 0.3, 0.7]) {
      let e = document.elementFromPoint(vw * fx, vh * fy);
      if (!e || fixed(e)) continue;
      while (e && e !== document.body && squash(e.innerText).length < 24 && e.parentElement && e.parentElement.getBoundingClientRect().top > -vh * 0.5) e = e.parentElement;
      if (!e || e === document.body || e === document.documentElement || e.getBoundingClientRect().top < -vh * 0.5) continue;
      const first = (e.innerText || "").trim().split("\\n")[0].replace(/[ \\t\\u00a0]+/g, " ").trim().slice(0, 50);
      if (first.length >= 12) { line = first; break; }
    } if (line) break; }
    const guess = Math.round(text.length * sy / Math.max(1, doc.scrollHeight));
    let at = -1;
    for (let i = line ? text.indexOf(line) : -1; i !== -1; i = text.indexOf(line, i + 1)) if (at === -1 || Math.abs(i - guess) < Math.abs(at - guess)) at = i;
    from = Math.max(0, Math.min((at === -1 ? guess : at) - 1500, text.length - arg.textRoom));
  }

  // Pictures of some size, nearest the view first: what each is of, and where it comes from so it can be fetched.
  const pictures = [];
  if (arg.pictures) {
    const pics = [];
    for (const el of all) {
      if (el.tagName !== "IMG") continue;
      const r = el.getBoundingClientRect();
      if (r.width < 80 || r.height < 80 || r.right < 0 || r.left > vw) continue;
      const src = el.currentSrc || el.src || "", alt = squash(el.alt || el.title).slice(0, 100);
      if (!alt && (r.width < 160 || r.height < 160)) continue;
      pics.push({ far: r.bottom < 0 ? -r.bottom : r.top > vh ? r.top - vh : 0, line: "- " + (alt ? '"' + alt + '"' : "(no description)") + " " + Math.round(r.width) + "×" + Math.round(r.height) + (/^https?:/.test(src) && src.length <= 300 ? " " + src : "") });
    }
    const seen = new Set();
    for (const p of pics.sort((a, b) => a.far - b.far)) { if (pictures.length >= arg.pictures) break; if (!seen.has(p.line)) { seen.add(p.line); pictures.push(p.line); } }
  }
  return { title: document.title, text: text.slice(from, from + arg.textRoom), before: from > 0, after: from + arg.textRoom < text.length, elements, unlisted: found.length - keep.length, count: n - arg.start,
    pictures, at: range > 40 ? Math.round(100 * sy / range) : 0, more: range > 40 && sy < range - 40, scrolls: range > 40 };
})`;

const MAX_ELEMENTS = 200, MAX_TEXT = 12_000;

/** The embedded frames worth reading: in view, of some size, and not a CAPTCHA (those are the person's). */
async function framesWorthReading(page: Page): Promise<Frame[]> {
  const size = page.viewportSize();
  const out: Frame[] = [];
  for (const frame of page.frames().slice(1, 40)) {
    if (out.length >= 5) break;
    if (frame.isDetached() || CAPTCHA_FRAME.test(frame.url()) || SLIDER_FRAME.test(frame.url())) continue;
    const box = await within(1500, (async () => (await (await frame.frameElement()).boundingBox()))());
    if (!box || box.width < 120 || box.height < 40) continue;
    if (box.y + box.height < 0 || (size && box.y > size.height * 1.5)) continue;
    out.push(frame);
  }
  return out;
}
const frameHost = (frame: Frame) => { try { const u = new URL(frame.url()); return /^https?:$/.test(u.protocol) ? u.hostname : ""; } catch { return ""; } };

export async function snapshot(page: Page): Promise<string> {
  const read = (frame: Frame, arg: { start: number; room: number; textRoom: number; pictures: number }, ms: number) =>
    within(ms, frame.evaluate(`${SNAPSHOT}(${JSON.stringify(arg)})`) as Promise<Part>);
  const s = await read(page.mainFrame(), { start: 0, room: MAX_ELEMENTS, textRoom: MAX_TEXT, pictures: 12 }, 12_000);
  if (!s) throw new Error("The page is not answering (it may be busy or frozen). Try browser_read again in a moment, or open the page again.");
  const where = !s.scrolls ? "" : s.at <= 0 ? "Showing: the top of the page; there is more below (browser_scroll)." : !s.more ? "Showing: the end of the page." : `Showing: about ${s.at}% of the way down the page; there is more below (browser_scroll).`;
  const out = [
    `Page: ${s.title}`, `Address: ${page.url()}`, ...(where ? [where] : []), "",
    "--- Text on the page ---",
    (s.before ? "[the text above this point is left out: scroll up to read it]\n" : "") + s.text + (s.after ? "\n[the text goes on: scroll down with browser_scroll to read further]" : ""), "",
  ];
  const elements = [...s.elements];
  let count = s.count, unlisted = s.unlisted;
  const pageHost = frameHost(page.mainFrame());
  for (const frame of await framesWorthReading(page).catch(() => [])) {
    const f = await read(frame, { start: count, room: Math.max(0, Math.min(40, MAX_ELEMENTS + 40 - count)), textRoom: 3000, pictures: 0 }, 3000);
    if (!f || (!f.text.trim() && !f.elements.length)) continue;
    const host = frameHost(frame), from = host && host !== pageHost ? `a part of the page that comes from ${host}` : "an embedded part of the page";
    if (f.text.trim()) out.push(`--- Text in ${from} ---`, f.text + (f.after ? "\n[cut]" : ""), "");
    if (f.elements.length) elements.push(`In ${from}:`, ...f.elements);
    count += f.count; unlisted += f.unlisted;
  }
  out.push("--- Things you can click or type into (use the number as ref) ---", elements.join("\n") || "(none found)");
  if (unlisted > 0) out.push(`[${unlisted} more are not listed, those furthest from what is in view. Scroll to bring others into the list.]`);
  if (s.pictures.length) out.push("", "--- Pictures on the page (what each shows, its size, its address) ---", s.pictures.join("\n"));
  return out.join("\n");
}

/** The element a ref from the last page summary stands for, in the page or in one of its frames; null when it is gone. */
export async function findRef(page: Page, ref: number): Promise<{ loc: Locator; frame: Frame } | null> {
  for (const frame of page.frames()) {
    if (frame.isDetached()) continue;
    const loc = frame.locator(`[data-bc="${ref}"]`).first();
    if (await loc.count().catch(() => 0)) return { loc, frame };
  }
  return null;
}

/** True when the element is a sign-in or payment field. The Bot must never type into these. */
export async function isSecretField(loc: Locator): Promise<boolean> {
  return loc.evaluate((el: any) =>
    /^(INPUT|TEXTAREA)$/.test(el.tagName) && (el.type === "password" || /^cc-|one-time-code|current-password|new-password/.test(el.autocomplete || "")
    || /card.?num|cvv|cvc|security.?code|passw/i.test((el.name || "") + " " + (el.id || ""))));
}

/**
 * Before a Bot clicks: a link or a form that asks for a new tab is told to use this one. The Bot has one tab,
 * and what a new one loads would be thrown away with it (every product link of some shops opens a new tab).
 * A new tab that a script opens is not caught here; pageFor closes it and the step goes to its address.
 */
export async function keepInTab(loc: Locator): Promise<void> {
  await loc.evaluate((el: Element) => {
    const up = (e: Element | null): Element | null => (e ? e.parentElement ?? ((e.getRootNode() as ShadowRoot).host ?? null) : null);
    const elsewhere = (t: string | null) => !!t && !/^_(self|parent|top)$/i.test(t) && !document.querySelector(`iframe[name="${CSS.escape(t)}"], frame[name="${CSS.escape(t)}"]`);
    const base = document.querySelector("base[target]")?.getAttribute("target") ?? null;
    for (let e: Element | null = el; e; e = up(e)) {
      if ((e.tagName === "A" || e.tagName === "AREA") && e.hasAttribute("href")) {
        if (elsewhere(e.getAttribute("target") ?? base)) e.setAttribute("target", "_top");
        return;
      }
      if (e.tagName === "FORM") {
        if (elsewhere(e.getAttribute("target") ?? base)) e.setAttribute("target", "_top");
        return;
      }
      if ((e.tagName === "BUTTON" || e.tagName === "INPUT") && elsewhere(e.getAttribute("formtarget"))) e.setAttribute("formtarget", "_top");
    }
  }).catch(() => {});
}

/** Type a login into the sign-in fields of the current page and submit it. Handles username-then-password pages. */
export async function fillLogin(page: Page, username: string, password: string): Promise<"submitted" | "username-only"> {
  const pw = page.locator('input[type="password"]:visible').first();
  const user = page.locator([
    'input[type="email"]:visible', 'input[autocomplete="username"]:visible', 'input[name*="user" i]:visible', 'input[name*="email" i]:visible',
    'input[name*="login" i]:visible', 'input[id*="user" i]:visible', 'input[id*="email" i]:visible', 'input[type="text"]:visible',
  ].join(", ")).first();
  const hasUser = (await user.count()) > 0;
  if (hasUser) await user.fill(username);
  if ((await pw.count()) === 0) {
    if (!hasUser) throw new Error("No sign-in fields were found on this page.");
    await user.press("Enter");
    await pw.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
  }
  if ((await pw.count()) === 0) return "username-only";
  await pw.fill(password);
  await pw.press("Enter");
  return "submitted";
}
