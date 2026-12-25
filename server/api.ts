import { checkKey } from "./providers/key-check.ts";
import { forgetAllPages, forgetPages, seenShot } from "./seen.ts";
import zlib from "node:zlib";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import { DATA_DIR, OWN_PROVIDERS, WORKSPACE, all, db, get, getKey, getSetting, run, setKey, setSetting, tokensToday, uid } from "./db.ts";
import { libraryOf, pinInLibrary } from "./library.ts";
import { capDollars, customPriced, spentToday } from "./costs.ts";
import { TEAMS, TEMPLATES } from "./templates.ts";
import { REACTIONS, addItem, answerPhoneRequest, anyRunning, bus, changeItem, claimPhoneRequest, openPhoneRequests, isRunning, macOnlyApproval, newConversation, queued, queuedOther, removeUnread, resolveApproval, resolveSecureForm, sendSoon, sendUnsent, setReaction, stopBot, stopWord, submit } from "./agent.ts";
import { createGroup, deleteGroup, membersOf, postToGroup, setMembers, type Group } from "./groups.ts";
import { phoneStatus, remoteAddress, removeDevice, setPhoneAccess, setPhoneRemote, startPhonePairing } from "./mobile.ts";
import { badgeSoon, countUnreadWith, seenAtMac } from "./push.ts";
import { channelStatus, configure, removeChannel, startPairing } from "./channels.ts";
import { listLogins, rememberTransient, removeLogin, saveLogin, scrubSecrets, siteOf, updateLogin } from "./vault.ts";
import { imageSettings, setImageModel } from "./images.ts";
import { imagesIn, isUpload } from "./uploads.ts";
import { browserStatus, closePage, recordingStatus, screenshot, setHeaded, shutdownBrowser, startRecording, stopRecording } from "./browser.ts";
import { callTool, connectorStatus, connectorsFor, listTools, readersOf, refusal, removeConnector, scrub, storeSecrets, type ConnectorRow } from "./connectors.ts";
import { listDir, type BotRow } from "./tools.ts";
import { resolveInWorkspace } from "./sandbox.ts";
import { describeSchedule, firstRun, nextRun, scheduleSchema, validZone, type Schedule } from "./schedule.ts";
import { heldSince, isSpent, resumeEverything, rescheduleBot, runRoutine, stopEverything, zoneOf, type Routine } from "./scheduler.ts";
import { buttonsIn, callKey, isCall } from "../web/src/page-button.ts";
import { liveValues } from "./live.ts";
import { triggerOf } from "./hooks.ts";
import { addWatch, cleanWatch, describeWatch, firstLook, plannedWatch, resumed, sameTarget, testRun, watchOf, watchStatus } from "./watch.ts";
import { shareToken, stopSharing } from "./share.ts";
import { PHONE_ALLOW, trimForPhone } from "./phone-policy.ts";
import { privatePath, readPicture, sniffImage } from "./pictures.ts";
import { backupNow, backupStatus, revealBackup } from "./backup.ts";
import { forgetKept } from "./kept.ts";
import { workRoutes } from "./work-routes.ts";

// What the app can be asked to do. Two doors lead here: the web server on this Mac (index.ts), which serves
// every route to this Mac's own browser tabs, and the phone door (mobile.ts), which serves a named few.

export const PORT = Number(process.env.PORT ?? 8787);

// Claude model ids; other providers take whatever model name the user types.
const CLAUDE_MODELS = ["claude-opus-5-6", "claude-sonnet-5-6", "claude-fable-5-2", "claude-haiku-5-5", "claude-opus-5-5", "claude-sonnet-5-5"];
const COLORS = ["#1285ff", "#9359ff", "#00c96f", "#ff6a00", "#ff309d", "#04bba8", "#ff9800", "#ff2a3f", "#94633d", "#777777"];
const SHAPE_NAMES = ["circle", "blob", "square", "pill", "triangle", "hex", "cloud", "drop", "sparkle", "clover", "bloom", "splat", "pentagon"] as const;

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export async function body(req: http.IncomingMessage): Promise<any> {
  if (!/^application\/json/.test(req.headers["content-type"] ?? "")) throw new HttpError(415, "JSON only");
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 2_000_000) throw new HttpError(413, "too large");
  }
  return raw ? JSON.parse(raw) : {};
}
export const parse = <S extends z.ZodType>(schema: S, value: unknown): z.infer<S> => {
  const r = schema.safeParse(value);
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return r.data;
};
export const botOr404 = (id: string) => {
  const bot = get<BotRow>("SELECT * FROM bots WHERE id = ?", id);
  if (!bot) throw new HttpError(404, "no such bot");
  return bot;
};

const botInput = z.object({
  name: z.string().min(1).max(60), job: z.string().max(8000).default(""),
  provider_id: z.string(), model: z.string().min(1).max(200),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"),
  network: z.boolean().default(false),
  browser: z.boolean().default(false),
  pinned: z.boolean().default(false), hidden: z.boolean().default(false),
  section: z.string().max(40).default(""), shape: z.enum(SHAPE_NAMES).default("circle"), label: z.string().max(24).default(""),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  notifications: z.boolean().default(true), auto_review: z.boolean().default(false),
  timezone: z.string().max(64).refine(validZone, "That is not a time zone this Mac knows.").default(""),
});
const pairs = z.array(z.object({ name: z.string().min(1).max(200), value: z.string().max(4000) })).max(30).default([]);
const connectorInput = z.object({
  name: z.string().regex(/^[\w.-]{1,40}$/, "use letters, numbers, dots or dashes, no spaces"),
  description: z.string().max(300).default(""),
  kind: z.enum(["remote", "command"]),
  url: z.url().optional(), headers: pairs,
  command: z.string().max(500).optional(), args: z.array(z.string().max(2000)).max(50).default([]), env: pairs,
  client_id: z.string().max(500).default(""), client_secret: z.string().max(500).default(""),
});
/** The Bots an app is switched on for. */
const usersOf = (connector: string) => all<{ bot_id: string }>("SELECT bot_id FROM bot_connectors WHERE connector_id = ?", connector).map((b) => b.bot_id);
const toRecord = (list: { name: string; value: string }[]) => Object.fromEntries(list.map((p) => [p.name.trim(), p.value]));
// What starts a routine from outside (see hooks.ts). Filters match words anywhere, ignoring case; empty matches all.
const triggerInput = z.object({
  source: z.enum(["generic", "github", "linear"]).default("generic"),
  from: z.string().trim().max(200).default(""), subject: z.string().trim().max(200).default(""),
  channel: z.string().trim().max(80).default(""), contains: z.string().trim().max(200).default(""),
  // A routine that watches a web page or a connected app for something new (watch.ts).
  target: z.enum(["page", "app"]), url: z.string().trim().max(2000), connector: z.string().max(80), tool: z.string().max(200),
  args: z.record(z.string(), z.unknown()), minutes: z.number().int().min(1).max(10080),
}).partial();
/** When a schedule set just now first runs; a one-time date already past is refused. */
const firstRunOr400 = (s: Schedule, zone: string) => { try { return firstRun(s, zone); } catch (e) { throw new HttpError(400, (e as Error).message); } };
const routineInput = z.object({
  name: z.string().min(1).max(80), prompt: z.string().min(1).max(20000),
  kind: z.enum(["schedule", "webhook", "email", "slack", "watch"]).default("schedule"), schedule: scheduleSchema.optional(),
  trigger: triggerInput.default({}), fresh: z.boolean().default(false),
  // Linear makes its own signing secret; the person pastes it here. Other webhooks get a key made here.
  secret: z.string().trim().min(16).max(200).optional(),
});
/** What a routine's trigger keeps: only the fields that apply to its kind. */
function cleanTrigger(kind: string, t: z.infer<typeof triggerInput>) {
  if (kind === "webhook") return { source: t.source ?? "generic" };
  if (kind === "email") return { from: t.from ?? "", subject: t.subject ?? "" };
  if (kind === "slack") return { channel: t.channel ?? "", contains: t.contains ?? "" };
  return {};
}
/** Where a webhook can be called from: through the tunnel when there is one (so GitHub and Linear can reach it), else this Mac only. */
const hookAddress = (id: string) => { const away = remoteAddress(); return { hookUrl: away ? `${away}/hooks/${id}` : `http://localhost:${PORT}/hooks/${id}`, hookPublic: !!away }; };
const SETTING_KEYS = ["about_you", "review_rules", "theme", "accent", "daily_cap_usd", "model_prices", "rollover_tokens", "timezone"] as const;
const settingsInput = z.object({
  about_you: z.string().max(4000), theme: z.enum(["dark", "light", "system"]), accent: z.enum(["bot", "neutral"]),
  daily_cap_usd: z.number().min(0).max(100_000),
  // Prices per million tokens for models the app has no price for (not Claude). Set on the Mac only.
  model_prices: z.record(z.string().min(1).max(200), z.object({ input: z.number().min(0).max(10_000), output: z.number().min(0).max(10_000) })),
  rollover_tokens: z.number().int().min(0).max(900_000),
  // The time zone daily routines follow unless a Bot has its own; "" follows this Mac ("Auto-detect").
  timezone: z.string().max(64).refine(validZone, "That is not a time zone this Mac knows."),
  review_rules: z.array(z.object({ mode: z.enum(["allow", "ask"]), text: z.string().min(1).max(1000) })).max(40),
}).partial();
const settingsOut = () => ({
  about_you: getSetting("about_you"), theme: getSetting("theme"), accent: getSetting("accent"),
  daily_cap_usd: capDollars(), model_prices: JSON.parse(getSetting("model_prices") || "{}"), rollover_tokens: Number(getSetting("rollover_tokens")), review_rules: JSON.parse(getSetting("review_rules") || "[]"),
  timezone: getSetting("timezone"), mac_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
});

const AVATARS = path.join(DATA_DIR, "avatars");
fs.mkdirSync(AVATARS, { recursive: true });
// Only real raster images are accepted, judged by their first bytes, and they are served back with that
// fixed type: a Bot or a web page cannot smuggle a script or SVG into the app this way.
export async function rawBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, `That file is too large (limit ${Math.round(limit / 1_000_000)} MB).`);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}
function groupSummary(g: Group) {
  const members = membersOf(g.id);
  const last = get("SELECT ts, bot_id, data FROM items WHERE group_id = ? AND kind IN ('assistant', 'user') ORDER BY ts DESC, rowid DESC LIMIT 1", g.id);
  const d = last ? JSON.parse(last.data) : null;
  const who = last?.bot_id ? members.find((m) => m.id === last.bot_id)?.name.trim() : last ? "You" : "";
  return {
    ...g, memberIds: members.map((m) => m.id), running: members.some((m) => isRunning(m.id)),
    preview: d ? `${who ? who + ": " : ""}${plainLine(String(d.text ?? "")).slice(0, 80)}` : "",
    lastTs: last?.ts ?? g.created, unread: g.read_at < 0 || (!!last && last.ts > g.read_at && !!last.bot_id),
  };
}
const CHECKIN_PROMPT = "Check in with me. Use team_overview to see what my other Bots did since yesterday and what is waiting " +
  "for my OK, and look at anything of your own that is open. Then write me a short note: what got done, what needs me (and where), " +
  "and one or two things you or another Bot could take on next, with whom. If nothing happened and nothing waits, say so in one line. " +
  "Do not start new work in this run; offer it.";
/** Before what the person asked of the check-in in their own words. They stand at the end of the routine's prompt. */
const CHECKIN_WISHES = "\n\nWhat I want from this note, which goes before the above where they differ:\n";

/** Page buttons whose call is running now: a second press of the same one waits its turn. */
const pressing = new Set<string>();

/** A watch as sent by an app, checked. An app is read with a standing permission, so only the Mac may point a watch at one. */
function watchFrom(t: z.infer<typeof triggerInput>, who: Caller, routineId = "", old?: ReturnType<typeof cleanWatch>): ReturnType<typeof cleanWatch> {
  let w: ReturnType<typeof cleanWatch>;
  try { w = plannedWatch(t, routineId); } catch (e) { throw new HttpError(400, (e as Error).message); }
  // A phone may change how often an app is checked and what counts, never which app or what is asked of it.
  if (w.target === "app" && who.via === "phone" && !(old && sameTarget(old, w))) throw new HttpError(403, "Watching an app is set up on the Mac.");
  return w;
}
const firstLookOr400 = (botId: string, w: ReturnType<typeof cleanWatch>) => firstLook(botId, w).catch((e) => { throw new HttpError(400, `It could not be checked, so it was not saved. ${(e as Error).message}`); });

/** In words, what starts a routine. */
function describeTrigger(r: { kind: string; trigger?: string; bot_id?: string }, schedule: any, zone: string): string {
  if (r.kind === "watch") return describeWatch(watchOf(r), r.bot_id ?? "");
  const t = triggerOf(r);
  if (r.kind === "webhook") return t.source === "github" ? "when GitHub sends an event" : t.source === "linear" ? "when Linear sends an event" : "when its webhook is called";
  if (r.kind === "email") return `when an email arrives${t.from ? ` from ${t.from}` : ""}${t.subject ? ` about “${t.subject}”` : ""}`;
  if (r.kind === "slack") return `when a Slack message${t.contains ? ` mentions “${t.contains}”` : " arrives"}${t.channel ? ` in #${t.channel.replace(/^#/, "")}` : ""}`;
  return describeSchedule(schedule, zone);
}

/** Adds a Bot. Auto Review is on unless asked otherwise; the very first Bot starts as the primary one. */
function insertBot(b: z.infer<typeof botInput>, o: { shape?: string; autoReview: boolean }): string {
  const id = uid();
  const count = all("SELECT id FROM bots").length;
  run("INSERT INTO bots (id, name, color, job, provider_id, model, effort, network, browser, auto_review, shape, is_primary, created, read_at, timezone) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id, b.name, b.color ?? COLORS[count % COLORS.length], b.job, b.provider_id, b.model, b.effort, b.network ? 1 : 0, b.browser ? 1 : 0, o.autoReview ? 1 : 0,
    o.shape ?? SHAPE_NAMES[count % SHAPE_NAMES.length], count === 0 ? 1 : 0, Date.now(), Date.now(), b.timezone ?? "");
  return id;
}

/** A chat was read, or marked as unread, in one app: the others move their dots too, and the phone its badge. */
function readChanged() {
  badgeSoon();
  bus.emit("event", { botId: "*", type: "read" });
}

function botSummary(b: BotRow) {
  const last = get("SELECT ts, kind, data FROM items WHERE bot_id = ? AND group_id = '' AND kind IN ('assistant', 'user', 'handoff', 'error') ORDER BY ts DESC, rowid DESC LIMIT 1", b.id);
  const d = last ? JSON.parse(last.data) : null;
  const attention = !!get("SELECT 1 FROM items WHERE bot_id = ? AND kind IN ('approval', 'secure_form') AND json_extract(data, '$.status') = 'pending'", b.id);
  return {
    ...b, running: isRunning(b.id), queued: queued(b.id), queuedOther: queuedOther(b.id), attention,
    preview: d ? plainLine(String(d.text ?? "")).slice(0, 90) : "",
    lastTs: last?.ts ?? 0,
    // A negative read mark is "Mark as unread": it holds until the chat is opened again.
    unread: b.read_at < 0 || (!!last && last.ts > b.read_at && !(last.kind === "user" && d.origin === "chat")),
  };
}

/** A file sent with a message lands in the workspace's uploads folder, under a name that cannot collide. */
async function saveUpload(req: http.IncomingMessage, url: URL) {
  const buf = await rawBody(req, 20_000_000);
  const name = path.basename(url.searchParams.get("name") ?? "file").replace(/[^\w. -]/g, "_").slice(0, 100) || "file";
  const rel = path.join("uploads", `${Date.now().toString(36)}-${name}`);
  const target = resolveInWorkspace(rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buf);
  return { path: rel, name, size: buf.length, image: !!sniffImage(buf) };
}
/** A question card still open when you write something else closes: your message is the answer now. */
function closeQuestions(botId: string) {
  for (const q of all<{ id: string }>("SELECT id FROM items WHERE bot_id = ? AND group_id = '' AND kind = 'question' AND json_extract(data, '$.status') = 'pending'", botId)) {
    changeItem(q.id, ["question"], (d) => ({ ...d, status: "closed" }));
  }
}

/** A message as one plain line, for previews: no Markdown signs, table rules or code, and links by their words. */
export function plainLine(text: string): string {
  return text.replace(/```[^]*?(```|$)/g, " ")
    .replace(/\$\$[^$]+\$\$|\$[^$\n]*\\[a-z][^$\n]*\$/gi, " … ")   // a formula has no one-line form; "$5 and $10" is not one
    .replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$/gm, " ")   // the rule under a table's headings, or across a page
    .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_m, row: string) => row.split("|").map((c) => c.trim()).filter(Boolean).join(" · ") + ";")
    .replace(/!?\[([^\]]*)\]\([^)\s]*\)/g, "$1").replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, "").replace(/^[ \t]*>+[ \t]?/gm, "").replace(/^#{1,6}[ \t]+/gm, "")
    .replace(/[*`|]+/g, "").replace(/(^|\s)_+|_+(?=\s|$)/g, "$1").replace(/\s+/g, " ").replace(/;$/, "").trim();
}

/** A short stretch of text around the first place `needle` occurs, for a search result. */
function snippet(text: string, needle: string, before = 50, after = 130) {
  const flat = plainLine(text);
  const at = flat.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) return flat.slice(0, before + after) + (flat.length > before + after ? "…" : "");
  let start = Math.max(0, at - before);
  let end = Math.min(flat.length, at + needle.length + after);
  // Start and end on whole words.
  if (start > 0) { const sp = flat.indexOf(" ", start); if (sp >= 0 && sp < at) start = sp + 1; }
  if (end < flat.length) { const sp = flat.lastIndexOf(" ", end); if (sp > at + needle.length) end = sp; }
  return (start > 0 ? "…" : "") + flat.slice(start, end) + (end < flat.length ? "…" : "");
}
/** SQL LIKE pattern for text containing `q`, with LIKE's own wildcards taken literally (used with ESCAPE '\'). */
const containing = (q: string) => "%" + q.replace(/[\\%_]/g, (c) => "\\" + c) + "%";

/** Who is asking: this Mac's own browser tab, or a paired phone. A few routes answer a phone more narrowly. */
export type Caller = { via: "web" } | { via: "phone"; device: { id: string; name: string; kind: string } };
/** A route may answer with bytes (a picture) instead of JSON. */
export type Raw = { raw: Buffer; type: string; cache: string; name?: string }; // a name makes it a download
type Route = (m: RegExpMatchArray, req: http.IncomingMessage, url: URL, who: Caller) => Promise<unknown> | unknown;

// Every route has a name. The phone door (mobile.ts) serves only the names listed in phone-policy.ts,
// so adding a route here never opens it to a phone by accident.
// The number on the phone app's icon (see push.ts): the chats it marks as unread or waiting for you.
countUnreadWith(() =>
  all<BotRow>("SELECT * FROM bots WHERE hidden = 0").map(botSummary).filter((b) => b.unread || b.attention).length
  + all<Group>("SELECT * FROM groups").map(groupSummary).filter((g) => g.unread).length);

export const routes: [name: string, method: string, pattern: RegExp, handler: Route][] = [
  ...workRoutes,
  ["state", "GET", /^\/api\/state$/, (_m, _req, _url, who) => ({
    bots: all<BotRow>("SELECT * FROM bots ORDER BY created").map(botSummary),
    groups: all<Group>("SELECT * FROM groups ORDER BY created").map(groupSummary),
    templates: TEMPLATES,
    teams: TEAMS,
    settings: settingsOut(),
    held: heldSince(), // since when everything is stopped; 0 when it is not
    providers: all("SELECT * FROM providers ORDER BY rowid").map((p) => ({ ...p, hasKey: !!getKey(p.id), added: !OWN_PROVIDERS.has(p.id) })),
    skills: all("SELECT * FROM skills ORDER BY name"),
    // A phone learns that a connector exists, whether it is connected and which Bots may use it: not its command, address or sign-in link.
    connectors: all<ConnectorRow>("SELECT * FROM connectors ORDER BY name").map((c) => who.via === "phone"
      ? { id: c.id, name: c.name, description: c.description, kind: c.kind, status: { state: connectorStatus(c.id).state }, bots: usersOf(c.id), readers: readersOf(c.id) }
      : { ...c, args: JSON.parse(c.args), status: connectorStatus(c.id), bots: usersOf(c.id), readers: readersOf(c.id) }),
    claudeModels: CLAUDE_MODELS,
    // Where a paired phone can reach this Mac from away, so it need not be paired again to learn it.
    // `limited` tells this interface, opened from another Mac through the same door, to leave out what the door refuses.
    ...(who.via === "phone" ? { remote: remoteAddress(), limited: true } : {}),
  })],

  ["bots.create", "POST", /^\/api\/bots$/, async (_m, req) => {
    const raw = await body(req);
    const b = parse(botInput, raw);
    if (!get("SELECT 1 FROM providers WHERE id = ?", b.provider_id)) throw new HttpError(400, "unknown provider");
    return { id: insertBot(b, { shape: raw.shape ? b.shape : undefined, autoReview: raw.auto_review !== false }) };
  }],
  // A Bot as a template to share (as in Grok Bot): its name, job, look and scheduled routines, and the skills its
  // job or routines name. Never its memory, chats, rules, connectors, logins, webhooks or files.
  ["bots.template", "GET", /^\/api\/bots\/([\w-]+)\/template$/, (m) => {
    const b = botOr404(m[1]);
    // A one-time routine is about one date of yours, so it stays behind.
    const routines = all<Routine>("SELECT * FROM routines WHERE bot_id = ? AND kind = 'schedule' AND builtin = '' ORDER BY rowid", b.id)
      .map((r) => ({ name: r.name, prompt: r.prompt, schedule: JSON.parse(r.schedule) as Schedule, ...(r.fresh ? { fresh: true } : {}) })).filter((r) => r.schedule.type !== "once");
    const text = [b.job, ...routines.map((r) => r.prompt)].join("\n").toLowerCase();
    const skills = all<{ name: string; description: string; body: string }>("SELECT name, description, body FROM skills ORDER BY name")
      .filter((k) => text.includes(k.name.toLowerCase()));
    return { kodebots: "bot-template", version: 1, name: b.name.trim(), job: b.job, color: b.color, shape: b.shape, effort: b.effort, label: b.label, routines, skills };
  }],
  // A Bot made from a shared template. What it could do with no one asking is held back until the person says so:
  // network and browser start off, routines start paused, and a skill never replaces one already here.
  ["bots.import", "POST", /^\/api\/bots\/import$/, async (_m, req) => {
    const t = parse(z.object({
      template: z.object({
        kodebots: z.literal("bot-template"), version: z.literal(1),
        name: z.string().trim().min(1).max(60), job: z.string().max(8000).default(""),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), shape: z.enum(SHAPE_NAMES).optional(),
        effort: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"), label: z.string().max(24).default(""),
        routines: z.array(z.object({ name: z.string().min(1).max(80), prompt: z.string().min(1).max(20000), schedule: scheduleSchema, fresh: z.boolean().default(false) })).max(20).default([]),
        skills: z.array(z.object({ name: z.string().regex(/^[a-z0-9-]{2,40}$/), description: z.string().max(300), body: z.string().max(20000) })).max(20).default([]),
      }),
      provider_id: z.string(), model: z.string().min(1).max(200),
    }), await body(req));
    if (!get("SELECT 1 FROM providers WHERE id = ?", t.provider_id)) throw new HttpError(400, "unknown provider");
    const p = t.template;
    const taken = new Set(all<{ name: string }>("SELECT name FROM bots").map((b) => b.name.trim().toLowerCase()));
    let name = p.name, n = 2;
    while (taken.has(name.toLowerCase())) name = `${p.name} ${n++}`;
    const skipped: string[] = [];
    db.exec("BEGIN");
    try {
      const id = insertBot(parse(botInput, { name, job: p.job, provider_id: t.provider_id, model: t.model, effort: p.effort, color: p.color, label: p.label }), { shape: p.shape, autoReview: true });
      for (const r of p.routines) {
        run("INSERT INTO routines (id, bot_id, name, prompt, schedule, enabled, next_run, kind, fresh) VALUES (?, ?, ?, ?, ?, 0, NULL, 'schedule', ?)", uid(), id, r.name, r.prompt, JSON.stringify(r.schedule), r.fresh ? 1 : 0);
      }
      for (const k of p.skills) {
        if (get("SELECT 1 FROM skills WHERE name = ?", k.name)) { skipped.push(k.name); continue; }
        run("INSERT INTO skills (id, name, description, body) VALUES (?, ?, ?, ?)", uid(), k.name, k.description, k.body);
      }
      db.exec("COMMIT");
      return { id, name, skipped };
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }],
  // A ready-made team: its Bots, on the model chosen, and their own group chat. All or nothing.
  ["teams.create", "POST", /^\/api\/teams$/, async (_m, req) => {
    const t = parse(z.object({ team: z.string().max(60), provider_id: z.string(), model: z.string().min(1).max(200) }), await body(req));
    const team = TEAMS.find((x) => x.name === t.team);
    if (!team) throw new HttpError(404, "no such team");
    if (!get("SELECT 1 FROM providers WHERE id = ?", t.provider_id)) throw new HttpError(400, "unknown provider");
    const taken = new Set(all<{ name: string }>("SELECT name FROM bots").map((b) => b.name.trim().toLowerCase()));
    const free = (name: string) => { let n = name, i = 2; while (taken.has(n.toLowerCase())) n = `${name} ${i++}`; taken.add(n.toLowerCase()); return n; };
    db.exec("BEGIN");
    try {
      const ids = team.bots.map((m) => insertBot(parse(botInput, { name: free(m.name), job: m.job, provider_id: t.provider_id, model: t.model, color: m.color, shape: m.shape }), { shape: m.shape, autoReview: true }));
      const groupId = createGroup(team.group, ids);
      db.exec("COMMIT");
      return { groupId, botIds: ids };
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }],
  ["bots.get", "GET", /^\/api\/bots\/([\w-]+)$/, (m, _req, url, who) => {
    const bot = botOr404(m[1]);
    // "?limit=200" gives the newest 200 items. "&before=<ts>&beforeId=<id>" (the oldest item already shown)
    // gives the ones before that: how a phone pages back through a long chat. Items made in the same
    // millisecond are told apart by the order they were stored in, so none is skipped or sent twice.
    // Without a limit (the Mac's interface) the whole conversation is sent.
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 0, 0), 500);
    const before = Number(url.searchParams.get("before")) || Number.MAX_SAFE_INTEGER;
    const older = "bot_id = ? AND group_id = '' AND (ts < ? OR (ts = ? AND rowid < ?))";
    const beforeRow = get<{ r: number }>("SELECT rowid AS r FROM items WHERE id = ?", url.searchParams.get("beforeId") ?? "")?.r ?? 0;
    const rows = limit
      ? all(`SELECT * FROM (SELECT *, rowid AS r FROM items WHERE ${older} ORDER BY ts DESC, rowid DESC LIMIT ?) ORDER BY ts, r`, bot.id, before, before, beforeRow, limit)
      : all("SELECT * FROM items WHERE bot_id = ? AND group_id = '' ORDER BY ts, rowid", bot.id);
    const more = limit > 0 && rows.length > 0 && !!get(`SELECT 1 FROM items WHERE ${older} LIMIT 1`, bot.id, rows[0].ts, rows[0].ts, rows[0].r);
    const items = rows.map((i) => ({ id: i.id, bot_id: i.bot_id, conv_id: i.conv_id, ts: i.ts, kind: i.kind, group_id: i.group_id, data: JSON.parse(i.data) }));
    return {
      bot: botSummary(bot),
      pages: all("SELECT id, title, updated, share != '' AS shared FROM pages WHERE bot_id = ? ORDER BY updated DESC", bot.id),
      items: who.via === "phone" ? items.map(trimForPhone) : items,
      more,
      memory: all("SELECT * FROM memory WHERE bot_id = ? ORDER BY ts", bot.id),
      rules: all("SELECT * FROM rules WHERE bot_id = ? ORDER BY kind, pattern", bot.id),
      browser: browserStatus(bot.id),
      connectorIds: connectorsFor(bot.id).map((c) => c.id),
      routines: all("SELECT * FROM routines WHERE bot_id = ? ORDER BY rowid", bot.id).map((r) => {
        const schedule = JSON.parse(r.schedule);
        return {
          ...r, schedule, finished: isSpent(r as any), trigger: triggerOf(r), scheduleText: describeTrigger(r, schedule, zoneOf(bot.id)),
          watch_state: undefined, ...(r.kind === "watch" ? { watch: watchStatus(r) } : {}),
          hook_key: undefined, ...(r.kind === "webhook" ? hookAddress(r.id) : {}),
          runs: all("SELECT ts, status, summary, cost FROM routine_runs WHERE routine_id = ? ORDER BY ts DESC LIMIT 20", r.id),
        };
      }),
    };
  }],
  ["bots.patch", "PATCH", /^\/api\/bots\/([\w-]+)$/, async (m, req) => {
    const cur = botOr404(m[1]);
    // Only the fields that were sent change; everything else keeps its current value.
    const raw = await body(req);
    const sent = parse(botInput.partial(), raw) as Record<string, unknown>;
    const b = {
      ...cur, network: !!cur.network, browser: !!cur.browser, pinned: !!cur.pinned, hidden: !!cur.hidden,
      notifications: !!cur.notifications, auto_review: !!cur.auto_review,
      ...Object.fromEntries(Object.entries(sent).filter(([k]) => k in raw)), // schema defaults must not overwrite
    } as z.infer<typeof botInput>;
    if (!get("SELECT 1 FROM providers WHERE id = ?", b.provider_id)) throw new HttpError(400, "unknown provider");
    run("UPDATE bots SET name = ?, job = ?, provider_id = ?, model = ?, effort = ?, network = ?, browser = ?, pinned = ?, hidden = ?, section = ?, shape = ?, color = ?, notifications = ?, auto_review = ?, label = ?, timezone = ? WHERE id = ?",
      b.name, b.job, b.provider_id, b.model, b.effort, b.network ? 1 : 0, b.browser ? 1 : 0, b.pinned ? 1 : 0, b.hidden ? 1 : 0,
      b.section.trim(), b.shape, b.color ?? cur.color, b.notifications ? 1 : 0, b.auto_review ? 1 : 0, b.label.trim(), b.timezone ?? "", m[1]);
    if ((b.timezone ?? "") !== cur.timezone) rescheduleBot(m[1]);
    return {};
  }],
  ["bots.delete", "DELETE", /^\/api\/bots\/([\w-]+)$/, (m) => {
    stopBot(m[1]);
    void closePage(m[1]);
    run("DELETE FROM routine_runs WHERE routine_id IN (SELECT id FROM routines WHERE bot_id = ?)", m[1]);
    run("DELETE FROM page_versions WHERE page_id IN (SELECT id FROM pages WHERE bot_id = ?)", m[1]);
    for (const t of ["items", "memory", "rules", "routines", "bot_connectors", "app_reads", "pages", "inbox", "usage", "group_members"]) run(`DELETE FROM ${t} WHERE bot_id = ?`, m[1]);
    fs.rmSync(path.join(AVATARS, m[1]), { force: true });
    forgetPages(m[1]);
    run("DELETE FROM history WHERE conv_id IN (SELECT id FROM conversations WHERE bot_id = ?)", m[1]);
    run("DELETE FROM conversations WHERE bot_id = ?", m[1]);
    run("DELETE FROM bots WHERE id = ?", m[1]);
    return {};
  }],
  // Search inside chats and Pages: what was said (by you, a Bot, or one Bot to another) and what Pages hold.
  // Tool output and the Bots' own thinking are left out. Newest first; the phone gets the same answer.
  ["search", "GET", /^\/api\/search$/, (_m, _req, url) => {
    const q = (url.searchParams.get("q") ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
    if (q.length < 2) return { q, messages: [], pages: [], routines: [], files: [] };
    const like = containing(q);
    const messages = all(`SELECT i.id, i.bot_id, i.group_id, i.ts, i.kind, json_extract(i.data, '$.text') AS text, json_extract(i.data, '$.origin') AS origin
      FROM items i WHERE i.kind IN ('user', 'assistant', 'handoff') AND json_extract(i.data, '$.text') LIKE ? ESCAPE '\\'
      ORDER BY i.ts DESC LIMIT 30`, like)
      .map((r) => ({ id: r.id, bot_id: r.bot_id, group_id: r.group_id, ts: r.ts, kind: r.kind, origin: r.origin ?? "", snippet: snippet(String(r.text ?? ""), q) }));
    const pages = all("SELECT id, bot_id, title, content, updated FROM pages WHERE title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\' ORDER BY updated DESC LIMIT 15", like, like)
      .map((p) => ({ id: p.id, bot_id: p.bot_id, title: p.title, updated: p.updated, snippet: snippet(String(p.content), q, 40, 110) }));
    const routines = all("SELECT id, bot_id, name, prompt FROM routines WHERE name LIKE ? ESCAPE '\\' OR prompt LIKE ? ESCAPE '\\' ORDER BY rowid DESC LIMIT 10", like, like)
      .map((r) => ({ id: r.id, bot_id: r.bot_id, name: r.name, snippet: snippet(String(r.prompt), q, 30, 100) }));
    // Files a Bot wrote or sent, by name: found through the chat items that made them, so each knows its Bot.
    const seen = new Set<string>();
    const files = all(`SELECT i.id, i.bot_id, i.ts, i.kind, json_extract(i.data, '$.path') AS path, json_extract(i.data, '$.summary') AS summary
      FROM items i WHERE i.group_id = '' AND ((i.kind = 'file' AND json_extract(i.data, '$.path') LIKE ? ESCAPE '\\')
        OR (i.kind = 'tool' AND json_extract(i.data, '$.tool') = 'write_file' AND json_extract(i.data, '$.summary') LIKE ? ESCAPE '\\'))
      ORDER BY i.ts DESC LIMIT 40`, like, like)
      .map((r) => ({ id: r.id, bot_id: r.bot_id, ts: r.ts, path: String(r.kind === "file" ? r.path : String(r.summary ?? "").replace(/ \(\d+ chars\)$/, "")) }))
      .filter((f) => f.path.toLowerCase().includes(q.toLowerCase()) && !seen.has(f.path) && !!seen.add(f.path)).slice(0, 10);
    return { q, messages, pages, routines, files };
  }],
  // Today: what waits for you, what ran without you in the last day, each Bot's latest reply, and fresh Pages.
  ["today", "GET", /^\/api\/today$/, (_m, _req, _url, who) => {
    const day = Date.now() - 24 * 3600_000;
    const visible = new Set(all<{ id: string }>("SELECT id FROM bots").map((b) => b.id));
    const waiting = all("SELECT * FROM items WHERE kind IN ('approval', 'secure_form') AND json_extract(data, '$.status') = 'pending' ORDER BY ts")
      .filter((i) => visible.has(i.bot_id))
      .map((i) => ({ id: i.id, bot_id: i.bot_id, conv_id: i.conv_id, ts: i.ts, kind: i.kind, group_id: i.group_id, data: JSON.parse(i.data) }));
    const runs = all(`SELECT rr.ts, rr.status, rr.summary, rr.cost, r.id AS routine_id, r.name, r.bot_id FROM routine_runs rr
      JOIN routines r ON r.id = rr.routine_id WHERE rr.ts > ? ORDER BY rr.ts DESC LIMIT 30`, day)
      .map((r) => ({ ...r, summary: snippet(String(r.summary ?? ""), "", 0, 260) }));
    const replies = all<BotRow>("SELECT * FROM bots WHERE hidden = 0").flatMap((b) => {
      const last = get("SELECT id, ts, data FROM items WHERE bot_id = ? AND group_id = '' AND kind = 'assistant' AND ts > ? ORDER BY ts DESC, rowid DESC LIMIT 1", b.id, day);
      if (!last) return [];
      const text = String(JSON.parse(last.data).text ?? "");
      return [{ id: last.id, bot_id: b.id, ts: last.ts, unread: last.ts > b.read_at, preview: snippet(text, "", 0, 220) }];
    }).sort((a, b) => b.ts - a.ts);
    const pages = all("SELECT id, bot_id, title, updated FROM pages WHERE updated > ? ORDER BY updated DESC LIMIT 8", Date.now() - 7 * 24 * 3600_000);
    const next = all<any>("SELECT * FROM routines WHERE enabled = 1 AND next_run IS NOT NULL ORDER BY next_run LIMIT 5")
      .map((r) => ({ id: r.id, name: r.name, bot_id: r.bot_id, at: r.next_run, when: describeSchedule(JSON.parse(r.schedule), zoneOf(r.bot_id)) }));
    return { waiting: who.via === "phone" ? waiting.map(trimForPhone) : waiting, runs, next, replies, pages, spend: { today: spentToday(), cap: capDollars() } };
  }],
  // The Record: every step the Bots took, every approval and sign-in with how it was answered, and every routine run,
  // newest first. `until` keeps the pages of one reading in step while new things happen.
  ["record", "GET", /^\/api\/record$/, (_m, _req, url) => {
    const p = url.searchParams, SIZE = 60;
    const until = Number(p.get("until")) || Date.now(), skip = Math.max(0, Math.floor(Number(p.get("skip")) || 0));
    const kind = p.get("kind") ?? "all", bot = p.get("bot") ?? "", like = containing((p.get("q") ?? "").trim().slice(0, 100));
    const kinds = kind === "answers" ? "'approval', 'secure_form'" : kind === "steps" ? "'tool'" : "'approval', 'secure_form', 'tool'";
    // Each half stops at the lines this page needs, walking back in time by an index: a chat history can hold tens of
    // thousands of steps, and nothing else is served while this reads.
    const need = skip + SIZE + 1;
    const items = kind === "runs" ? [] : all<any>(`SELECT id, bot_id, group_id, ts, kind, rowid AS seq, data FROM items
        WHERE kind IN (${kinds}) AND ts <= ? ${bot ? "AND bot_id = ?" : ""} AND json_extract(data, '$.status') NOT IN ('pending', 'running')
        AND (COALESCE(json_extract(data, '$.title'), '') || ' ' || COALESCE(json_extract(data, '$.site'), '') || ' ' || COALESCE(json_extract(data, '$.summary'), '')) LIKE ? ESCAPE '\\'
        ORDER BY ts DESC, rowid DESC LIMIT ?`, ...[until, ...(bot ? [bot] : []), like, need])
      .map(({ data, ...r }) => {
        const d = JSON.parse(data);
        return { ...r, data: { status: d.status, tool: d.tool, title: d.title, site: d.site, reason: d.reason, edited: d.edited, summary: String(d.summary ?? "").slice(0, 300), draft: Array.isArray(d.draft) ? [] : undefined } };
      });
    const runs = kind === "answers" || kind === "steps" ? [] : all<any>(`SELECT rr.id, r.bot_id, rr.ts, rr.rowid AS seq, r.name, rr.status, rr.summary, rr.cost
        FROM routine_runs rr JOIN routines r ON r.id = rr.routine_id WHERE rr.ts <= ? AND (? = '' OR r.bot_id = ?) AND (r.name || ' ' || rr.summary) LIKE ? ESCAPE '\\'
        ORDER BY rr.ts DESC, rr.rowid DESC LIMIT ?`, until, bot, bot, like, need)
      .map(({ id, bot_id, ts, seq, ...data }) => ({ id, bot_id, group_id: "", ts, kind: "run", seq, data }));
    const rows = [...items, ...runs].sort((a, b) => b.ts - a.ts || b.seq - a.seq).slice(skip, need);
    return { until, more: rows.length > SIZE, entries: rows.slice(0, SIZE).map(({ seq, ...r }) => r) };
  }],
  ["usage", "GET", /^\/api\/usage$/, () => {
    const since = new Date(Date.now() - 6 * 86400_000);
    const from = `${since.getFullYear()}-${String(since.getMonth() + 1).padStart(2, "0")}-${String(since.getDate()).padStart(2, "0")}`;
    return {
      // Dollars: what all Bots spent today and the cap for unattended work. Tokens are kept for the detail.
      cap: capDollars(), today: spentToday(), todayTokens: tokensToday(),
      prices: customPriced(),
      rows: all("SELECT u.*, b.name FROM usage u LEFT JOIN bots b ON b.id = u.bot_id WHERE u.day >= ? ORDER BY u.day DESC, u.input + u.output DESC", from),
    };
  }],
  ["backups.get", "GET", /^\/api\/backups$/, () => backupStatus()],
  ["backups.create", "POST", /^\/api\/backups$/, async () => {
    try { await backupNow("manual"); } catch (err) { throw new HttpError(500, `The backup failed: ${err instanceof Error ? err.message : err}`); }
    return backupStatus();
  }],
  ["backups.reveal", "POST", /^\/api\/backups\/reveal$/, async (_m, req) => {
    const { name } = parse(z.object({ name: z.string().max(100).optional() }), await body(req));
    try { revealBackup(name); } catch (err) { throw new HttpError(404, err instanceof Error ? err.message : String(err)); }
    return {};
  }],
  ["settings.put", "PUT", /^\/api\/settings$/, async (_m, req, _url, who) => {
    const sent = parse(settingsInput, await body(req));
    // The theme and accent are how this Mac's window looks. The phone app has its own.
    if (who.via === "phone" && (sent.theme !== undefined || sent.accent !== undefined)) throw new HttpError(403, "The Mac's appearance is set on the Mac.");
    // A price of 0 would make spending invisible to the cap, so prices are set at the Mac.
    if (who.via === "phone" && sent.model_prices !== undefined) throw new HttpError(403, "Model prices are set on the Mac.");
    for (const key of SETTING_KEYS) {
      const v = sent[key];
      if (v !== undefined) setSetting(key, typeof v === "string" ? v : JSON.stringify(v));
    }
    // Daily routines follow the new clock from now on.
    if (sent.timezone !== undefined) for (const b of all<{ id: string }>("SELECT id FROM bots")) rescheduleBot(b.id);
    return settingsOut();
  }],
  ["bots.messages", "POST", /^\/api\/bots\/([\w-]+)\/messages$/, async (m, req, _url, who) => {
    const bot = botOr404(m[1]);
    const msg = parse(z.object({ text: z.string().max(100_000).default(""), files: z.array(z.string().max(300)).max(10).default([]), replyTo: z.string().max(64).optional() }), await body(req));
    if (!msg.text.trim() && !msg.files.length) throw new HttpError(400, "Write a message or attach a file.");
    // A reply carries a short quote of the message it answers, so both the Bot and a phone that has not
    // loaded that far back can see what it refers to.
    let replyTo: { id: string; who: string; text: string } | undefined;
    if (msg.replyTo) {
      const target = get("SELECT id, kind, data FROM items WHERE id = ? AND bot_id = ? AND group_id = '' AND kind IN ('user', 'assistant', 'handoff')", msg.replyTo, bot.id);
      if (!target) throw new HttpError(400, "That message is no longer in this chat.");
      const t = plainLine(String(JSON.parse(target.data).text ?? ""));
      replyTo = { id: target.id, who: target.kind === "user" ? "You" : bot.name.trim(), text: t.length > 140 ? t.slice(0, 139) + "…" : t };
    }
    // Attached files were saved by the upload route below. Small images among them are also shown to the model.
    const files = msg.files;
    if (!files.every(isUpload)) throw new HttpError(400, "unknown attachment");
    const images = imagesIn(files);
    run("UPDATE bots SET read_at = ? WHERE id = ?", Date.now(), bot.id);
    badgeSoon();
    closeQuestions(bot.id);
    const wasBusy = isRunning(bot.id);
    // "Stop" written to a Bot at work does what the Stop button does, instead of waiting in line behind that work.
    const stop = msg.files.length ? null : stopWord(msg.text);
    if (stop === "everything") {
      stopEverything(); held();
      const conv = get<{ id: string }>("SELECT id FROM conversations WHERE bot_id = ? AND group_id = '' ORDER BY created DESC, rowid DESC LIMIT 1", bot.id);
      addItem(bot.id, conv?.id ?? null, "divider", { text: "Everything is stopped. No routine starts until you press Resume in Today." }, "");
      return { stopped: true };
    }
    if (stop && wasBusy) { stopBot(bot.id); return { stopped: true }; }
    void submit(bot.id, { text: msg.text.trim() || "(see the attached files)", origin: "chat", files, images, replyTo, via: who.via === "phone" ? (who.device.kind === "mac" ? who.device.name : "iPhone") : undefined });
    return { queued: wasBusy };
  }],
  ["items.react", "POST", /^\/api\/items\/([\w-]+)\/react$/, async (m, req) => {
    const { emoji } = parse(z.object({ emoji: z.enum(REACTIONS).nullable() }), await body(req));
    if (!setReaction(m[1], emoji)) throw new HttpError(404, "no such message");
    return {};
  }],
  // A message no Bot has read: one stopped before its turn came can be sent again, and it or one still waiting can be removed.
  ["items.send", "POST", /^\/api\/items\/([\w-]+)\/send$/, (m) => {
    if (!sendUnsent(m[1])) throw new HttpError(409, "That message was already sent or removed.");
    return {};
  }],
  // A message that waits its turn: the Bot takes it in at its next step instead of at the end of its work.
  ["items.now", "POST", /^\/api\/items\/([\w-]+)\/now$/, (m) => {
    if (!sendSoon(m[1])) throw new HttpError(409, "The Bot already has that message.");
    return {};
  }],
  ["items.remove", "DELETE", /^\/api\/items\/([\w-]+)$/, (m) => {
    if (!removeUnread(m[1])) throw new HttpError(409, "The Bot already has that message.");
    return {};
  }],
  // "Mark as unread": the dot comes back and stays until the chat is opened.
  ["bots.unread", "POST", /^\/api\/bots\/([\w-]+)\/unread$/, (m) => { botOr404(m[1]); run("UPDATE bots SET read_at = -1 WHERE id = ?", m[1]); readChanged(); return {}; }],
  ["groups.unread", "POST", /^\/api\/groups\/([\w-]+)\/unread$/, (m) => { run("UPDATE groups SET read_at = -1 WHERE id = ?", m[1]); readChanged(); return {}; }],
  // A Bot's Library: its Pages, pictures, files and links, newest first (library.ts). A phone is not shown hidden folders.
  ["bots.library", "GET", /^\/api\/bots\/([\w-]+)\/library$/, (m, _req, _url, who) => ({ entries: libraryOf(botOr404(m[1]).id, who.via === "phone") })],
  ["bots.library.pin", "PUT", /^\/api\/bots\/([\w-]+)\/library\/pin$/, async (m, req) => {
    const p = parse(z.object({ key: z.string().min(3).max(1200), pinned: z.boolean() }), await body(req));
    pinInLibrary(botOr404(m[1]).id, p.key, p.pinned);
    return {};
  }],
  // The answer to a question card a Bot put in the chat (the ask_user tool). It goes to the Bot as your next
  // message; in a group chat, addressed to the Bot that asked.
  ["questions.answer", "POST", /^\/api\/questions\/([\w-]+)$/, async (m, req, _url, who) => {
    const { answer } = parse(z.object({ answer: z.string().trim().min(1).max(2000) }), await body(req));
    const item = changeItem(m[1], ["question"], (d) => (d.status === "pending" ? { ...d, status: "answered", answer } : null));
    if (!item) throw new HttpError(409, "That question was already answered or closed.");
    const bot = botOr404(item.bot_id);
    if (item.group_id) {
      try { postToGroup(item.group_id, `@${bot.name.trim().replace(/\s+/g, "-")} ${answer}`); } catch (e) { throw new HttpError(400, e instanceof Error ? e.message : "error"); }
    } else {
      run("UPDATE bots SET read_at = ? WHERE id = ?", Date.now(), bot.id);
      // A question from a routine's fresh run was not asked in this chat's own conversation: the answer quotes it.
      const conv = get<{ id: string }>("SELECT id FROM conversations WHERE bot_id = ? AND group_id = '' ORDER BY created DESC, rowid DESC LIMIT 1", bot.id);
      const replyTo = item.conv_id && item.conv_id !== conv?.id ? { id: item.id, who: bot.name.trim(), text: String(item.data.text ?? "").slice(0, 500) } : undefined;
      void submit(bot.id, { text: answer, origin: "chat", replyTo, via: who.via === "phone" ? (who.device.kind === "mac" ? who.device.name : "iPhone") : undefined });
    }
    return {};
  }],
  // Add or dismiss a routine a Bot suggested (the suggest_routine tool). Adding it is your decision, made here,
  // so it needs no approval card.
  ["suggestions.decide", "POST", /^\/api\/suggestions\/([\w-]+)$/, async (m, req) => {
    const { add } = parse(z.object({ add: z.boolean() }), await body(req));
    const planned = add ? get<{ bot_id: string; data: string }>("SELECT bot_id, data FROM items WHERE id = ? AND kind = 'suggestion' AND json_extract(data, '$.status') = 'pending'", m[1]) : undefined;
    // Worked out before the card says "added": a one-time date may have passed while it waited.
    const first = planned ? firstRunOr400(parse(scheduleSchema, JSON.parse(planned.data).schedule), zoneOf(planned.bot_id)) : null;
    const item = changeItem(m[1], ["suggestion"], (d) => (d.status === "pending" ? { ...d, status: add ? "added" : "dismissed" } : null));
    if (!item) throw new HttpError(409, "That suggestion was already answered.");
    if (add) {
      const bot = botOr404(item.bot_id), d = item.data;
      const schedule = parse(scheduleSchema, d.schedule);
      run("INSERT INTO routines (id, bot_id, name, prompt, schedule, enabled, next_run) VALUES (?, ?, ?, ?, ?, 1, ?)",
        uid(), bot.id, String(d.name).slice(0, 80), String(d.prompt), JSON.stringify(schedule), first);
    }
    return {};
  }],
  ["bots.read", "POST", /^\/api\/bots\/([\w-]+)\/read$/, (m) => { run("UPDATE bots SET read_at = ? WHERE id = ?", Date.now(), m[1]); readChanged(); return {}; }],
  ["bots.primary", "POST", /^\/api\/bots\/([\w-]+)\/primary$/, (m) => {
    botOr404(m[1]);
    run("UPDATE bots SET is_primary = (id = ?)", m[1]);
    // The check-in belongs to the primary role, so it moves with it, onto the new Bot's clock.
    for (const r of all<Routine>("SELECT * FROM routines WHERE builtin = 'checkin'")) {
      run("UPDATE routines SET bot_id = ?, next_run = ? WHERE id = ?", m[1], r.enabled ? nextRun(JSON.parse(r.schedule), Date.now(), zoneOf(m[1])) : null, r.id);
    }
    return {};
  }],
  // The Primary Bot checking in on its own (as in Grok Bot): a daily routine the app keeps on whichever Bot is
  // primary. It looks over the other Bots' work and what waits for the person, and says what matters.
  ["bots.checkin", "PUT", /^\/api\/bots\/([\w-]+)\/checkin$/, async (m, req) => {
    const b = botOr404(m[1]);
    if (!b.is_primary) throw new HttpError(400, "Only the Primary Bot checks in.");
    const c = parse(z.object({ enabled: z.boolean(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default("09:00"), wishes: z.string().max(1000).optional() }), await body(req));
    const schedule = { type: "daily" as const, time: c.time };
    const cur = get<Routine>("SELECT * FROM routines WHERE builtin = 'checkin'");
    const next = c.enabled ? nextRun(schedule, Date.now(), zoneOf(b.id)) : null;
    // Not sent (the phone, or only the time changed): what was asked before stays.
    const wishes = (c.wishes ?? cur?.prompt.split(CHECKIN_WISHES).slice(1).join(CHECKIN_WISHES) ?? "").trim();
    const prompt = CHECKIN_PROMPT + (wishes ? CHECKIN_WISHES + wishes : "");
    if (cur) run("UPDATE routines SET bot_id = ?, prompt = ?, schedule = ?, enabled = ?, next_run = ? WHERE id = ?", b.id, prompt, JSON.stringify(schedule), c.enabled ? 1 : 0, next, cur.id);
    else if (c.enabled) run("INSERT INTO routines (id, bot_id, name, prompt, schedule, enabled, next_run, kind, builtin) VALUES (?, ?, 'Check-in', ?, ?, 1, ?, 'schedule', 'checkin')", uid(), b.id, prompt, JSON.stringify(schedule), next);
    return {};
  }],
  ["bots.duplicate", "POST", /^\/api\/bots\/([\w-]+)\/duplicate$/, (m) => {
    const b = botOr404(m[1]);
    const id = uid();
    // A copy takes the setup, not the history, memory or permissions.
    run("INSERT INTO bots (id, name, color, job, provider_id, model, effort, network, browser, auto_review, shape, section, created, read_at, timezone) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?)",
      id, `${b.name.trim()} copy`.slice(0, 60), b.color, b.job, b.provider_id, b.model, b.effort, b.auto_review, b.shape, b.section, Date.now(), Date.now(), b.timezone);
    return { id };
  }],
  ["importMemory", "POST", /^\/api\/import-memory$/, async (_m, req) => {
    const { text } = parse(z.object({ text: z.string().min(1).max(50_000) }), await body(req));
    const primary = get<BotRow>("SELECT * FROM bots ORDER BY is_primary DESC, created LIMIT 1");
    if (!primary) throw new HttpError(400, "Create a Bot first.");
    void submit(primary.id, { origin: "chat", text: `I'm bringing over what another assistant knew about me. Go through it, save the durable facts and preferences to memory with the remember tool (one fact per note, skip anything sensitive like passwords), then tell me briefly what you saved.\n\n${text}` });
    return { botId: primary.id };
  }],

  // Group chats.
  ["groups.create", "POST", /^\/api\/groups$/, async (_m, req) => {
    const g = parse(z.object({ name: z.string().max(60).default(""), botIds: z.array(z.string()).min(2).max(6) }), await body(req));
    const bots = [...new Set(g.botIds)].map((id) => botOr404(id));
    if (bots.length < 2) throw new HttpError(400, "A group needs two to six Bots.");
    return { id: createGroup(g.name.trim() || bots.map((b) => b.name.trim()).join(", ").slice(0, 60), bots.map((b) => b.id)) };
  }],
  ["groups.get", "GET", /^\/api\/groups\/([\w-]+)$/, (m, _req, _url, who) => {
    const g = get<Group>("SELECT * FROM groups WHERE id = ?", m[1]);
    if (!g) throw new HttpError(404, "no such group");
    const items = all("SELECT * FROM items WHERE group_id = ? ORDER BY ts, rowid", g.id).map((i) => ({ ...i, data: JSON.parse(i.data) }));
    return { group: groupSummary(g), items: who.via === "phone" ? items.map(trimForPhone) : items };
  }],
  ["groups.patch", "PATCH", /^\/api\/groups\/([\w-]+)$/, async (m, req) => {
    const g = parse(z.object({ name: z.string().min(1).max(60).optional(), botIds: z.array(z.string()).min(2).max(6).optional() }), await body(req));
    if (!get("SELECT 1 FROM groups WHERE id = ?", m[1])) throw new HttpError(404, "no such group");
    if (g.name) run("UPDATE groups SET name = ? WHERE id = ?", g.name.trim(), m[1]);
    if (g.botIds) {
      const bots = [...new Set(g.botIds)].map((id) => botOr404(id));
      if (bots.length < 2) throw new HttpError(400, "A group needs two to six Bots.");
      setMembers(m[1], bots.map((b) => b.id));
    }
    return {};
  }],
  ["groups.delete", "DELETE", /^\/api\/groups\/([\w-]+)$/, (m) => { deleteGroup(m[1]); return {}; }],
  ["groups.messages", "POST", /^\/api\/groups\/([\w-]+)\/messages$/, async (m, req) => {
    const msg = parse(z.object({ text: z.string().max(100_000).default(""), files: z.array(z.string().max(300)).max(10).default([]) }), await body(req));
    if (!msg.text.trim() && !msg.files.length) throw new HttpError(400, "Write a message or attach a file.");
    for (const f of msg.files) {
      const p = resolveInWorkspace(f);
      if (!p.startsWith(path.join(fs.realpathSync(WORKSPACE), "uploads") + path.sep) || !fs.existsSync(p)) throw new HttpError(400, "unknown attachment");
    }
    const stop = msg.files.length ? null : stopWord(msg.text), mates = membersOf(m[1]);
    if (stop === "everything") { stopEverything(); held(); return { stopped: true }; }
    if (stop && mates.some((b) => isRunning(b.id))) { for (const b of mates) stopBot(b.id); return { stopped: true }; }
    try { postToGroup(m[1], msg.text.trim() || "(see the attached files)", msg.files); } catch (e) { throw new HttpError(400, e instanceof Error ? e.message : "error"); }
    return {};
  }],
  ["groups.read", "POST", /^\/api\/groups\/([\w-]+)\/read$/, (m) => { run("UPDATE groups SET read_at = ? WHERE id = ?", Date.now(), m[1]); readChanged(); return {}; }],
  ["groups.stop", "POST", /^\/api\/groups\/([\w-]+)\/stop$/, (m) => { for (const b of membersOf(m[1])) stopBot(b.id); return {}; }],

  ["pages.get", "GET", /^\/api\/pages\/([\w-]+)$/, (m) => {
    const p = get("SELECT * FROM pages WHERE id = ?", m[1]);
    if (!p) throw new HttpError(404, "no such page");
    const away = remoteAddress();
    return { ...p, share: undefined, shareUrl: p.share && away ? `${away}/p/${p.share}` : p.share ? "" : undefined, shared: !!p.share };
  }],
  // A Page shared by link (share.ts): readable by anyone with it, through the tunnel, until sharing is stopped.
  ["pages.share", "POST", /^\/api\/pages\/([\w-]+)\/share$/, (m) => {
    if (!get("SELECT 1 FROM pages WHERE id = ?", m[1])) throw new HttpError(404, "no such page");
    const away = remoteAddress();
    if (!away) throw new HttpError(400, "Sharing a Page needs away access: Settings → Phone → Away from home.");
    return { shareUrl: `${away}/p/${shareToken(m[1])}` };
  }],
  ["pages.unshare", "DELETE", /^\/api\/pages\/([\w-]+)\/share$/, (m) => { stopSharing(m[1]); return {}; }],
  // A button on a Page runs one routine of the Bot that owns the Page, and only a routine the Page holds a button for.
  // Both apps ask "Run routine ... ?" before calling this.
  ["pages.button", "POST", /^\/api\/pages\/([\w-]+)\/button$/, async (m, req) => {
    const page = get<{ bot_id: string; content: string }>("SELECT bot_id, content FROM pages WHERE id = ?", m[1]);
    if (!page) throw new HttpError(404, "no such Page");
    const wanted = String(((await body(req)) as any)?.routine ?? "").trim().toLowerCase();
    if (!wanted || !buttonsIn(page.content).some((b) => !isCall(b) && b.routine.toLowerCase() === wanted)) throw new HttpError(400, "This Page has no button for that routine.");
    const bot = get<{ name: string }>("SELECT name FROM bots WHERE id = ?", page.bot_id);
    const r = all<Routine>("SELECT * FROM routines WHERE bot_id = ?", page.bot_id).find((x) => x.name.trim().toLowerCase() === wanted);
    if (!r) throw new HttpError(404, `${bot?.name.trim() ?? "This Bot"} has no routine with that name any more.`);
    void runRoutine(r);
    return { started: r.name };
  }],
  // The Page's live values (server/live.ts). The server reads the Page itself and takes no call from the body; each
  // value is read only through a tool the person already lets that Bot always use. The answers come back in the
  // order of the Page's blocks, with the Page's own stamp: an app holding an older copy of the Page drops them.
  ["pages.live", "POST", /^\/api\/pages\/([\w-]+)\/live$/, async (m, req) => {
    const page = get<{ id: string; bot_id: string; content: string; updated: number }>("SELECT id, bot_id, content, updated FROM pages WHERE id = ?", m[1]);
    if (!page) throw new HttpError(404, "no such Page");
    const fresh = ((await body(req)) as any)?.fresh === true;
    return { updated: page.updated, values: await liveValues(page, fresh) };
  }],
  // A button on a Page that makes one call in a connected app. The person was shown the app, the tool and every
  // argument and chose Run: that is their "allow once", so no model takes part and no standing permission is read
  // or saved. The app sends back the call it showed; it runs only if the Page, read again now, still holds exactly
  // that call (a Bot may have rewritten the Page meanwhile) and the app is switched on for the Page's Bot. What is
  // run is the server's own copy from the Page, never the body.
  ["pages.call", "POST", /^\/api\/pages\/([\w-]+)\/call$/, async (m, req) => {
    const page = get<{ bot_id: string; title: string; content: string }>("SELECT bot_id, title, content FROM pages WHERE id = ?", m[1]);
    if (!page) throw new HttpError(404, "no such Page");
    const sent = parse(z.object({ connector: z.string().min(1).max(200), tool: z.string().min(1).max(200), arguments: z.record(z.string(), z.unknown()).default({}) }), await body(req));
    const wanted = callKey(sent.connector, sent.tool, sent.arguments);
    const held = buttonsIn(page.content).filter(isCall).find((b) => callKey(b.connector, b.tool, b.arguments) === wanted);
    if (!held) throw new HttpError(409, "This Page changed and no longer holds that button. Look at what it does now before pressing again.");
    const bot = botOr404(page.bot_id), name = bot.name.trim();
    const app = connectorsFor(bot.id).find((c) => c.name.toLowerCase() === held.connector.toLowerCase());
    if (!app) {
      const known = get<{ name: string }>("SELECT name FROM connectors WHERE name = ? COLLATE NOCASE", held.connector);
      throw new HttpError(409, known ? `${known.name} isn't switched on for ${name}.` : `${held.connector} isn't connected.`);
    }
    const no = await refusal(bot.id, app, held.tool, AbortSignal.timeout(30_000)).catch((e) => { throw new HttpError(502, scrubSecrets(String(e?.message ?? e)).slice(0, 500)); });
    if (no) throw new HttpError(409, no.replace("This Bot", name).replace("the Bot's", "its"));
    const key = `${m[1]}\n${wanted}`;
    if (pressing.has(key)) throw new HttpError(409, "That button is already running.");
    pressing.add(key);
    const note = (text: string) => {
      // One grey line in the Bot's own chat: a record for the person, not a step and not something a model replays.
      const conv = get<{ id: string }>("SELECT id FROM conversations WHERE bot_id = ? AND group_id = '' ORDER BY created DESC, rowid DESC LIMIT 1", bot.id);
      addItem(bot.id, conv?.id ?? null, "divider", { text }, "");
    };
    try {
      const out = await callTool(app, held.tool, held.arguments, AbortSignal.timeout(120_000));
      note(`You pressed “${held.label}” on the Page “${page.title}”: ${app.name} · ${held.tool} was called.`);
      const result = scrubSecrets(out).trim();
      return { app: app.name, tool: held.tool, result: result.length > 2000 ? result.slice(0, 2000) + "…" : result };
    } catch (e) {
      const why = scrubSecrets(String((e as Error).message ?? e)).slice(0, 500);
      note(`You pressed “${held.label}” on the Page “${page.title}”: ${app.name} · ${held.tool} did not go through.`);
      throw new HttpError(502, why || `${app.name} did not answer.`);
    } finally { pressing.delete(key); }
  }],

  // Clears the Bots' shared workspace. Conversations, memory and settings are kept.
  ["computer.reset", "POST", /^\/api\/computer\/reset$/, () => {
    if (anyRunning()) throw new HttpError(409, "Wait until no Bot is working, or stop it first.");
    const root = fs.realpathSync(WORKSPACE);
    for (const e of fs.readdirSync(root)) fs.rmSync(path.join(root, e), { recursive: true, force: true });
    forgetKept(); // "every file" means the earlier versions too
    fs.mkdirSync(path.join(root, ".tmp"), { recursive: true });
    return {};
  }],
  ["browser.signout", "POST", /^\/api\/browser\/signout$/, async () => {
    if (anyRunning()) throw new HttpError(409, "Wait until no Bot is working, or stop it first.");
    await shutdownBrowser();
    fs.rmSync(path.join(DATA_DIR, "browser-profile"), { recursive: true, force: true });
    fs.rmSync(path.join(DATA_DIR, "browser-cookies.json"), { force: true });
    forgetAllPages(); // pictures of pages seen while signed in
    return {};
  }],
  ["bots.stop", "POST", /^\/api\/bots\/([\w-]+)\/stop$/, (m) => { stopBot(m[1]); return {}; }],
  // "Stop everything", and taking up again (see scheduler.ts).
  ["hold", "POST", /^\/api\/hold$/, async (_m, req) => {
    const { on } = parse(z.object({ on: z.boolean() }), await body(req));
    if (on) stopEverything(); else resumeEverything();
    held();
    return { held: heldSince() };
  }],
  ["bots.reset", "POST", /^\/api\/bots\/([\w-]+)\/reset$/, (m) => {
    const bot = botOr404(m[1]);
    if (isRunning(bot.id)) throw new HttpError(409, "Stop the Bot first.");
    newConversation(bot, "New conversation. Memory carries over.");
    return {};
  }],

  ["approvals.decide", "POST", /^\/api\/approvals\/([\w-]+)$/, async (m, req, _url, who) => {
    // "save" is for a draft of an outgoing message: it is kept as a Page and not sent.
    const { decision, edits } = parse(z.object({ decision: z.enum(["once", "always", "deny", "save"]), edits: z.record(z.string().max(60), z.string().max(100_000)).optional() }), await body(req));
    // A phone can allow once, deny, or keep a draft unsent. Saving an "always allow" rule stays on the Mac.
    if (who.via === "phone" && decision === "always") throw new HttpError(403, "To always allow this, answer in KodeBots on the Mac.");
    // Some cards set up something that then runs with no card (a watch on a connected app). Those are allowed on
    // the Mac only; a phone can still deny them.
    if (who.via === "phone" && decision !== "deny" && macOnlyApproval(m[1])) throw new HttpError(403, "To allow this, answer in KodeBots on the Mac.");
    const done = resolveApproval(m[1], decision, edits);
    if (done === "gone") throw new HttpError(410, "This approval is no longer waiting.");
    if (done === "refused") throw new HttpError(400, "Only a draft of a message can be saved.");
    return {};
  }],
  // A Bot's request to use an app on the user's iPhone (see phone-tools.ts). Only a paired phone takes and answers
  // these: the Mac's own interface has no part in them.
  ["phoneRequests.open", "GET", /^\/api\/phone-requests$/, (_m, _req, _url, who) => {
    if (who.via !== "phone" || who.device.kind !== "phone") throw new HttpError(403, "Only a paired iPhone can take these.");
    return { requests: openPhoneRequests() };
  }],
  ["phoneRequests.claim", "POST", /^\/api\/phone-requests\/([\w-]+)\/claim$/, (m, _req, _url, who) => {
    if (who.via !== "phone" || who.device.kind !== "phone") throw new HttpError(403, "Only a paired iPhone can take these.");
    const ask = claimPhoneRequest(m[1], who.device.id);
    if (!ask) throw new HttpError(410, "This request is no longer waiting.");
    return ask;
  }],
  ["phoneRequests.answer", "POST", /^\/api\/phone-requests\/([\w-]+)$/, async (m, req, _url, who) => {
    if (who.via !== "phone") throw new HttpError(403, "Only a paired iPhone can answer these.");
    const a = parse(z.object({ ok: z.boolean(), text: z.string().max(60_000) }), await body(req));
    if (!answerPhoneRequest(m[1], who.device.id, a)) throw new HttpError(410, "This request is no longer waiting.");
    return {};
  }],
  // What the user typed into a Secure Form. It goes to the waiting tool and nowhere else.
  ["secureForms.answer", "POST", /^\/api\/secure-forms\/([\w-]+)$/, async (m, req, _url, who) => {
    const a = parse(z.object({ cancel: z.boolean().default(false), username: z.string().max(300).default(""), password: z.string().max(1000).default(""), save: z.boolean().default(false) }), await body(req));
    // A phone can type a login for one sign-in. Keeping it is a vault change, and the vault stays on the Mac.
    if (who.via === "phone" && a.save) throw new HttpError(403, "To save this login, answer in KodeBots on the Mac.");
    if (!a.cancel && (!a.username || !a.password)) throw new HttpError(400, "Enter both the username and the password.");
    if (!a.cancel) rememberTransient(a.password);
    if (!resolveSecureForm(m[1], a.cancel ? null : { username: a.username, password: a.password, save: a.save })) throw new HttpError(410, "This form is no longer waiting.");
    return {};
  }],
  // Phone access (see mobile.ts). These routes only switch it on or off and manage paired phones;
  // the phone itself talks to the separate listener.
  // The Mac's interface says "you are looking at me" every little while, so the phone is not buzzed for
  // something you are watching happen. See push.ts.
  ["presence.put", "PUT", /^\/api\/presence$/, async (_m, req) => { seenAtMac(parse(z.object({ here: z.boolean() }), await body(req)).here); return {}; }],
  ["phone.get", "GET", /^\/api\/phone$/, () => phoneStatus()],
  ["phone.put", "PUT", /^\/api\/phone$/, async (_m, req) => {
    const sent = parse(z.object({ enabled: z.boolean().optional(), remote: z.boolean().optional() }), await body(req));
    if (sent.enabled !== undefined) setPhoneAccess(sent.enabled);
    if (sent.remote !== undefined) setPhoneRemote(sent.remote);
    return phoneStatus();
  }],
  ["phone.pair", "POST", /^\/api\/phone\/pair$/, async () => {
    if (!(await phoneStatus()).listening) throw new HttpError(400, "Switch phone access on first.");
    return startPhonePairing();
  }],
  ["phone.devices.delete", "DELETE", /^\/api\/phone\/devices\/([\w-]+)$/, (m) => { removeDevice(m[1]); return phoneStatus(); }],

  // Channels: tokens and passwords go in, never out. Status only.
  ["channels.get", "GET", /^\/api\/channels$/, () => channelStatus()],
  ["channels.put", "PUT", /^\/api\/channels\/(telegram|slack|email)$/, async (m, req) => {
    const str = z.string().max(500).optional();
    const schema = m[1] === "telegram" ? z.object({ token: str, botId: str, enabled: z.boolean().optional() })
      : m[1] === "slack" ? z.object({ appToken: str, botToken: str, botId: str, enabled: z.boolean().optional() })
      : z.object({ imapHost: str, imapPort: z.number().int().min(1).max(65535).optional(), smtpHost: str, smtpPort: z.number().int().min(1).max(65535).optional(),
          user: str, password: str, allowFrom: str, authServer: str, botId: str, enabled: z.boolean().optional() });
    configure(m[1] as "telegram" | "slack" | "email", parse(schema, await body(req)));
    return channelStatus();
  }],
  ["channels.pair", "POST", /^\/api\/channels\/(telegram|slack)\/pair$/, (m) => ({ code: startPairing(m[1] as "telegram" | "slack") })],
  ["channels.delete", "DELETE", /^\/api\/channels\/(telegram|slack|email)$/, (m) => { removeChannel(m[1] as "telegram" | "slack" | "email"); return channelStatus(); }],

  // The vault: passwords go in, never out. The list carries site, username and hint only.
  ["vault.list", "GET", /^\/api\/vault$/, () => ({ logins: listLogins() })],
  ["vault.create", "POST", /^\/api\/vault$/, async (_m, req) => {
    const v = parse(z.object({ site: z.string().min(3).max(300), username: z.string().min(1).max(300), password: z.string().min(1).max(1000), hint: z.string().max(300).default("") }), await body(req));
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(siteOf(v.site))) throw new HttpError(400, "Enter the website's address, for example example.com.");
    return { id: saveLogin(v) };
  }],
  ["vault.patch", "PATCH", /^\/api\/vault\/([\w-]+)$/, async (m, req) => {
    const v = parse(z.object({ username: z.string().min(1).max(300), password: z.string().min(1).max(1000), hint: z.string().max(300) }).partial(), await body(req));
    if (!updateLogin(m[1], v)) throw new HttpError(404, "no such login");
    return {};
  }],
  ["vault.delete", "DELETE", /^\/api\/vault\/([\w-]+)$/, (m) => { removeLogin(m[1]); return {}; }],

  ["memory.delete", "DELETE", /^\/api\/memory\/([\w-]+)$/, (m) => { run("DELETE FROM memory WHERE id = ?", m[1]); return {}; }],
  // Everything any Bot may do without asking, newest first, so that it can be looked over and taken back in one place.
  ["rules.list", "GET", /^\/api\/rules$/, () => ({ rules: all("SELECT r.* FROM rules r JOIN bots b ON b.id = r.bot_id ORDER BY r.ts DESC, r.kind, r.pattern") })],
  ["rules.delete", "DELETE", /^\/api\/rules\/([\w-]+)$/, (m) => { run("DELETE FROM rules WHERE id = ?", m[1]); return {}; }],
  ["skills.delete", "DELETE", /^\/api\/skills\/([\w-]+)$/, (m) => { run("DELETE FROM skills WHERE id = ?", m[1]); return {}; }],

  ["bots.routines.create", "POST", /^\/api\/bots\/([\w-]+)\/routines$/, async (m, req, _url, who) => {
    botOr404(m[1]);
    const r = parse(routineInput, await body(req));
    if (all("SELECT id FROM routines WHERE bot_id = ?", m[1]).length >= 50) throw new HttpError(400, "A Bot can have up to 50 routines.");
    if (r.kind === "schedule" && !r.schedule) throw new HttpError(400, "A scheduled routine needs a schedule.");
    // A watch looks once before it is saved: if that fails nothing is saved, and what is there now counts as seen.
    if (r.kind === "watch") {
      const watch = watchFrom(r.trigger, who);
      const id = await addWatch(m[1], r.name, r.prompt, watch).catch((e) => { throw new HttpError(400, (e as Error).message); });
      if (r.fresh) run("UPDATE routines SET fresh = 1 WHERE id = ?", id);
      return { id };
    }
    const trigger = cleanTrigger(r.kind, r.trigger);
    const linear = r.kind === "webhook" && "source" in trigger && trigger.source === "linear";
    if (linear && !r.secret) throw new HttpError(400, "Paste the signing secret Linear shows for this webhook.");
    // A webhook routine gets a secret key. It is returned once, here, and never sent to the interface again.
    // For Linear the key is the signing secret Linear made, which the person already has.
    const key = r.kind === "webhook" ? (linear ? r.secret! : randomBytes(24).toString("base64url")) : null;
    const id = uid();
    run("INSERT INTO routines (id, bot_id, name, prompt, schedule, enabled, next_run, kind, hook_key, trigger, fresh) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)",
      id, m[1], r.name, r.prompt, JSON.stringify(r.schedule ?? { type: "interval", minutes: 60 }),
      r.kind === "schedule" ? firstRunOr400(r.schedule!, zoneOf(m[1])) : null, r.kind, key, JSON.stringify(trigger), r.fresh ? 1 : 0);
    return { id, hookKey: key && !linear ? key : undefined, ...(r.kind === "webhook" ? hookAddress(id) : {}) };
  }],
  ["routines.patch", "PATCH", /^\/api\/routines\/([\w-]+)$/, async (m, req, _url, who) => {
    const sent = parse(z.object({ enabled: z.boolean(), name: z.string().min(1).max(80), prompt: z.string().min(1).max(20000), schedule: scheduleSchema, trigger: triggerInput, fresh: z.boolean() }).partial(), await body(req));
    const r = get<Routine>("SELECT * FROM routines WHERE id = ?", m[1]);
    if (!r) throw new HttpError(404, "no such routine");
    const schedule: Schedule = sent.schedule ?? JSON.parse(r.schedule);
    // A one-time routine that has run is off; a new date switches it on again.
    const moved = r.kind === "schedule" && !!sent.schedule && JSON.stringify(sent.schedule) !== JSON.stringify(parse(scheduleSchema, JSON.parse(r.schedule)));
    const enabled = sent.enabled ?? (!!r.enabled || (moved && isSpent(r)));
    // Checked before anything is saved. A name or an instruction can still change once a one-time date has passed.
    const zone = zoneOf(r.bot_id);
    const next = r.kind !== "schedule" || !enabled ? null : moved || !r.enabled ? firstRunOr400(schedule, zone) : nextRun(schedule, Date.now(), zone) ?? r.next_run;
    // An email's or a Slack message's filters can change; a webhook's source cannot (its key was made for it).
    if (sent.trigger && (r.kind === "email" || r.kind === "slack")) run("UPDATE routines SET trigger = ? WHERE id = ?", JSON.stringify(cleanTrigger(r.kind, sent.trigger)), r.id);
    // A watch pointed somewhere else looks once first, like a new one; how often and "mentions" change freely.
    if (sent.trigger && r.kind === "watch") {
      const old = watchOf(r), next = watchFrom({ ...old, ...Object.fromEntries(Object.entries(sent.trigger).filter(([, v]) => v !== undefined)) }, who, r.id, old);
      if (sameTarget(old, next)) run("UPDATE routines SET trigger = ? WHERE id = ?", JSON.stringify(next), r.id);
      else run("UPDATE routines SET trigger = ?, watch_state = ? WHERE id = ?", JSON.stringify(next), await firstLookOr400(r.bot_id, next), r.id);
    }
    if (r.kind === "watch" && enabled && !r.enabled) resumed(get<Routine>("SELECT * FROM routines WHERE id = ?", r.id)!);
    run("UPDATE routines SET enabled = ?, name = ?, prompt = ?, schedule = ?, next_run = ?, fresh = ? WHERE id = ?",
      enabled ? 1 : 0, sent.name ?? r.name, sent.prompt ?? r.prompt, JSON.stringify(schedule), next, (sent.fresh ?? !!r.fresh) ? 1 : 0, m[1]);
    return {};
  }],
  ["routines.run", "POST", /^\/api\/routines\/([\w-]+)\/run$/, (m) => {
    const r = get<Routine>("SELECT * FROM routines WHERE id = ?", m[1]);
    if (!r) throw new HttpError(404, "no such routine");
    void (r.kind === "watch" ? testRun(r) : runRoutine(r));
    return {};
  }],
  ["routines.delete", "DELETE", /^\/api\/routines\/([\w-]+)$/, (m) => {
    run("DELETE FROM routine_runs WHERE routine_id = ?", m[1]);
    run("DELETE FROM routines WHERE id = ?", m[1]);
    return {};
  }],

  ["providers.create", "POST", /^\/api\/providers$/, async (_m, req) => {
    const p = parse(z.object({ name: z.string().min(1).max(60), base_url: z.url() }), await body(req));
    const id = uid();
    run("INSERT INTO providers (id, name, kind, base_url) VALUES (?, ?, 'openai-compat', ?)", id, p.name, p.base_url);
    return { id };
  }],
  // Keys go in, never out: the UI only learns whether one is set.
  ["providers.key.put", "PUT", /^\/api\/providers\/([\w-]+)\/key$/, async (m, req) => {
    const { key } = parse(z.object({ key: z.string().max(500) }), await body(req));
    const provider = get<{ name: string; kind: string; base_url: string | null }>("SELECT name, kind, base_url FROM providers WHERE id = ?", m[1]);
    if (!provider) throw new HttpError(404, "no such provider");
    // A mistyped key is told here, beside the box it was pasted in, and not by a Bot's first failed answer. An older key stays.
    const answer = key.trim() ? await checkKey(provider, key.trim()) : "unknown";
    if (answer === "refused") throw new HttpError(400, `${provider.name} does not accept this key, so it was not saved. ${getKey(m[1]) ? "The one before it stays." : "Copy it again, whole."}`);
    setKey(m[1], key.trim());
    return { checked: answer === "works" };
  }],
  // One you added yourself, with a mistyped address perhaps. The ones the app comes with stay; they do nothing without a key.
  ["providers.delete", "DELETE", /^\/api\/providers\/([\w-]+)$/, async (m) => {
    if (!get("SELECT 1 FROM providers WHERE id = ?", m[1])) throw new HttpError(404, "no such provider");
    if (OWN_PROVIDERS.has(m[1])) throw new HttpError(400, "This provider comes with the app. Remove its key instead.");
    const users = all<{ name: string }>("SELECT name FROM bots WHERE provider_id = ?", m[1]).map((b) => b.name.trim());
    if (users.length) throw new HttpError(409, `${users.slice(0, 3).join(", ")}${users.length > 3 ? ` and ${users.length - 3} more` : ""} ${users.length === 1 ? "uses" : "use"} this provider. Choose another model there first.`);
    setKey(m[1], "");
    run("DELETE FROM providers WHERE id = ?", m[1]);
    return {};
  }],

  // Which image model makes pictures for the Bots (images.ts). Chosen here, on the Mac, like the model keys.
  ["images.get", "GET", /^\/api\/images$/, async () => imageSettings()],
  ["images.put", "PUT", /^\/api\/images$/, async (_m, req) => {
    const { model } = parse(z.object({ model: z.string().max(120) }), await body(req));
    try { setImageModel(model.trim()); } catch (err) { throw new HttpError(400, (err as Error).message); }
    return {};
  }],

  // Connectors are added and removed only here, by the user. Bots have no tool that reaches these routes.
  ["connectors.create", "POST", /^\/api\/connectors$/, async (_m, req) => {
    const c = parse(connectorInput, await body(req));
    if (c.kind === "remote" && !c.url) throw new HttpError(400, "A remote connector needs a URL.");
    if (c.kind === "command" && !c.command?.trim()) throw new HttpError(400, "A command connector needs a command.");
    if (get("SELECT 1 FROM connectors WHERE name = ?", c.name)) throw new HttpError(400, "A connector with that name already exists.");
    const id = uid();
    run("INSERT INTO connectors (id, name, description, kind, url, command, args, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      id, c.name, c.description, c.kind, c.kind === "remote" ? c.url! : null, c.kind === "command" ? c.command!.trim() : null,
      JSON.stringify(c.kind === "command" ? c.args : []), Date.now());
    try {
      storeSecrets(id, {
        headers: toRecord(c.headers), env: toRecord(c.env),
        ...(c.client_id ? { clientId: c.client_id.trim(), clientSecret: c.client_secret.trim() || undefined } : {}),
      });
    } catch (e) { // a locked Keychain: without its secrets it is of no use, and its name would be taken at the next try
      run("DELETE FROM connectors WHERE id = ?", id);
      throw e;
    }
    return { id };
  }],
  ["connectors.delete", "DELETE", /^\/api\/connectors\/([\w-]+)$/, async (m) => { await removeConnector(m[1]); return {}; }],
  // Connect and list tools. Also how the user starts a sign-in: the status then carries the sign-in link.
  ["connectors.test", "POST", /^\/api\/connectors\/([\w-]+)\/test$/, async (m) => {
    const c = get<ConnectorRow>("SELECT * FROM connectors WHERE id = ?", m[1]);
    if (!c) throw new HttpError(404, "no such connector");
    try {
      const tools = await listTools(c);
      return { ok: true, tools: tools.map((t) => ({ name: t.name, description: t.description.split("\n")[0].slice(0, 160), reads: t.reads })) };
    } catch (e) {
      return { ok: false, error: scrub(c.id, e instanceof Error ? e.message : String(e)), status: connectorStatus(c.id) };
    }
  }],
  ["bots.connectors.put", "PUT", /^\/api\/bots\/([\w-]+)\/connectors$/, async (m, req) => {
    botOr404(m[1]);
    const { ids } = parse(z.object({ ids: z.array(z.string()).max(100) }), await body(req));
    run("DELETE FROM bot_connectors WHERE bot_id = ?", m[1]);
    for (const id of new Set(ids)) {
      if (get("SELECT 1 FROM connectors WHERE id = ?", id)) run("INSERT INTO bot_connectors (bot_id, connector_id) VALUES (?, ?)", m[1], id);
    }
    return {};
  }],

  // Whether a Bot may only read in one app. Set on the Mac: a phone may take a permission back, never widen one.
  ["bots.connectors.reads", "PUT", /^\/api\/bots\/([\w-]+)\/connectors\/([\w-]+)\/reads$/, async (m, req) => {
    botOr404(m[1]);
    if (!get("SELECT 1 FROM connectors WHERE id = ?", m[2])) throw new HttpError(404, "no such connector");
    if (parse(z.object({ only: z.boolean() }), await body(req)).only) run("INSERT OR IGNORE INTO app_reads (bot_id, connector_id) VALUES (?, ?)", m[1], m[2]);
    else run("DELETE FROM app_reads WHERE bot_id = ? AND connector_id = ?", m[1], m[2]);
    return {};
  }],

  // Teach a task: record the user's own demonstration in the visible browser. The steps come back to the
  // interface for the user to review; nothing is sent to a model from here.
  ["teach.start", "POST", /^\/api\/bots\/([\w-]+)\/teach\/start$/, async (m) => {
    const bot = botOr404(m[1]);
    if (!bot.browser) throw new HttpError(400, "Switch the web browser on for this Bot first.");
    if (anyRunning()) throw new HttpError(409, "Wait until no Bot is working, or stop it first.");
    if (recordingStatus()) throw new HttpError(409, "A recording is already in progress.");
    await startRecording(bot.id);
    bus.emit("event", { botId: "*", type: "browser" });
    return {};
  }],
  ["teach.stop", "POST", /^\/api\/teach\/stop$/, async () => {
    const r = await stopRecording();
    bus.emit("event", { botId: "*", type: "browser" });
    return r ?? { botId: "", steps: [] };
  }],

  // "Take control": show the Bots' browser as a normal window so the user can sign in, then hide it again.
  ["browser.mode", "POST", /^\/api\/browser\/mode$/, async (_m, req) => {
    const { headed } = parse(z.object({ headed: z.boolean() }), await body(req));
    if (anyRunning()) throw new HttpError(409, "Wait until no Bot is working, or stop it first.");
    if (recordingStatus()) throw new HttpError(409, "Finish the recording first.");
    await setHeaded(headed);
    bus.emit("event", { botId: "*", type: "browser" });
    return {};
  }],

  ["files.get", "GET", /^\/api\/files$/, (_m, _req, url, who) => {
    const rel = url.searchParams.get("path") || ".";
    try {
      const p = resolveInWorkspace(rel);
      // The workspace is also the home folder of the Bots' shell, so tools keep their own settings and sign-in
      // tokens there in hidden files and under Library. A phone is shown the work, not those.
      const phone = who.via === "phone";
      if (phone && privatePath(path.relative(fs.realpathSync(WORKSPACE), p))) throw new Error("That part of the workspace can only be opened on the Mac.");
      if (fs.statSync(p).isDirectory()) {
        const entries = listDir(rel);
        return { dir: true, entries: phone ? entries.filter((e) => !privatePath(path.join(path.relative(fs.realpathSync(WORKSPACE), p), e.name))) : entries };
      }
      const size = fs.statSync(p).size;
      const buf = fs.readFileSync(p).subarray(0, 100_000);
      const binary = buf.includes(0);
      return { dir: false, size, binary, truncated: size > buf.length, content: binary ? "" : buf.toString("utf8"), image: !!sniffImage(buf) };
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "cannot read");
    }
  }],

  // An image from the workspace, for a chat or the file viewer. Images only, judged by their bytes and served
  // with that fixed type: a text file, a web page or an SVG is never handed to a browser this way.
  ["files.image", "GET", /^\/api\/files\/image$/, (_m, _req, url, who): Raw => {
    const rel = url.searchParams.get("path") ?? "";
    if (who.via === "phone" && privatePath(path.normalize(rel))) throw new HttpError(404, "no picture");
    const pic = readPicture(rel);
    if (!pic) throw new HttpError(404, "no picture");
    return { raw: pic.raw, type: pic.type, cache: "private, max-age=600" };
  }],

  // Pictures and files. These carry bytes, not JSON.
  ["bots.avatar.get", "GET", /^\/api\/bots\/([\w-]+)\/avatar$/, (m): Raw => {
    const file = path.join(AVATARS, m[1]);
    const raw = fs.existsSync(file) ? fs.readFileSync(file) : null;
    const type = raw && sniffImage(raw);
    if (!raw || !type) throw new HttpError(404, "no picture");
    return { raw, type, cache: "private, max-age=31536000" };
  }],
  ["bots.avatar.put", "PUT", /^\/api\/bots\/([\w-]+)\/avatar$/, async (m, req) => {
    botOr404(m[1]);
    const buf = await rawBody(req, 2_000_000);
    if (!sniffImage(buf)) throw new HttpError(400, "Use a PNG, JPEG, WebP or GIF image.");
    fs.writeFileSync(path.join(AVATARS, m[1]), buf);
    run("UPDATE bots SET avatar = ? WHERE id = ?", Date.now(), m[1]);
    return {};
  }],
  ["groups.upload", "POST", /^\/api\/groups\/([\w-]+)\/upload$/, async (m, req, url) => {
    if (!get("SELECT 1 FROM groups WHERE id = ?", m[1])) throw new HttpError(404, "no such group");
    return saveUpload(req, url);
  }],
  ["bots.upload", "POST", /^\/api\/bots\/([\w-]+)\/upload$/, async (m, req, url) => {
    botOr404(m[1]);
    return saveUpload(req, url);
  }],
  ["bots.seen.shot", "GET", /^\/api\/bots\/([\w-]+)\/seen\/([a-f0-9]{16})\.jpg$/, (m): Raw => {
    const raw = seenShot(m[1], m[2]);
    if (!raw) throw new HttpError(404, "no picture");
    return { raw, type: "image/jpeg", cache: "private, max-age=86400" };
  }],
  ["bots.browser.shot", "GET", /^\/api\/bots\/([\w-]+)\/browser\/shot$/, (m): Raw => {
    const raw = screenshot(m[1]);
    if (!raw) throw new HttpError(404, "no picture");
    return { raw, type: "image/jpeg", cache: "no-store" };
  }],
];

/** The route a request is for, or null. Nothing is run and no body is read here. */
export function findRoute(method: string, pathname: string) {
  for (const [name, m, pattern, handler] of routes) {
    if (m !== method) continue;
    const match = pathname.match(pattern);
    if (match) return { name, match, handler };
  }
  return null;
}

/** Changes to what every open app shows: the Bots and groups, how they are set up, and the settings. */
const SETUP = new Set(["bots.create", "bots.import", "teams.create", "bots.patch", "bots.delete", "bots.primary", "bots.checkin", "bots.duplicate", "bots.avatar.put",
  "groups.create", "groups.patch", "groups.delete", "settings.put", "bots.routines.create", "routines.patch", "routines.delete", "pages.put", "pages.delete", "pages.restore",
  "bots.memory.create", "memory.patch", "memory.delete", "rules.delete", "skills.delete", "bots.connectors.put", "bots.connectors.reads", "connectors.create", "connectors.delete",
  "providers.create", "providers.key.put", "providers.delete"]);
let setupSoon: NodeJS.Timeout | undefined;
function held() { bus.emit("event", { botId: "*", type: "setup" }); }
/** Runs a route. What it changed is told to every open app, so that a Bot made or renamed on the phone shows on the Mac at once. */
export async function runRoute(route: NonNullable<ReturnType<typeof findRoute>>, req: http.IncomingMessage, url: URL, who: Caller) {
  const out = await route.handler(route.match, req, url, who);
  // Changes close together are told once. The wait is not begun again by the next one, or a steady row of them would never be told.
  if (SETUP.has(route.name)) setupSoon ??= setTimeout(() => { setupSoon = undefined; bus.emit("event", { botId: "*", type: "setup" }); }, 100);
  return out;
}

export function writeAnswer(res: http.ServerResponse, out: unknown) {
  if (out && typeof out === "object" && Buffer.isBuffer((out as Raw).raw)) {
    const r = out as Raw;
    res.writeHead(200, { "content-type": r.type, "x-content-type-options": "nosniff", "cache-control": r.cache, ...(r.name ? { "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(r.name).replace(/'/g, "%27")}` } : {}) }).end(r.raw);
  } else {
    // A long answer (a chat's messages, the Library) goes out compressed when the asker takes that: about an
    // eighth of the size, which is what a phone away from home waits for. Done off the main thread.
    const body = Buffer.from(JSON.stringify(out ?? {}));
    const plain = () => res.writeHead(200, { "content-type": "application/json" }).end(body);
    if (body.length < 4096 || !/\bgzip\b/.test(String(res.req?.headers["accept-encoding"] ?? ""))) { plain(); return; }
    zlib.gzip(body, { level: 4 }, (err, packed) => {
      if (err) plain();
      else res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip", vary: "accept-encoding" }).end(packed);
    });
  }
}
export function writeError(res: http.ServerResponse, e: unknown) {
  const status = e instanceof HttpError ? e.status : 500;
  if (status === 500) console.error(e);
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: e instanceof Error ? e.message : "error" }));
}

/**
 * A request from a paired phone, already checked for its token by mobile.ts. "/m/api/..." is the same
 * table as "/api/...", but only the routes named in PHONE_ALLOW exist here: anything else is "not found",
 * decided before any of the request's body is read.
 */
export async function servePhone(req: http.IncomingMessage, res: http.ServerResponse, url: URL, device: { id: string; name: string; kind: string }) {
  try {
    const pathname = url.pathname.slice(2); // "/m/api/x" -> "/api/x"
    const route = findRoute(req.method ?? "GET", pathname);
    if (!route || !PHONE_ALLOW.has(route.name)) throw new HttpError(404, "not found");
    writeAnswer(res, await runRoute(route, req, url, { via: "phone", device }));
  } catch (e) {
    writeError(res, e);
  }
}
