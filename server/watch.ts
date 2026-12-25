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
import { createHash, randomUUID } from "node:crypto";
import { all, get, hasRule, run } from "./db.ts";
import { resolvePublic } from "./browser.ts";
import { callTool, connectorsFor, readsOnly, refusal } from "./connectors.ts";
import { addItem, isRunning } from "./agent.ts";
import { overCap } from "./costs.ts";
import { heldSince, runRoutine, type Routine } from "./scheduler.ts";

export type Watch = {
  target: "page" | "app"; url: string; connector: string; tool: string; args: Record<string, unknown>;
  minutes: number; contains: string;
};
// lines: fingerprints of the lines last seen. shapes: the same with every number and long code blanked, to tell
// "a number changed" from "something new". churn: how many checks in a row started a run for changed numbers only.
type State = { lines?: string[]; shapes?: string[]; checked?: number; error?: string; changed?: number; churn?: number };

export const MAX_PAGES = 5, PAGE_MINUTES = 15, APP_MINUTES = 10;
const MAX_BYTES = 2_000_000, MAX_LINES = 4000, MAX_HOPS = 5, PAYLOAD = 6000;
// A clock, a visitor counter or "5 minutes ago" changes at every check, and each check would start a paid run
// with nobody watching. After this many checks in a row whose only news was a changed number, the watch pauses
// itself and says why. A price that changes now and then never gets there: the quiet checks in between undo it.
const CHURN_LIMIT = 3;
const RESTLESS = "Paused: a number or a code here changes at every check (a clock, a counter, “5 minutes ago”), so every check was starting a run. Add words under “Only when the new text mentions” so that line is skipped, or use “Every N minutes” if a run each time is what you want; then switch it back on.";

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
    if (!(minutes >= APP_MINUTES && minutes <= 10080)) throw new Error(`An app can be checked every ${APP_MINUTES} minutes at the most, not more often.`);
    const args = t.args && typeof t.args === "object" && !Array.isArray(t.args) ? t.args : {};
    if (JSON.stringify(args).length > 4000) throw new Error("Those details are too long.");
    return { target: "app", url: "", connector: t.connector, tool: t.tool, args, minutes, contains };
  }
  const url = pageUrl((t.url ?? "").trim());
  url.hash = "";
  const minutes = Math.round(t.minutes ?? PAGE_MINUTES);
  if (!(minutes >= PAGE_MINUTES && minutes <= 10080)) throw new Error(`A web page can be checked every ${PAGE_MINUTES} minutes at the most, not more often.`);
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
    const target = test ? { address: "127.0.0.1", family: 4 } : await resolvePublic(url.hostname).catch((e: NodeJS.ErrnoException) => {
      throw e.code === "ENOTFOUND" || e.code === "EAI_AGAIN" ? new Error(`No site was found at ${url.hostname}. Check the address, and that this Mac is online.`) : e;
    });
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

const HIDDEN = new Set(["script", "style", "noscript", "template", "svg", "iframe"]);
const BREAKS = new Set(["p", "div", "br", "li", "ul", "ol", "tr", "table", "h1", "h2", "h3", "h4", "h5", "h6", "title", "section", "article", "header", "footer", "nav", "main", "aside", "blockquote", "pre", "hr", "form", "option", "dt", "dd", "item", "entry"]);
/**
 * A page's markup with the tags, comments, scripts and styles taken out. It walks forward once and never looks
 * back, so a broken or hostile page (a million "<" with no ">") costs no more than its length; when something
 * opened is never closed, the rest of the page is dropped.
 */
function visible(html: string): string {
  // Only A to Z are lowered: toLowerCase() can change a string's length (İ), and the positions must stay the page's.
  const out: string[] = [], lower = html.replace(/[A-Z]+/g, (m) => m.toLowerCase());
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) { out.push(html.slice(i)); break; }
    out.push(html.slice(i, lt));
    if (html.startsWith("<!--", lt)) { const end = html.indexOf("-->", lt + 4); if (end < 0) break; out.push(" "); i = end + 3; continue; }
    const gt = html.indexOf(">", lt + 1);
    if (gt < 0) break;
    const closing = html[lt + 1] === "/";
    const name = /^[a-z][a-z0-9]*/.exec(lower.slice(lt + (closing ? 2 : 1), lt + 20))?.[0] ?? "";
    if (!closing && HIDDEN.has(name)) {
      const close = lower.indexOf("</" + name, gt + 1);
      const end = close < 0 ? -1 : html.indexOf(">", close);
      if (end < 0) break;
      out.push(" "); i = end + 1; continue;
    }
    out.push(BREAKS.has(name) ? "\n" : " ");
    i = gt + 1;
  }
  return out.join("");
}

/** What a reader would see, as lines: no scripts, styles or markup, spaces evened out, each line once. */
export function linesOf(body: string, type = "text/plain"): string[] {
  let rows: string[];
  const trimmed = body.trim();
  let data: unknown;
  if (/json/.test(type) || /^[[{]/.test(trimmed)) { try { data = JSON.parse(trimmed); } catch {} }
  if (data !== undefined && data !== null && typeof data === "object") rows = dataLines(data);
  else if (/html|xml/.test(type) || /^<(?:!doctype|html|\?xml)/i.test(trimmed)) {
    rows = decode(visible(body)).split("\n");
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
/** A line with its numbers and long codes blanked: two lines that differ only in those have the same shape. */
const shape = (line: string) => mark(line.replace(/[\w-]{16,}/g, (word) => (/\d/.test(word) ? "@" : word)).replace(/\d+(?:[.,:]\d+)*/g, "#"));

// --- One check -------------------------------------------------------------------------------

async function read(botId: string, w: Watch, signal?: AbortSignal, first = false): Promise<string[]> {
  let lines: string[];
  if (w.target === "page") { const page = await fetchPage(w.url, signal); lines = linesOf(page.body, page.type); }
  else {
    const c = connectorsFor(botId).find((x) => x.id === w.connector);
    if (!c) throw new Error("That app is not connected for this Bot any more.");
    if (first && (await readsOnly(c, w.tool)) === false) throw new Error(`${c.name} says that ${w.tool} changes things there. Only something that just reads, like a list or a search, can be watched.`);
    if (!hasRule(botId, "connector", `${c.id}:${w.tool}`)) throw new Error(`This Bot has no “always allow” for ${w.tool} in ${c.name}. Let the Bot use it once in chat and choose Always allow, then try again.`);
    const no = await refusal(botId, c, w.tool, signal);
    if (no) throw new Error(no);
    lines = linesOf(await callTool(c, w.tool, w.args, signal ?? AbortSignal.timeout(120_000)));
  }
  if (!lines.length) throw new Error("There was nothing to read there.");
  return lines;
}

/** The check made when a watch is created or pointed somewhere else. Throws if it does not work. */
export async function firstLook(botId: string, w: Watch): Promise<string> {
  const lines = await read(botId, w, AbortSignal.timeout(60_000), true);
  return JSON.stringify({ lines: lines.map(mark), shapes: lines.map(shape), checked: Date.now() } satisfies State);
}

const where = (w: Watch, botId: string) => w.target === "page" ? w.url : `${connectorsFor(botId).find((c) => c.id === w.connector)?.name ?? "an app"} (${w.tool})`;
const cut = (lines: string[]) => { const text = lines.join("\n"); return text.length > PAYLOAD ? text.slice(0, PAYLOAD) + "\n[more was left out]" : text; };

// Under the test host, a watch's minutes pass as seconds, so a change can be seen without waiting a quarter of an hour.
const UNIT = TEST ? 1000 : 60_000, TICK = TEST ? 2000 : 30_000;
const looking = new Set<string>();
type Row = Routine & { watch_state: string };
/** The routine as it is now, if it is still switched on and still watches the same thing. Stopped meanwhile with everything
 *  else: nothing counts as seen, so what is new is found after you resume. */
const current = (id: string, w: Watch) => { const cur = get<Row>("SELECT * FROM routines WHERE id = ?", id); return cur && cur.enabled && !heldSince() && sameTarget(watchOf(cur), w) ? cur : null; };
/** A watch switched back on starts with a clean slate: no old failure shown, and the count of restless checks at zero. */
export function resumed(r: { id: string; watch_state?: string }) {
  const { error: _error, churn: _churn, ...rest } = stateOf(r);
  run("UPDATE routines SET watch_state = ? WHERE id = ?", JSON.stringify(rest), r.id);
}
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
    const cur = current(r.id, w);
    if (!cur) return;
    // A line is restless when a line of its shape was there last time and none of that shape is left as it was:
    // the old one turned into this one (a clock). In a list, the older orders of that shape are still there.
    const shapes = new Set(state.shapes ?? []);
    const stayed = new Set(lines.filter((l) => old.has(mark(l))).map(shape));
    const numbersOnly = news.length > 0 && !!state.shapes && news.every((l) => { const s = shape(l); return shapes.has(s) && !stayed.has(s); });
    // Up by one for a check whose only news was a changed number, down by one for a quiet check, back to zero
    // for real news. A page read twice across the tick of its clock looks quiet once; that must not start it over.
    const churn = numbersOnly ? (state.churn ?? 0) + 1 : news.length ? 0 : Math.max(0, (state.churn ?? 0) - 1);
    const seen = { lines: lines.map(mark), shapes: lines.map(shape), checked: now };
    if (churn >= CHURN_LIMIT) {
      run("UPDATE routines SET enabled = 0 WHERE id = ?", r.id);
      // Into the Bot's own chat, never a group's.
      const conv = get<{ id: string }>("SELECT id FROM conversations WHERE bot_id = ? AND group_id = '' ORDER BY created DESC, rowid DESC LIMIT 1", r.bot_id);
      addItem(r.bot_id, conv?.id ?? null, "divider", { text: `The routine “${r.name}” paused itself: a number on what it watches changes at every check. Open the routine to see what to do.` }, "");
      return save({ ...seen, changed: state.changed, churn, error: RESTLESS });
    }
    save({ ...seen, changed: news.length ? now : state.changed, churn });
    if (news.length) void runRoutine(cur, `Watched: ${where(w, r.bot_id)}\nNew there since the last check:\n${cut(news)}`);
  } catch (e) {
    if (current(r.id, w)) save({ ...state, checked: now, error: String((e as Error).message ?? e).slice(0, 300) });
  }
}

/** "Test run" on a watch: the routine runs now, told what is there at the moment. Nothing counts as seen by it. */
export async function testRun(r: Routine) {
  const w = watchOf(r);
  const now = await read(r.bot_id, w, AbortSignal.timeout(60_000)).then((lines) => `What is there now:\n${cut(lines.slice(0, 80))}`, (e) => `The check failed: ${e.message}`);
  await runRoutine(r, `Watched: ${where(w, r.bot_id)}\nThis is a test run, started by hand; nothing new was found.\n${now}`);
}

/**
 * Looks twice a minute for watches whose time has come. A Bot that is working is left alone until it is done, and
 * nothing is checked while the day's spending cap is reached: a run would be refused, and what was found lost.
 */
export function startWatching() {
  setInterval(() => {
    const now = Date.now();
    if (overCap() || heldSince()) return;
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

/** A watch as asked for, checked against every limit except the first look. Throws with the reason, in words. */
export function plannedWatch(t: Partial<Watch>, routineId = ""): Watch {
  const w = cleanWatch(t);
  if (w.target === "page" && pagesWatched(routineId) >= MAX_PAGES) throw new Error(`Up to ${MAX_PAGES} web pages can be watched, across all routines.`);
  return w;
}

/** Looks once, then saves the routine: the one way a watch comes to be, from the routine form or from a Bot's tool. */
export async function addWatch(botId: string, name: string, prompt: string, w: Watch): Promise<string> {
  if (all("SELECT id FROM routines WHERE bot_id = ?", botId).length >= 50) throw new Error("A Bot can have up to 50 routines.");
  const seen = await firstLook(botId, w).catch((e) => { throw new Error(`It could not be checked, so it was not saved. ${(e as Error).message}`); });
  // The limit again: a card may have waited while another page was added.
  if (w.target === "page" && pagesWatched() >= MAX_PAGES) throw new Error(`Up to ${MAX_PAGES} web pages can be watched, across all routines.`);
  const id = randomUUID();
  run("INSERT INTO routines (id, bot_id, name, prompt, schedule, enabled, next_run, kind, hook_key, trigger, watch_state) VALUES (?, ?, ?, ?, ?, 1, NULL, 'watch', NULL, ?, ?)",
    id, botId, name.slice(0, 80), prompt, JSON.stringify({ type: "interval", minutes: 60 }), JSON.stringify(w), seen);
  return id;
}

/** Refuses an address that plainly names this Mac or a private address, without touching the network. */
export async function refusePlainlyLocal(w: Watch) {
  if (w.target !== "page") return;
  const host = new URL(w.url).hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) || /(^|\.)localhost$/i.test(host)) await resolvePublic(host);
}
