// Watching a web page or a connected app for something new: a routine of kind "watch".
//
// On an interval this Mac itself looks, with no model involved: it fetches the page (or calls one tool of a
// connected app), reduces what came back to lines of text, and compares them with the lines it saw last time.
// Only when a line is new does the routine run, and what is new reaches the Bot as outside data, the way a
// webhook's payload does. The rules:
// - A page is fetched plainly: no cookies, no sign-in, no JavaScript, public addresses only (the same guard as a
//   Bot's browser, with the connection pinned to the address that was checked), redirects followed by hand and
//   re-checked at each hop, at most 2 MB and 20 seconds. Never more often than every 15 minutes, five pages in all.
// - An app is read by calling one named tool with fixed arguments. That is a standing permission to call the tool
//   with no card, so it is allowed only for a tool this Bot already has "always allow" for, checked again at every
//   check, and it is set up on the Mac only.
// - Making the routine runs one check. If that fails the routine is not saved; what is there then counts as seen.
// - A failed check is not a change and never replaces what was seen. Nothing is checked while the Bot is working.
// - What was seen is kept as short fingerprints of the lines, in the database, so a restart starts no runs.
import http from "node:http";
import https from "node:https";
import net from "node:net";
import zlib from "node:zlib";
import { createHash } from "node:crypto";
import { all, get, hasRule, run } from "./db.ts";
import { resolvePublic } from "./browser.ts";
import { callTool, connectorsFor } from "./connectors.ts";
import { isRunning } from "./agent.ts";
import { runRoutine, type Routine } from "./scheduler.ts";

export type Watch = {
  target: "page" | "app"; url: string; connector: string; tool: string; args: Record<string, unknown>;
  minutes: number; contains: string;
};
type State = { lines?: string[]; checked?: number; error?: string; changed?: number };

export const MAX_PAGES = 5, PAGE_MINUTES = 15, APP_MINUTES = 10;
const MAX_BYTES = 2_000_000, MAX_LINES = 4000, MAX_HOPS = 5, PAYLOAD = 6000;

// Development only: one made-up host answered by a program on this Mac, so a changing page can be tested.
// "BOTCLAW_WATCH_TEST=watch.botclaw-test.example=127.0.0.1:8962". Without it every local address is refused.
const TEST = (() => {
  const m = /^([\w.-]+)=127\.0\.0\.1:(\d+)$/.exec(process.env.BOTCLAW_WATCH_TEST ?? "");
  return m ? { host: m[1].toLowerCase(), port: Number(m[2]) } : null;
})();

export const watchOf = (r: { trigger?: string }): Watch => {
  let t: Partial<Watch> = {};
  try { t = JSON.parse(r.trigger || "{}"); } catch {}
  return { target: t.target === "app" ? "app" : "page", url: t.url ?? "", connector: t.connector ?? "", tool: t.tool ?? "", args: t.args ?? {}, minutes: t.minutes ?? PAGE_MINUTES, contains: t.contains ?? "" };
};
const stateOf = (r: { watch_state?: string }): State => { try { return JSON.parse(r.watch_state || "{}"); } catch { return {}; } };
/** What the apps are told about a watch: when it last looked and whether that worked. Never what it saw. */
export const watchStatus = (r: { watch_state?: string }) => { const s = stateOf(r); return { checked: s.checked ?? null, error: s.error ?? "", changed: s.changed ?? null }; };

function pageUrl(text: string): URL {
  let u: URL;
  try { u = new URL(text); } catch { throw new Error("That is not a web address. It should start with https://"); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Only http and https addresses can be watched.");
  if (u.username || u.password) throw new Error("An address with a name or password in it cannot be watched.");
  return u;
}

/** A watch as it is stored: only the fields its target uses, each one checked. Throws with words for the person. */
export function cleanWatch(t: Partial<Watch>): Watch {
  const contains = (t.contains ?? "").trim().slice(0, 200);
  if (t.target === "app") {
    if (!t.connector || !t.tool) throw new Error("Choose the app and what to check in it.");
    const minutes = Math.round(t.minutes ?? APP_MINUTES);
    if (!(minutes >= APP_MINUTES && minutes <= 10080)) throw new Error(`An app is checked every ${APP_MINUTES} minutes at the most often.`);
    const args = t.args && typeof t.args === "object" && !Array.isArray(t.args) ? t.args : {};
    if (JSON.stringify(args).length > 4000) throw new Error("Those details are too long.");
    return { target: "app", url: "", connector: t.connector, tool: t.tool, args, minutes, contains };
  }
  const url = pageUrl((t.url ?? "").trim());
  url.hash = "";
  const minutes = Math.round(t.minutes ?? PAGE_MINUTES);
  if (!(minutes >= PAGE_MINUTES && minutes <= 10080)) throw new Error(`A web page is checked every ${PAGE_MINUTES} minutes at the most often.`);
  return { target: "page", url: url.href, connector: "", tool: "", args: {}, minutes, contains };
}
/** True when two watches look at the same thing, so what was seen still applies. */
export const sameTarget = (a: Watch, b: Watch) => a.target === b.target && a.url === b.url && a.connector === b.connector && a.tool === b.tool && JSON.stringify(a.args) === JSON.stringify(b.args);

/** How many web pages are watched across every routine, leaving one routine out. */
export const pagesWatched = (except = "") => all<{ id: string; trigger: string }>("SELECT id, trigger FROM routines WHERE kind = 'watch'").filter((r) => r.id !== except && watchOf(r).target === "page").length;

// --- Reading a page --------------------------------------------------------------------------

type Got = { body: string; type: string } | { redirect: string };
function once(url: URL, signal?: AbortSignal): Promise<Got> {
  return (async () => {
    const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    const test = !!TEST && host === TEST.host;
    const target = test ? { address: "127.0.0.1", family: 4 } : await resolvePublic(url.hostname);
    const secure = url.protocol === "https:" && !test;
    return new Promise<Got>((resolve, reject) => {
      // The connection goes to exactly the address that was checked; the name is sent only for the certificate.
      const req = (secure ? https : http).request({
        host: target.address, family: target.family, port: test ? TEST!.port : url.port || (secure ? 443 : 80),
        ...(secure && !net.isIP(host) ? { servername: host } : {}),
        method: "GET", path: url.pathname + url.search, timeout: 20_000, signal,
        headers: {
          host: url.host, "user-agent": "Mozilla/5.0 (compatible; page-watch)", "accept-language": "en",
          accept: "text/html,text/plain,application/json,application/xml;q=0.9,*/*;q=0.5", "accept-encoding": "identity",
        },
      }, (res) => {
        const status = res.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) { res.resume(); return resolve({ redirect: res.headers.location }); }
        if (status < 200 || status >= 300) { res.resume(); return reject(new Error(`The page answered ${status}.`)); }
        const type = String(res.headers["content-type"] ?? "text/html").toLowerCase();
        if (!/^(?:text\/|application\/(?:json|xml|[\w.+-]*\+(?:json|xml)))/.test(type)) { res.destroy(); return reject(new Error("That address is not a page of text (it is a picture, a file or a video).")); }
        const chunks: Buffer[] = [];
        let size = 0;
        const done = () => {
          try {
            let raw: Buffer = Buffer.concat(chunks);
            const enc = String(res.headers["content-encoding"] ?? "").toLowerCase();
            const limit = { maxOutputLength: MAX_BYTES * 2 };
            if (enc === "gzip") raw = zlib.gunzipSync(raw, limit); else if (enc === "br") raw = zlib.brotliDecompressSync(raw, limit); else if (enc === "deflate") raw = zlib.inflateSync(raw, limit);
            const charset = /charset=([\w-]+)/.exec(type)?.[1] ?? "utf-8";
            let body: string;
            try { body = new TextDecoder(charset).decode(raw); } catch { body = raw.toString("utf8"); }
            resolve({ body, type });
          } catch { reject(new Error("The page could not be read.")); }
        };
        res.on("data", (c: Buffer) => { size += c.length; if (size <= MAX_BYTES) chunks.push(c); else { res.destroy(); done(); } });
        res.on("end", done);
        res.on("error", () => reject(new Error("The page stopped answering.")));
      });
      req.on("timeout", () => req.destroy(new Error("The page took too long to answer.")));
      req.on("error", (e) => reject(new Error(/too long|answered/.test(e.message) ? e.message : `The page could not be reached (${(e as NodeJS.ErrnoException).code ?? e.message}).`)));
      req.end();
    });
  })();
}

async function fetchPage(address: string, signal?: AbortSignal): Promise<{ body: string; type: string }> {
  let url = pageUrl(address);
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const got = await once(url, signal).catch((e) => { throw new Error(e.message === "local addresses are blocked" ? "That address is on this Mac or your own network, which cannot be watched." : e.message); });
    if (!("redirect" in got)) return got;
    url = pageUrl(new URL(got.redirect, url).href);
  }
  throw new Error("The page sends the reader round in circles (too many redirects).");
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) => s.replace(/&(#x?[\da-f]+|\w+);/gi, (whole, name: string) => {
  if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? whole;
  const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
  return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : " ";
});

/** A list as one line per entry, so a new row is a new line; anything else as "name: value" lines. */
function dataLines(value: unknown, prefix = ""): string[] {
  if (Array.isArray(value)) return value.map((v) => prefix + (typeof v === "string" ? v : JSON.stringify(v)));
  if (value && typeof value === "object") return Object.entries(value).flatMap(([k, v]) => Array.isArray(v) || (v && typeof v === "object" && !prefix) ? dataLines(v, `${prefix}${k}: `) : [`${prefix}${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`]);
  return [prefix + String(value)];
}

/** What a reader would see, as lines: no scripts, styles or markup, spaces evened out, each line once. */
export function linesOf(body: string, type = "text/plain"): string[] {
  let rows: string[];
  const trimmed = body.trim();
  let data: unknown;
  if (/json/.test(type) || /^[[{]/.test(trimmed)) { try { data = JSON.parse(trimmed); } catch {} }
  if (data !== undefined && data !== null && typeof data === "object") rows = dataLines(data);
  else if (/html|xml/.test(type) || /^<(?:!doctype|html|\?xml)/i.test(trimmed)) {
    rows = decode(body
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|noscript|template|svg|iframe)\b[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<\/?(?:p|div|br|li|ul|ol|tr|table|h[1-6]|title|section|article|header|footer|nav|main|aside|blockquote|pre|hr|form|option|dt|dd|item|entry)\b[^>]*>/gi, "\n")
      .replace(/<[^>]*>/g, " ")).split("\n");
  } else rows = body.split("\n");
  const out: string[] = [], seen = new Set<string>();
  for (const row of rows) {
    const line = row.replace(/\s+/g, " ").trim().slice(0, 500);
    if (line.length < 2 || seen.has(line)) continue;
    seen.add(line); out.push(line);
    if (out.length >= MAX_LINES) break;
  }
  return out;
}
const mark = (line: string) => createHash("sha1").update(line).digest("hex").slice(0, 12);

// --- One check -------------------------------------------------------------------------------

async function read(botId: string, w: Watch, signal?: AbortSignal): Promise<string[]> {
  let lines: string[];
  if (w.target === "page") { const page = await fetchPage(w.url, signal); lines = linesOf(page.body, page.type); }
  else {
    const c = connectorsFor(botId).find((x) => x.id === w.connector);
    if (!c) throw new Error("That app is not connected for this Bot any more.");
    if (!hasRule(botId, "connector", `${c.id}:${w.tool}`)) throw new Error(`This Bot has no “always allow” for ${w.tool} in ${c.name}. Let the Bot use it once in chat and choose Always allow, then try again.`);
    lines = linesOf(await callTool(c, w.tool, w.args, signal ?? AbortSignal.timeout(120_000)));
  }
  if (!lines.length) throw new Error("There was nothing to read there.");
  return lines;
}

/** The check made when a watch is created or pointed somewhere else. Throws if it does not work. */
export async function firstLook(botId: string, w: Watch): Promise<string> {
  const lines = await read(botId, w, AbortSignal.timeout(60_000));
  return JSON.stringify({ lines: lines.map(mark), checked: Date.now() } satisfies State);
}

const where = (w: Watch, botId: string) => w.target === "page" ? w.url : `${connectorsFor(botId).find((c) => c.id === w.connector)?.name ?? "an app"} (${w.tool})`;
const cut = (lines: string[]) => { const text = lines.join("\n"); return text.length > PAYLOAD ? text.slice(0, PAYLOAD) + "\n[more was left out]" : text; };

// Under the test host, a watch's minutes pass as seconds, so a change can be seen without waiting a quarter of an hour.
const UNIT = TEST ? 1000 : 60_000, TICK = TEST ? 2000 : 30_000;
const looking = new Set<string>();
type Row = Routine & { watch_state: string };
async function check(r: Row) {
  const w = watchOf(r), state = stateOf(r), now = Date.now();
  const save = (s: State) => run("UPDATE routines SET watch_state = ? WHERE id = ?", JSON.stringify(s), r.id);
  try {
    let lines = await read(r.bot_id, w, AbortSignal.timeout(60_000));
    const old = new Set(state.lines ?? []);
    let fresh = state.lines ? lines.filter((l) => !old.has(mark(l))) : [];
    if (fresh.length && w.target === "page") {
      // A page can show something different on every load (a counter, a random greeting). Look once more:
      // only a line that is there both times counts as new.
      await new Promise((ok) => setTimeout(ok, 3000));
      const again = await read(r.bot_id, w, AbortSignal.timeout(60_000));
      const both = new Set(again);
      fresh = fresh.filter((l) => both.has(l));
      lines = again;
    }
    const want = w.contains.toLowerCase();
    const news = want ? fresh.filter((l) => l.toLowerCase().includes(want)) : fresh;
    // The routine may have been paused, changed or deleted while this looked.
    const cur = get<Row>("SELECT * FROM routines WHERE id = ?", r.id);
    if (!cur || !cur.enabled || !sameTarget(watchOf(cur), w)) return;
    save({ lines: lines.map(mark), checked: now, changed: news.length ? now : state.changed });
    if (news.length) void runRoutine(cur, `Watched: ${where(w, r.bot_id)}\nNew there since the last check:\n${cut(news)}`);
  } catch (e) {
    save({ ...state, checked: now, error: String((e as Error).message ?? e).slice(0, 300) });
  }
}

/** "Test run" on a watch: the routine runs now, told what is there at the moment. Nothing counts as seen by it. */
export async function testRun(r: Routine) {
  const w = watchOf(r);
  const now = await read(r.bot_id, w, AbortSignal.timeout(60_000)).then((lines) => `What is there now:\n${cut(lines.slice(0, 80))}`, (e) => `The check failed: ${e.message}`);
  await runRoutine(r, `Watched: ${where(w, r.bot_id)}\nThis is a test run, started by hand; nothing new was found.\n${now}`);
}

/** Looks twice a minute for watches whose time has come. A Bot that is working is left alone until it is done. */
export function startWatching() {
  setInterval(() => {
    const now = Date.now();
    for (const r of all<Row>("SELECT * FROM routines WHERE kind = 'watch' AND enabled = 1")) {
      if (looking.has(r.id) || isRunning(r.bot_id)) continue;
      if (now - (stateOf(r).checked ?? 0) < watchOf(r).minutes * UNIT) continue;
      looking.add(r.id);
      void check(r).finally(() => looking.delete(r.id));
    }
  }, TICK);
}

/** In words, what a watch waits for. */
export function describeWatch(w: Watch, botId: string): string {
  const every = w.minutes % 1440 === 0 ? `${w.minutes / 1440} day(s)` : w.minutes % 60 === 0 ? `${w.minutes / 60} hour(s)` : `${w.minutes} minutes`;
  let what: string;
  if (w.target === "page") { let u: URL | null = null; try { u = new URL(w.url); } catch {} what = u ? u.host + (u.pathname.length > 1 ? u.pathname.slice(0, 40) : "") : "a web page"; }
  else what = where(w, botId);
  return `new ${w.target === "page" ? "on" : "in"} ${what}${w.contains ? ` that mentions “${w.contains}”` : ""}, checked every ${every}`;
}
