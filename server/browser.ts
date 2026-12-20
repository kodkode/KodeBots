import http from "node:http";
import net from "node:net";
import dns from "node:dns/promises";
import fs from "node:fs";
import path from "node:path";
import type { BrowserContext, Page } from "playwright-core";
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
// Chrome forgets session-only cookies whenever it closes, and many sites keep a sign-in in one. They are
// saved here (owner-only, outside the workspace) on every close and put back on the next launch, so a
// sign-in survives "Hand back" and app restarts.
const COOKIES = path.join(DATA_DIR, "browser-cookies.json");

async function saveCookies(c: BrowserContext) {
  try {
    fs.writeFileSync(COOKIES, JSON.stringify(await c.cookies()), { mode: 0o600 });
    fs.chmodSync(COOKIES, 0o600);
  } catch {}
}
async function restoreCookies(c: BrowserContext) {
  try { await c.addCookies(JSON.parse(fs.readFileSync(COOKIES, "utf8"))); } catch {}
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
// anything on this Mac or the local network, and connects to the address it checked, so redirects,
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
// without a real account. Nothing is fetched for it and the proxy's rules are unchanged.
export const TEST_SITE = process.env.BOTCLAW_TEST_PAGES === "1" ? "login.botclaw-test.example" : null;
const TEST_PAGE = `<!doctype html><title>Test sign-in</title><body><h1>Sign in to Test Site</h1>
<form id="f"><input type="email" name="email" placeholder="Email"><input type="password" name="password" placeholder="Password">
<button>Continue</button></form><script>document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault();
const d = new FormData(e.target); document.body.innerHTML = "<h1>Welcome</h1><p>Signed in as " + d.get("email") + ". Your password is " + d.get("password") + "</p>"; });</script>`;

/** Resolve a hostname to one public address, or throw. The caller connects to exactly this address. */
export async function resolvePublic(hostname: string): Promise<{ address: string; family: number }> {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (TEST_SITE && host === TEST_SITE) return { address: "203.0.113.1", family: 4 };
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("local addresses are blocked");
  }
  const addrs = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await dns.lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => ipBlocked(a.address))) throw new Error("local addresses are blocked");
  return addrs[0];
}

let proxyPort = 0;
async function startProxy(): Promise<number> {
  if (proxyPort) return proxyPort;
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "");
      if (url.protocol !== "http:") throw new Error("unsupported");
      const target = await resolvePublic(url.hostname);
      const headers = { ...req.headers };
      delete headers["proxy-connection"];
      const upstream = http.request({
        host: target.address, family: target.family, port: url.port || 80, method: req.method,
        path: url.pathname + url.search, headers,
      }, (up) => { res.writeHead(up.statusCode ?? 502, up.headers); up.pipe(res); });
      upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      req.pipe(upstream);
    } catch {
      res.writeHead(403, { "content-type": "text/plain" }).end("Blocked by KodeBots: this address is not reachable from a Bot's browser.");
    }
  });
  server.on("connect", async (req, socket) => {
    socket.on("error", () => {});
    try {
      const m = /^(.+):(\d+)$/.exec(req.url ?? "");
      if (!m) throw new Error("bad target");
      const target = await resolvePublic(m[1]);
      const up = net.connect({ host: target.address, family: target.family, port: Number(m[2]) }, () => {
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        up.pipe(socket); socket.pipe(up);
      });
      up.on("error", () => socket.destroy());
      socket.on("close", () => up.destroy());
    } catch {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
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
const popups = new Map<string, string>();
// When each Bot's tab was last used, and when the browser as a whole was. The idle sweeper reads these.
const lastActive = new Map<string, number>();
let lastUse = 0;
function touch(botId?: string) {
  lastUse = Date.now();
  if (botId) lastActive.set(botId, lastUse);
}

async function context(): Promise<BrowserContext> {
  if (closing) await closing;
  if (ctx) return ctx;
  launching ??= (async () => {
    const port = await startProxy();
    const { chromium } = await import("playwright-core");
    const c = await chromium.launchPersistentContext(PROFILE, {
      // The full build in both modes, so hidden and "Take control" windows are the same browser.
      channel: "chromium",
      headless: !headed,
      // "<-loopback>" removes Chrome's default of skipping the proxy for localhost.
      proxy: { server: `http://127.0.0.1:${port}`, bypass: "<-loopback>" },
      serviceWorkers: "block",
      acceptDownloads: false,
      viewport: headed ? null : { width: 1200, height: 800 },
      args: ["--disable-quic", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
    });
    c.setDefaultTimeout(15_000);
    c.setDefaultNavigationTimeout(30_000);
    // If the user closes the visible window themselves, go back to the hidden browser next time.
    c.on("close", () => { ctx = null; pages.clear(); lastActive.clear(); if (!closingOnPurpose) { headed = false; recording = null; } });
    await restoreCookies(c);
    if (recording) await installRecorder(c);
    if (TEST_SITE) await c.route(`https://${TEST_SITE}/**`, (route) => route.fulfill({ contentType: "text/html", body: TEST_PAGE }));
    ctx = c;
    touch();
    return c;
  })().finally(() => { launching = null; });
  return launching;
}

// A tab whose page process died stays "open" to Playwright, and every later goto on it fails at once with
// "Page crashed", even on a tiny page. Such a tab is dropped here, so the Bot's next step gets a new one.
const crashed = new WeakSet<Page>();

export async function pageFor(botId: string): Promise<Page> {
  touch(botId);
  const existing = pages.get(botId);
  if (existing && !existing.isClosed() && !crashed.has(existing)) return existing;
  if (existing) { pages.delete(botId); void existing.close().catch(() => {}); }
  const c = await context();
  // The first Bot takes the blank tab Chrome opens with; later Bots get their own.
  const spare = c.pages().find((p) => ![...pages.values()].includes(p) && p.url() === "about:blank");
  const page = spare ?? await c.newPage();
  // A click that opens a new tab would put content outside the approved page. Close it and report the address.
  page.on("popup", (popup) => { popups.set(botId, popup.url()); void popup.close().catch(() => {}); });
  page.on("dialog", (d) => void d.dismiss().catch(() => {}));
  page.on("crash", () => {
    crashed.add(page);
    console.warn(`[browser] ${new Date().toISOString()} tab crashed for Bot ${botId} at ${page.url()}; it will be replaced`);
  });
  pages.set(botId, page);
  touch(botId);
  return page;
}
export function takePopup(botId: string): string | undefined {
  const url = popups.get(botId);
  popups.delete(botId);
  return url;
}

export async function capture(botId: string): Promise<void> {
  const page = pages.get(botId);
  if (!page || page.isClosed()) return;
  touch(botId);
  try { shots.set(botId, await page.screenshot({ type: "jpeg", quality: 55, timeout: 5000 })); } catch {}
}
export const screenshot = (botId: string) => shots.get(botId);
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
    const hold = () => headed || !!recording || !!launching || !!closing || switching > 0 || running.anyRunning();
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

// --- What the model sees -------------------------------------------------------------------
// A text view of the page: its visible text plus a numbered list of things that can be clicked or typed
// into. Password and payment fields are listed so the model knows they exist, but never their contents.

const SNAPSHOT = `(() => {
  document.querySelectorAll("[data-bc]").forEach((e) => e.removeAttribute("data-bc"));
  const sel = "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio],[role=menuitem],[role=option],[contenteditable=true]";
  const secret = (el) => /^(INPUT|TEXTAREA)$/.test(el.tagName) && (el.type === "password" || /^cc-|one-time-code|current-password|new-password/.test(el.autocomplete || "")
    || /card.?num|cvv|cvc|security.?code|passw/i.test((el.name || "") + " " + (el.id || "")));
  const out = [];
  let n = 0;
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect(), st = getComputedStyle(el);
    if (r.width < 2 || r.height < 2 || st.visibility === "hidden" || st.display === "none" || el.disabled || el.type === "hidden") continue;
    if (++n > 200) break;
    el.setAttribute("data-bc", String(n));
    const tag = el.tagName.toLowerCase();
    const kind = tag === "a" ? "link" : tag === "input" ? (el.type || "text") + " field" : tag === "textarea" ? "text area" : tag === "select" ? "dropdown" : el.getAttribute("role") || tag;
    const label = (el.getAttribute("aria-label") || el.innerText || el.placeholder || el.name || el.title || el.alt || "").replace(/\\s+/g, " ").trim().slice(0, 80);
    let extra = "";
    if (secret(el)) extra = " (sign-in or payment field: only the user can fill this)";
    else if (tag === "input" || tag === "textarea") { if (el.type === "checkbox" || el.type === "radio") extra = el.checked ? " (checked)" : ""; else if (el.value) extra = ' = "' + String(el.value).slice(0, 60) + '"'; }
    else if (tag === "select") extra = ' = "' + (el.selectedOptions[0]?.text || "").slice(0, 60) + '"';
    out.push("[" + n + "] " + kind + ": " + (label || "(no label)") + extra);
  }
  const text = (document.body?.innerText || "").replace(/\\n{3,}/g, "\\n\\n");
  return { title: document.title, text: text.slice(0, 12000), cut: text.length > 12000, elements: out, more: n > 200 };
})()`;

export async function snapshot(page: Page): Promise<string> {
  const s = await page.evaluate(SNAPSHOT) as { title: string; text: string; cut: boolean; elements: string[]; more: boolean };
  return [
    `Page: ${s.title}`, `Address: ${page.url()}`, "",
    "--- Text on the page ---", s.text + (s.cut ? "\n[text cut at 12,000 characters]" : ""), "",
    "--- Things you can click or type into (use the number as ref) ---",
    s.elements.join("\n") || "(none found)", s.more ? "[only the first 200 are listed]" : "",
  ].join("\n");
}

/** True when the element is a sign-in or payment field. The Bot must never type into these. */
export async function isSecretField(page: Page, ref: number): Promise<boolean> {
  return page.locator(`[data-bc="${ref}"]`).first().evaluate((el: any) =>
    /^(INPUT|TEXTAREA)$/.test(el.tagName) && (el.type === "password" || /^cc-|one-time-code|current-password|new-password/.test(el.autocomplete || "")
    || /card.?num|cvv|cvc|security.?code|passw/i.test((el.name || "") + " " + (el.id || ""))));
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
