import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import { DATA_DIR, WORKSPACE, all, get, getKey, getSetting, run, setKey, setSetting, tokensToday, uid } from "./db.ts";
import { capDollars, customPriced, spentToday } from "./costs.ts";
import { TEMPLATES } from "./templates.ts";
import { anyRunning, bus, isRunning, newConversation, queued, resolveApproval, resolveSecureForm, stopBot, submit } from "./agent.ts";
import { createGroup, deleteGroup, membersOf, postToGroup, type Group } from "./groups.ts";
import { phoneStatus, remoteAddress, removeDevice, setPhoneAccess, setPhoneRemote, startPhonePairing } from "./mobile.ts";
import { badgeSoon, countUnreadWith, seenAtMac } from "./push.ts";
import { channelStatus, configure, removeChannel, startPairing } from "./channels.ts";
import { listLogins, rememberTransient, removeLogin, saveLogin, siteOf, updateLogin } from "./vault.ts";
import type { ImageInput } from "./providers/types.ts";
import { browserStatus, closePage, recordingStatus, screenshot, setHeaded, shutdownBrowser, startRecording, stopRecording } from "./browser.ts";
import { connectorStatus, connectorsFor, listTools, removeConnector, scrub, storeSecrets, type ConnectorRow } from "./connectors.ts";
import { listDir, type BotRow } from "./tools.ts";
import { resolveInWorkspace } from "./sandbox.ts";
import { describeSchedule, nextRun, scheduleSchema } from "./schedule.ts";
import { runRoutine, type Routine } from "./scheduler.ts";
import { PHONE_ALLOW, trimForPhone } from "./phone-policy.ts";
import { privatePath, readPicture, sniffImage } from "./pictures.ts";
import { MAX_SPEECH_CHARS, VOICES, speak, warmSpeech } from "./speech.ts";
import { backupNow, backupStatus, revealBackup } from "./backup.ts";

// What the app can be asked to do. Two doors lead here: the web server on this Mac (index.ts), which serves
// every route to this Mac's own browser tabs, and the phone door (mobile.ts), which serves a named few.

export const PORT = Number(process.env.PORT ?? 8787);

// Claude model ids; other providers take whatever model name the user types.
const CLAUDE_MODELS = ["claude-opus-5-5", "claude-fable-5-2", "claude-sonnet-5-5", "claude-haiku-5-5"];
const COLORS = ["#1285ff", "#9359ff", "#00c96f", "#ff6a00", "#ff309d", "#04bba8", "#ff9800", "#ff2a3f", "#94633d", "#777777"];
const SHAPE_NAMES = ["circle", "blob", "square", "pill", "triangle", "hex", "cloud", "drop", "sparkle", "clover", "bloom", "splat", "pentagon"] as const;

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

async function body(req: http.IncomingMessage): Promise<any> {
  if (!/^application\/json/.test(req.headers["content-type"] ?? "")) throw new HttpError(415, "JSON only");
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 2_000_000) throw new HttpError(413, "too large");
  }
  return raw ? JSON.parse(raw) : {};
}
const parse = <S extends z.ZodType>(schema: S, value: unknown): z.infer<S> => {
  const r = schema.safeParse(value);
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return r.data;
};
const botOr404 = (id: string) => {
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
const toRecord = (list: { name: string; value: string }[]) => Object.fromEntries(list.map((p) => [p.name.trim(), p.value]));
const routineInput = z.object({
  name: z.string().min(1).max(80), prompt: z.string().min(1).max(20000),
  kind: z.enum(["schedule", "webhook"]).default("schedule"), schedule: scheduleSchema.optional(),
});
const SETTING_KEYS = ["about_you", "review_rules", "theme", "accent", "daily_cap_usd", "model_prices", "rollover_tokens"] as const;
const settingsInput = z.object({
  about_you: z.string().max(4000), theme: z.enum(["dark", "light", "system"]), accent: z.enum(["bot", "neutral"]),
  daily_cap_usd: z.number().min(0).max(100_000),
  // Prices per million tokens for models the app has no price for (not Claude). Set on the Mac only.
  model_prices: z.record(z.string().min(1).max(200), z.object({ input: z.number().min(0).max(10_000), output: z.number().min(0).max(10_000) })),
  rollover_tokens: z.number().int().min(0).max(900_000),
  review_rules: z.array(z.object({ mode: z.enum(["allow", "ask"]), text: z.string().min(1).max(1000) })).max(40),
}).partial();
const settingsOut = () => ({
  about_you: getSetting("about_you"), theme: getSetting("theme"), accent: getSetting("accent"),
  daily_cap_usd: capDollars(), model_prices: JSON.parse(getSetting("model_prices") || "{}"), rollover_tokens: Number(getSetting("rollover_tokens")), review_rules: JSON.parse(getSetting("review_rules") || "[]"),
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
    preview: d ? `${who ? who + ": " : ""}${String(d.text ?? "").replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim().slice(0, 80)}` : "",
    lastTs: last?.ts ?? g.created, unread: !!last && last.ts > g.read_at && !!last.bot_id,
  };
}
function botSummary(b: BotRow) {
  const last = get("SELECT ts, kind, data FROM items WHERE bot_id = ? AND group_id = '' AND kind IN ('assistant', 'user', 'handoff', 'error') ORDER BY ts DESC, rowid DESC LIMIT 1", b.id);
  const d = last ? JSON.parse(last.data) : null;
  const attention = !!get("SELECT 1 FROM items WHERE bot_id = ? AND kind IN ('approval', 'secure_form') AND json_extract(data, '$.status') = 'pending'", b.id);
  return {
    ...b, running: isRunning(b.id), queued: queued(b.id), attention,
    preview: d ? String(d.text ?? "").replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim().slice(0, 90) : "",
    lastTs: last?.ts ?? 0,
    unread: !!last && last.ts > b.read_at && !(last.kind === "user" && d.origin === "chat"),
  };
}

/** A short stretch of text around the first place `needle` occurs, for a search result. */
function snippet(text: string, needle: string, before = 50, after = 130) {
  const flat = text.replace(/```[^]*?```/g, " ").replace(/[*_`#>|]+/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\s+/g, " ").trim();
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
export type Raw = { raw: Buffer; type: string; cache: string };
type Route = (m: RegExpMatchArray, req: http.IncomingMessage, url: URL, who: Caller) => Promise<unknown> | unknown;

// Every route has a name. The phone door (mobile.ts) serves only the names listed in phone-policy.ts,
// so adding a route here never opens it to a phone by accident.
// The number on the phone app's icon (see push.ts): the chats it marks as unread or waiting for you.
countUnreadWith(() =>
  all<BotRow>("SELECT * FROM bots WHERE hidden = 0").map(botSummary).filter((b) => b.unread || b.attention).length
  + all<Group>("SELECT * FROM groups").map(groupSummary).filter((g) => g.unread).length);

export const routes: [name: string, method: string, pattern: RegExp, handler: Route][] = [
  ["state", "GET", /^\/api\/state$/, (_m, _req, _url, who) => ({
    bots: all<BotRow>("SELECT * FROM bots ORDER BY created").map(botSummary),
    groups: all<Group>("SELECT * FROM groups ORDER BY created").map(groupSummary),
    templates: TEMPLATES,
    settings: settingsOut(),
    providers: all("SELECT * FROM providers ORDER BY rowid").map((p) => ({ ...p, hasKey: !!getKey(p.id) })),
    skills: all("SELECT * FROM skills ORDER BY name"),
    // A phone learns that a connector exists and whether it is connected: not its command, address or sign-in link.
    connectors: all<ConnectorRow>("SELECT * FROM connectors ORDER BY name").map((c) => who.via === "phone"
      ? { id: c.id, name: c.name, description: c.description, kind: c.kind, status: { state: connectorStatus(c.id).state } }
      : { ...c, args: JSON.parse(c.args), status: connectorStatus(c.id) }),
    claudeModels: CLAUDE_MODELS,
    // Where a paired phone can reach this Mac from away, so it need not be paired again to learn it.
    // `limited` tells this interface, opened from another Mac through the same door, to leave out what the door refuses.
    ...(who.via === "phone" ? { remote: remoteAddress(), limited: true } : {}),
  })],

  ["bots.create", "POST", /^\/api\/bots$/, async (_m, req) => {
    const raw = await body(req);
    const b = parse(botInput, raw);
    if (!get("SELECT 1 FROM providers WHERE id = ?", b.provider_id)) throw new HttpError(400, "unknown provider");
    const id = uid();
    const count = all("SELECT id FROM bots").length;
    const color = b.color ?? COLORS[count % COLORS.length];
    const shapes = SHAPE_NAMES;
    // Auto Review is on for new Bots unless the request says otherwise.
    run("INSERT INTO bots (id, name, color, job, provider_id, model, effort, network, browser, auto_review, shape, is_primary, created, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, b.name, color, b.job, b.provider_id, b.model, b.effort, b.network ? 1 : 0, b.browser ? 1 : 0, raw.auto_review === false ? 0 : 1,
      raw.shape ? b.shape : shapes[count % shapes.length], count === 0 ? 1 : 0, Date.now(), Date.now()); // the first Bot starts as the primary one
    return { id };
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
      pages: all("SELECT id, title, updated FROM pages WHERE bot_id = ? ORDER BY updated DESC", bot.id),
      items: who.via === "phone" ? items.map(trimForPhone) : items,
      more,
      memory: all("SELECT * FROM memory WHERE bot_id = ? ORDER BY ts", bot.id),
      rules: all("SELECT * FROM rules WHERE bot_id = ? ORDER BY kind, pattern", bot.id),
      browser: browserStatus(bot.id),
      connectorIds: connectorsFor(bot.id).map((c) => c.id),
      routines: all("SELECT * FROM routines WHERE bot_id = ? ORDER BY rowid", bot.id).map((r) => {
        const schedule = JSON.parse(r.schedule);
        return {
          ...r, schedule, scheduleText: r.kind === "webhook" ? "when its webhook is called" : describeSchedule(schedule),
          hook_key: undefined, hookUrl: r.kind === "webhook" ? `http://localhost:${PORT}/hooks/${r.id}` : undefined,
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
    run("UPDATE bots SET name = ?, job = ?, provider_id = ?, model = ?, effort = ?, network = ?, browser = ?, pinned = ?, hidden = ?, section = ?, shape = ?, color = ?, notifications = ?, auto_review = ?, label = ? WHERE id = ?",
      b.name, b.job, b.provider_id, b.model, b.effort, b.network ? 1 : 0, b.browser ? 1 : 0, b.pinned ? 1 : 0, b.hidden ? 1 : 0,
      b.section.trim(), b.shape, b.color ?? cur.color, b.notifications ? 1 : 0, b.auto_review ? 1 : 0, b.label.trim(), m[1]);
    return {};
  }],
  ["bots.delete", "DELETE", /^\/api\/bots\/([\w-]+)$/, (m) => {
    stopBot(m[1]);
    void closePage(m[1]);
    run("DELETE FROM routine_runs WHERE routine_id IN (SELECT id FROM routines WHERE bot_id = ?)", m[1]);
    for (const t of ["items", "memory", "rules", "routines", "bot_connectors", "pages", "inbox", "usage", "group_members"]) run(`DELETE FROM ${t} WHERE bot_id = ?`, m[1]);
    fs.rmSync(path.join(AVATARS, m[1]), { force: true });
    run("DELETE FROM history WHERE conv_id IN (SELECT id FROM conversations WHERE bot_id = ?)", m[1]);
    run("DELETE FROM conversations WHERE bot_id = ?", m[1]);
    run("DELETE FROM bots WHERE id = ?", m[1]);
    return {};
  }],
  // Search inside chats and Pages: what was said (by you, a Bot, or one Bot to another) and what Pages hold.
  // Tool output and the Bots' own thinking are left out. Newest first; the phone gets the same answer.
  ["search", "GET", /^\/api\/search$/, (_m, _req, url) => {
    const q = (url.searchParams.get("q") ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
    if (q.length < 2) return { q, messages: [], pages: [] };
    const like = containing(q);
    const messages = all(`SELECT i.id, i.bot_id, i.group_id, i.ts, i.kind, json_extract(i.data, '$.text') AS text, json_extract(i.data, '$.origin') AS origin
      FROM items i WHERE i.kind IN ('user', 'assistant', 'handoff') AND json_extract(i.data, '$.text') LIKE ? ESCAPE '\\'
      ORDER BY i.ts DESC LIMIT 30`, like)
      .map((r) => ({ id: r.id, bot_id: r.bot_id, group_id: r.group_id, ts: r.ts, kind: r.kind, origin: r.origin ?? "", snippet: snippet(String(r.text ?? ""), q) }));
    const pages = all("SELECT id, bot_id, title, content, updated FROM pages WHERE title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\' ORDER BY updated DESC LIMIT 15", like, like)
      .map((p) => ({ id: p.id, bot_id: p.bot_id, title: p.title, updated: p.updated, snippet: snippet(String(p.content), q, 40, 110) }));
    return { q, messages, pages };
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
    return { waiting: who.via === "phone" ? waiting.map(trimForPhone) : waiting, runs, replies, pages, spend: { today: spentToday(), cap: capDollars() } };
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
    return settingsOut();
  }],
  ["bots.messages", "POST", /^\/api\/bots\/([\w-]+)\/messages$/, async (m, req, _url, who) => {
    const bot = botOr404(m[1]);
    const msg = parse(z.object({ text: z.string().max(100_000).default(""), files: z.array(z.string().max(300)).max(10).default([]) }), await body(req));
    if (!msg.text.trim() && !msg.files.length) throw new HttpError(400, "Write a message or attach a file.");
    // Attached files were saved by the upload route below. Small images among them are also shown to the model.
    const images: ImageInput[] = [];
    const files: string[] = [];
    for (const f of msg.files) {
      const p = resolveInWorkspace(f);
      if (!p.startsWith(path.join(fs.realpathSync(WORKSPACE), "uploads") + path.sep) || !fs.existsSync(p)) throw new HttpError(400, "unknown attachment");
      files.push(f);
      if (images.length < 4 && fs.statSync(p).size <= 4_000_000) {
        const buf = fs.readFileSync(p);
        const type = sniffImage(buf);
        if (type) images.push({ mediaType: type, data: buf.toString("base64") });
      }
    }
    run("UPDATE bots SET read_at = ? WHERE id = ?", Date.now(), bot.id);
    badgeSoon();
    const wasBusy = isRunning(bot.id);
    void submit(bot.id, { text: msg.text.trim() || "(see the attached files)", origin: "chat", files, images, via: who.via === "phone" ? (who.device.kind === "mac" ? who.device.name : "iPhone") : undefined });
    return { queued: wasBusy };
  }],
  ["bots.read", "POST", /^\/api\/bots\/([\w-]+)\/read$/, (m) => { run("UPDATE bots SET read_at = ? WHERE id = ?", Date.now(), m[1]); badgeSoon(); return {}; }],
  ["bots.primary", "POST", /^\/api\/bots\/([\w-]+)\/primary$/, (m) => {
    botOr404(m[1]);
    run("UPDATE bots SET is_primary = (id = ?)", m[1]);
    return {};
  }],
  ["bots.duplicate", "POST", /^\/api\/bots\/([\w-]+)\/duplicate$/, (m) => {
    const b = botOr404(m[1]);
    const id = uid();
    // A copy takes the setup, not the history, memory or permissions.
    run("INSERT INTO bots (id, name, color, job, provider_id, model, effort, network, browser, auto_review, shape, section, created, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)",
      id, `${b.name.trim()} copy`.slice(0, 60), b.color, b.job, b.provider_id, b.model, b.effort, b.auto_review, b.shape, b.section, Date.now(), Date.now());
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
    const { name } = parse(z.object({ name: z.string().min(1).max(60) }), await body(req));
    run("UPDATE groups SET name = ? WHERE id = ?", name.trim(), m[1]);
    return {};
  }],
  ["groups.delete", "DELETE", /^\/api\/groups\/([\w-]+)$/, (m) => { deleteGroup(m[1]); return {}; }],
  ["groups.messages", "POST", /^\/api\/groups\/([\w-]+)\/messages$/, async (m, req) => {
    const { text } = parse(z.object({ text: z.string().min(1).max(100_000) }), await body(req));
    try { postToGroup(m[1], text.trim()); } catch (e) { throw new HttpError(400, e instanceof Error ? e.message : "error"); }
    return {};
  }],
  ["groups.read", "POST", /^\/api\/groups\/([\w-]+)\/read$/, (m) => { run("UPDATE groups SET read_at = ? WHERE id = ?", Date.now(), m[1]); badgeSoon(); return {}; }],
  ["groups.stop", "POST", /^\/api\/groups\/([\w-]+)\/stop$/, (m) => { for (const b of membersOf(m[1])) stopBot(b.id); return {}; }],

  ["pages.get", "GET", /^\/api\/pages\/([\w-]+)$/, (m) => get("SELECT * FROM pages WHERE id = ?", m[1]) ?? (() => { throw new HttpError(404, "no such page"); })()],
  ["pages.put", "PUT", /^\/api\/pages\/([\w-]+)$/, async (m, req) => {
    const p = parse(z.object({ title: z.string().min(1).max(120), content: z.string().max(200_000) }), await body(req));
    run("UPDATE pages SET title = ?, content = ?, updated = ? WHERE id = ?", p.title, p.content, Date.now(), m[1]);
    return {};
  }],
  ["pages.delete", "DELETE", /^\/api\/pages\/([\w-]+)$/, (m) => { run("DELETE FROM pages WHERE id = ?", m[1]); return {}; }],

  // Clears the Bots' shared workspace. Conversations, memory and settings are kept.
  ["computer.reset", "POST", /^\/api\/computer\/reset$/, () => {
    if (anyRunning()) throw new HttpError(409, "Wait until no Bot is working, or stop it first.");
    const root = fs.realpathSync(WORKSPACE);
    for (const e of fs.readdirSync(root)) fs.rmSync(path.join(root, e), { recursive: true, force: true });
    fs.mkdirSync(path.join(root, ".tmp"), { recursive: true });
    return {};
  }],
  ["browser.signout", "POST", /^\/api\/browser\/signout$/, async () => {
    if (anyRunning()) throw new HttpError(409, "Wait until no Bot is working, or stop it first.");
    await shutdownBrowser();
    fs.rmSync(path.join(DATA_DIR, "browser-profile"), { recursive: true, force: true });
    fs.rmSync(path.join(DATA_DIR, "browser-cookies.json"), { force: true });
    return {};
  }],
  ["bots.stop", "POST", /^\/api\/bots\/([\w-]+)\/stop$/, (m) => { stopBot(m[1]); return {}; }],
  ["bots.reset", "POST", /^\/api\/bots\/([\w-]+)\/reset$/, (m) => {
    const bot = botOr404(m[1]);
    if (isRunning(bot.id)) throw new HttpError(409, "Stop the Bot first.");
    newConversation(bot, "New conversation. Memory carries over.");
    return {};
  }],

  ["approvals.decide", "POST", /^\/api\/approvals\/([\w-]+)$/, async (m, req, _url, who) => {
    const { decision } = parse(z.object({ decision: z.enum(["once", "always", "deny"]) }), await body(req));
    // A phone can allow once or deny. Saving an "always allow" rule stays on the Mac.
    if (who.via === "phone" && decision === "always") throw new HttpError(403, "To always allow this, answer in KodeBots on the Mac.");
    if (!resolveApproval(m[1], decision)) throw new HttpError(410, "This approval is no longer waiting.");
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
  ["rules.delete", "DELETE", /^\/api\/rules\/([\w-]+)$/, (m) => { run("DELETE FROM rules WHERE id = ?", m[1]); return {}; }],
  ["skills.delete", "DELETE", /^\/api\/skills\/([\w-]+)$/, (m) => { run("DELETE FROM skills WHERE id = ?", m[1]); return {}; }],

  ["bots.routines.create", "POST", /^\/api\/bots\/([\w-]+)\/routines$/, async (m, req) => {
    botOr404(m[1]);
    const r = parse(routineInput, await body(req));
    if (all("SELECT id FROM routines WHERE bot_id = ?", m[1]).length >= 50) throw new HttpError(400, "A Bot can have up to 50 routines.");
    if (r.kind === "schedule" && !r.schedule) throw new HttpError(400, "A scheduled routine needs a schedule.");
    // A webhook routine gets a secret key. It is returned once, here, and never sent to the interface again.
    const key = r.kind === "webhook" ? randomBytes(24).toString("base64url") : null;
    const id = uid();
    run("INSERT INTO routines (id, bot_id, name, prompt, schedule, enabled, next_run, kind, hook_key) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)",
      id, m[1], r.name, r.prompt, JSON.stringify(r.schedule ?? { type: "interval", minutes: 60 }),
      r.kind === "schedule" ? nextRun(r.schedule!, Date.now()) : null, r.kind, key);
    return { id, hookKey: key ?? undefined };
  }],
  ["routines.patch", "PATCH", /^\/api\/routines\/([\w-]+)$/, async (m, req) => {
    const sent = parse(z.object({ enabled: z.boolean(), name: z.string().min(1).max(80), prompt: z.string().min(1).max(20000), schedule: scheduleSchema }).partial(), await body(req));
    const r = get<Routine>("SELECT * FROM routines WHERE id = ?", m[1]);
    if (!r) throw new HttpError(404, "no such routine");
    const enabled = sent.enabled ?? !!r.enabled;
    const schedule = sent.schedule ?? JSON.parse(r.schedule);
    run("UPDATE routines SET enabled = ?, name = ?, prompt = ?, schedule = ?, next_run = ? WHERE id = ?",
      enabled ? 1 : 0, sent.name ?? r.name, sent.prompt ?? r.prompt, JSON.stringify(schedule),
      enabled && r.kind === "schedule" ? nextRun(schedule, Date.now()) : null, m[1]);
    return {};
  }],
  ["routines.run", "POST", /^\/api\/routines\/([\w-]+)\/run$/, (m) => {
    const r = get<Routine>("SELECT * FROM routines WHERE id = ?", m[1]);
    if (!r) throw new HttpError(404, "no such routine");
    void runRoutine(r);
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
    if (!get("SELECT 1 FROM providers WHERE id = ?", m[1])) throw new HttpError(404, "no such provider");
    setKey(m[1], key.trim());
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
    storeSecrets(id, {
      headers: toRecord(c.headers), env: toRecord(c.env),
      ...(c.client_id ? { clientId: c.client_id.trim(), clientSecret: c.client_secret.trim() || undefined } : {}),
    });
    return { id };
  }],
  ["connectors.delete", "DELETE", /^\/api\/connectors\/([\w-]+)$/, async (m) => { await removeConnector(m[1]); return {}; }],
  // Connect and list tools. Also how the user starts a sign-in: the status then carries the sign-in link.
  ["connectors.test", "POST", /^\/api\/connectors\/([\w-]+)\/test$/, async (m) => {
    const c = get<ConnectorRow>("SELECT * FROM connectors WHERE id = ?", m[1]);
    if (!c) throw new HttpError(404, "no such connector");
    try {
      const tools = await listTools(c);
      return { ok: true, tools: tools.map((t) => ({ name: t.name, description: t.description.split("\n")[0].slice(0, 160) })) };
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
  ["bots.upload", "POST", /^\/api\/bots\/([\w-]+)\/upload$/, async (m, req, url) => {
    botOr404(m[1]);
    const buf = await rawBody(req, 20_000_000);
    const name = path.basename(url.searchParams.get("name") ?? "file").replace(/[^\w. -]/g, "_").slice(0, 100) || "file";
    const rel = path.join("uploads", `${Date.now().toString(36)}-${name}`);
    const target = resolveInWorkspace(rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, buf);
    return { path: rel, name, size: buf.length, image: !!sniffImage(buf) };
  }],
  // Natural voices for voice chat (see speech.ts). "warm" starts loading the model when voice chat opens, so the
  // first answer is not kept waiting for it.
  ["speech.warm", "POST", /^\/api\/speech\/warm$/, () => { warmSpeech(); return { ok: true }; }],
  ["speech", "POST", /^\/api\/speech$/, async (_m, req): Promise<Raw> => {
    const s = parse(z.object({ text: z.string().trim().min(1).max(MAX_SPEECH_CHARS), voice: z.enum(VOICES).default("af_heart") }), await body(req));
    let raw: Buffer;
    try { raw = await speak(s.text, s.voice); }
    catch { throw new HttpError(503, "The natural voice is not available on the Mac right now."); }
    return { raw, type: "audio/wav", cache: "no-store" };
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

export function writeAnswer(res: http.ServerResponse, out: unknown) {
  if (out && typeof out === "object" && Buffer.isBuffer((out as Raw).raw)) {
    const r = out as Raw;
    res.writeHead(200, { "content-type": r.type, "x-content-type-options": "nosniff", "cache-control": r.cache }).end(r.raw);
  } else {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out ?? {}));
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
    writeAnswer(res, await route.handler(route.match, req, url, { via: "phone", device }));
  } catch (e) {
    writeError(res, e);
  }
}
