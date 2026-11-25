import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { DATA_DIR, ROOT, WORKSPACE, all, get, getKey, getSetting, run, setKey, setSetting, tokensToday, uid } from "./db.ts";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { TEMPLATES } from "./templates.ts";
import { anyRunning, bus, isRunning, newConversation, queued, resolveApproval, resolveSecureForm, stopBot, submit } from "./agent.ts";
import { createGroup, deleteGroup, membersOf, postToGroup, type Group } from "./groups.ts";
import { applyPhoneAccess, phoneStatus, removeDevice, setPhoneAccess, startPhonePairing } from "./mobile.ts";
import { channelStatus, configure, removeChannel, startChannels, startPairing } from "./channels.ts";
import { listLogins, rememberTransient, removeLogin, saveLogin, siteOf, updateLogin } from "./vault.ts";
import type { ImageInput } from "./providers/types.ts";
import { browserStatus, closePage, recordingStatus, screenshot, setHeaded, shutdownBrowser, startRecording, stopRecording } from "./browser.ts";
import {
  REDIRECT_PATH, connectorStatus, connectorsFor, finishOAuth, listTools, removeConnector, scrub, setRedirectBase,
  shutdownConnectors, storeSecrets, type ConnectorRow,
} from "./connectors.ts";
import { listDir, type BotRow } from "./tools.ts";
import { resolveInWorkspace } from "./sandbox.ts";
import { describeSchedule, nextRun, scheduleSchema } from "./schedule.ts";
import { runRoutine, startScheduler, type Routine } from "./scheduler.ts";

const PORT = Number(process.env.PORT ?? 8787);
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const ORIGINS = new Set([...HOSTS].map((h) => `http://${h}`));

// Claude model ids; other providers take whatever model name the user types.
const CLAUDE_MODELS = ["claude-opus-5-5", "claude-fable-5-2", "claude-sonnet-5-5", "claude-haiku-5-5"];
const COLORS = ["#5f8df0", "#8b5cf6", "#6fc16d", "#e07f2e", "#de5598", "#6cb3a4", "#e3a637", "#d5534a", "#8a6a3c", "#777777"];
const SHAPE_NAMES = ["circle", "blob", "square", "pill", "triangle", "hex", "cloud", "drop"] as const;

class HttpError extends Error {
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
const SETTING_KEYS = ["about_you", "review_rules", "theme", "accent", "daily_cap", "rollover_tokens"] as const;
const settingsInput = z.object({
  about_you: z.string().max(4000), theme: z.enum(["dark", "light", "system"]), accent: z.enum(["bot", "neutral"]),
  daily_cap: z.number().int().min(0).max(1_000_000_000),
  rollover_tokens: z.number().int().min(0).max(900_000),
  review_rules: z.array(z.object({ mode: z.enum(["allow", "ask"]), text: z.string().min(1).max(1000) })).max(40),
}).partial();
const settingsOut = () => ({
  about_you: getSetting("about_you"), theme: getSetting("theme"), accent: getSetting("accent"),
  daily_cap: Number(getSetting("daily_cap")), rollover_tokens: Number(getSetting("rollover_tokens")), review_rules: JSON.parse(getSetting("review_rules") || "[]"),
});

const AVATARS = path.join(DATA_DIR, "avatars");
fs.mkdirSync(AVATARS, { recursive: true });
// Only real raster images are accepted, judged by their first bytes, and they are served back with that
// fixed type: a Bot or a web page cannot smuggle a script or SVG into the app this way.
function sniffImage(b: Buffer): ImageInput["mediaType"] | null {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP") return "image/webp";
  if (b.subarray(0, 4).toString() === "GIF8") return "image/gif";
  return null;
}
async function rawBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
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

type Route = (m: RegExpMatchArray, req: http.IncomingMessage, url: URL) => Promise<unknown> | unknown;
const routes: [string, RegExp, Route][] = [
  ["GET", /^\/api\/state$/, () => ({
    bots: all<BotRow>("SELECT * FROM bots ORDER BY created").map(botSummary),
    groups: all<Group>("SELECT * FROM groups ORDER BY created").map(groupSummary),
    templates: TEMPLATES,
    settings: settingsOut(),
    providers: all("SELECT * FROM providers ORDER BY rowid").map((p) => ({ ...p, hasKey: !!getKey(p.id) })),
    skills: all("SELECT * FROM skills ORDER BY name"),
    connectors: all<ConnectorRow>("SELECT * FROM connectors ORDER BY name").map((c) => ({ ...c, args: JSON.parse(c.args), status: connectorStatus(c.id) })),
    claudeModels: CLAUDE_MODELS,
  })],

  ["POST", /^\/api\/bots$/, async (_m, req) => {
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
  ["GET", /^\/api\/bots\/([\w-]+)$/, (m) => {
    const bot = botOr404(m[1]);
    return {
      bot: botSummary(bot),
      pages: all("SELECT id, title, updated FROM pages WHERE bot_id = ? ORDER BY updated DESC", bot.id),
      items: all("SELECT * FROM items WHERE bot_id = ? AND group_id = '' ORDER BY ts, rowid", bot.id).map((i) => ({ ...i, data: JSON.parse(i.data) })),
      memory: all("SELECT * FROM memory WHERE bot_id = ? ORDER BY ts", bot.id),
      rules: all("SELECT * FROM rules WHERE bot_id = ? ORDER BY kind, pattern", bot.id),
      browser: browserStatus(bot.id),
      connectorIds: connectorsFor(bot.id).map((c) => c.id),
      routines: all("SELECT * FROM routines WHERE bot_id = ? ORDER BY rowid", bot.id).map((r) => {
        const schedule = JSON.parse(r.schedule);
        return {
          ...r, schedule, scheduleText: r.kind === "webhook" ? "when its webhook is called" : describeSchedule(schedule),
          hook_key: undefined, hookUrl: r.kind === "webhook" ? `http://localhost:${PORT}/hooks/${r.id}` : undefined,
          runs: all("SELECT ts, status, summary FROM routine_runs WHERE routine_id = ? ORDER BY ts DESC LIMIT 20", r.id),
        };
      }),
    };
  }],
  ["PATCH", /^\/api\/bots\/([\w-]+)$/, async (m, req) => {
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
  ["DELETE", /^\/api\/bots\/([\w-]+)$/, (m) => {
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
  ["GET", /^\/api\/usage$/, () => {
    const since = new Date(Date.now() - 6 * 86400_000);
    const from = `${since.getFullYear()}-${String(since.getMonth() + 1).padStart(2, "0")}-${String(since.getDate()).padStart(2, "0")}`;
    return {
      cap: Number(getSetting("daily_cap")), today: tokensToday(),
      rows: all("SELECT u.*, b.name FROM usage u LEFT JOIN bots b ON b.id = u.bot_id WHERE u.day >= ? ORDER BY u.day DESC, u.input + u.output DESC", from),
    };
  }],
  ["PUT", /^\/api\/settings$/, async (_m, req) => {
    const sent = parse(settingsInput, await body(req));
    for (const key of SETTING_KEYS) {
      const v = sent[key];
      if (v !== undefined) setSetting(key, typeof v === "string" ? v : JSON.stringify(v));
    }
    return settingsOut();
  }],
  ["POST", /^\/api\/bots\/([\w-]+)\/messages$/, async (m, req) => {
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
    const wasBusy = isRunning(bot.id);
    void submit(bot.id, { text: msg.text.trim() || "(see the attached files)", origin: "chat", files, images });
    return { queued: wasBusy };
  }],
  ["POST", /^\/api\/bots\/([\w-]+)\/read$/, (m) => { run("UPDATE bots SET read_at = ? WHERE id = ?", Date.now(), m[1]); return {}; }],
  ["POST", /^\/api\/bots\/([\w-]+)\/primary$/, (m) => {
    botOr404(m[1]);
    run("UPDATE bots SET is_primary = (id = ?)", m[1]);
    return {};
  }],
  ["POST", /^\/api\/bots\/([\w-]+)\/duplicate$/, (m) => {
    const b = botOr404(m[1]);
    const id = uid();
    // A copy takes the setup, not the history, memory or permissions.
    run("INSERT INTO bots (id, name, color, job, provider_id, model, effort, network, browser, auto_review, shape, section, created, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)",
      id, `${b.name.trim()} copy`.slice(0, 60), b.color, b.job, b.provider_id, b.model, b.effort, b.auto_review, b.shape, b.section, Date.now(), Date.now());
    return { id };
  }],
  ["POST", /^\/api\/import-memory$/, async (_m, req) => {
    const { text } = parse(z.object({ text: z.string().min(1).max(50_000) }), await body(req));
    const primary = get<BotRow>("SELECT * FROM bots ORDER BY is_primary DESC, created LIMIT 1");
    if (!primary) throw new HttpError(400, "Create a Bot first.");
    void submit(primary.id, { origin: "chat", text: `I'm bringing over what another assistant knew about me. Go through it, save the durable facts and preferences to memory with the remember tool (one fact per note, skip anything sensitive like passwords), then tell me briefly what you saved.\n\n${text}` });
    return { botId: primary.id };
  }],

  // Group chats.
  ["POST", /^\/api\/groups$/, async (_m, req) => {
    const g = parse(z.object({ name: z.string().max(60).default(""), botIds: z.array(z.string()).min(2).max(6) }), await body(req));
    const bots = [...new Set(g.botIds)].map((id) => botOr404(id));
    if (bots.length < 2) throw new HttpError(400, "A group needs two to six Bots.");
    return { id: createGroup(g.name.trim() || bots.map((b) => b.name.trim()).join(", ").slice(0, 60), bots.map((b) => b.id)) };
  }],
  ["GET", /^\/api\/groups\/([\w-]+)$/, (m) => {
    const g = get<Group>("SELECT * FROM groups WHERE id = ?", m[1]);
    if (!g) throw new HttpError(404, "no such group");
    return { group: groupSummary(g), items: all("SELECT * FROM items WHERE group_id = ? ORDER BY ts, rowid", g.id).map((i) => ({ ...i, data: JSON.parse(i.data) })) };
  }],
  ["PATCH", /^\/api\/groups\/([\w-]+)$/, async (m, req) => {
    const { name } = parse(z.object({ name: z.string().min(1).max(60) }), await body(req));
    run("UPDATE groups SET name = ? WHERE id = ?", name.trim(), m[1]);
    return {};
  }],
  ["DELETE", /^\/api\/groups\/([\w-]+)$/, (m) => { deleteGroup(m[1]); return {}; }],
  ["POST", /^\/api\/groups\/([\w-]+)\/messages$/, async (m, req) => {
    const { text } = parse(z.object({ text: z.string().min(1).max(100_000) }), await body(req));
    try { postToGroup(m[1], text.trim()); } catch (e) { throw new HttpError(400, e instanceof Error ? e.message : "error"); }
    return {};
  }],
  ["POST", /^\/api\/groups\/([\w-]+)\/read$/, (m) => { run("UPDATE groups SET read_at = ? WHERE id = ?", Date.now(), m[1]); return {}; }],
  ["POST", /^\/api\/groups\/([\w-]+)\/stop$/, (m) => { for (const b of membersOf(m[1])) stopBot(b.id); return {}; }],

  ["GET", /^\/api\/pages\/([\w-]+)$/, (m) => get("SELECT * FROM pages WHERE id = ?", m[1]) ?? (() => { throw new HttpError(404, "no such page"); })()],
  ["PUT", /^\/api\/pages\/([\w-]+)$/, async (m, req) => {
    const p = parse(z.object({ title: z.string().min(1).max(120), content: z.string().max(200_000) }), await body(req));
    run("UPDATE pages SET title = ?, content = ?, updated = ? WHERE id = ?", p.title, p.content, Date.now(), m[1]);
    return {};
  }],
  ["DELETE", /^\/api\/pages\/([\w-]+)$/, (m) => { run("DELETE FROM pages WHERE id = ?", m[1]); return {}; }],

  // Clears the Bots' shared workspace. Conversations, memory and settings are kept.
  ["POST", /^\/api\/computer\/reset$/, () => {
    if (anyRunning()) throw new HttpError(409, "Wait until no Bot is working, or stop it first.");
    const root = fs.realpathSync(WORKSPACE);
    for (const e of fs.readdirSync(root)) fs.rmSync(path.join(root, e), { recursive: true, force: true });
    fs.mkdirSync(path.join(root, ".tmp"), { recursive: true });
    return {};
  }],
  ["POST", /^\/api\/browser\/signout$/, async () => {
    if (anyRunning()) throw new HttpError(409, "Wait until no Bot is working, or stop it first.");
    await shutdownBrowser();
    fs.rmSync(path.join(DATA_DIR, "browser-profile"), { recursive: true, force: true });
    fs.rmSync(path.join(DATA_DIR, "browser-cookies.json"), { force: true });
    return {};
  }],
  ["POST", /^\/api\/bots\/([\w-]+)\/stop$/, (m) => { stopBot(m[1]); return {}; }],
  ["POST", /^\/api\/bots\/([\w-]+)\/reset$/, (m) => {
    const bot = botOr404(m[1]);
    if (isRunning(bot.id)) throw new HttpError(409, "Stop the Bot first.");
    newConversation(bot, "New conversation. Memory carries over.");
    return {};
  }],

  ["POST", /^\/api\/approvals\/([\w-]+)$/, async (m, req) => {
    const { decision } = parse(z.object({ decision: z.enum(["once", "always", "deny"]) }), await body(req));
    if (!resolveApproval(m[1], decision)) throw new HttpError(410, "This approval is no longer waiting.");
    return {};
  }],
  // What the user typed into a Secure Form. It goes to the waiting tool and nowhere else.
  ["POST", /^\/api\/secure-forms\/([\w-]+)$/, async (m, req) => {
    const a = parse(z.object({ cancel: z.boolean().default(false), username: z.string().max(300).default(""), password: z.string().max(1000).default(""), save: z.boolean().default(false) }), await body(req));
    if (!a.cancel && (!a.username || !a.password)) throw new HttpError(400, "Enter both the username and the password.");
    if (!a.cancel) rememberTransient(a.password);
    if (!resolveSecureForm(m[1], a.cancel ? null : { username: a.username, password: a.password, save: a.save })) throw new HttpError(410, "This form is no longer waiting.");
    return {};
  }],
  // Phone access (see mobile.ts). These routes only switch it on or off and manage paired phones;
  // the phone itself talks to the separate listener.
  ["GET", /^\/api\/phone$/, () => phoneStatus()],
  ["PUT", /^\/api\/phone$/, async (_m, req) => { setPhoneAccess(parse(z.object({ enabled: z.boolean() }), await body(req)).enabled); return phoneStatus(); }],
  ["POST", /^\/api\/phone\/pair$/, async () => {
    if (!phoneStatus().listening) throw new HttpError(400, "Switch phone access on first.");
    return startPhonePairing();
  }],
  ["DELETE", /^\/api\/phone\/devices\/([\w-]+)$/, (m) => { removeDevice(m[1]); return phoneStatus(); }],

  // Channels: tokens and passwords go in, never out. Status only.
  ["GET", /^\/api\/channels$/, () => channelStatus()],
  ["PUT", /^\/api\/channels\/(telegram|slack|email)$/, async (m, req) => {
    const str = z.string().max(500).optional();
    const schema = m[1] === "telegram" ? z.object({ token: str, botId: str, enabled: z.boolean().optional() })
      : m[1] === "slack" ? z.object({ appToken: str, botToken: str, botId: str, enabled: z.boolean().optional() })
      : z.object({ imapHost: str, imapPort: z.number().int().min(1).max(65535).optional(), smtpHost: str, smtpPort: z.number().int().min(1).max(65535).optional(),
          user: str, password: str, allowFrom: str, authServer: str, botId: str, enabled: z.boolean().optional() });
    configure(m[1] as "telegram" | "slack" | "email", parse(schema, await body(req)));
    return channelStatus();
  }],
  ["POST", /^\/api\/channels\/(telegram|slack)\/pair$/, (m) => ({ code: startPairing(m[1] as "telegram" | "slack") })],
  ["DELETE", /^\/api\/channels\/(telegram|slack|email)$/, (m) => { removeChannel(m[1] as "telegram" | "slack" | "email"); return channelStatus(); }],

  // The vault: passwords go in, never out. The list carries site, username and hint only.
  ["GET", /^\/api\/vault$/, () => ({ logins: listLogins() })],
  ["POST", /^\/api\/vault$/, async (_m, req) => {
    const v = parse(z.object({ site: z.string().min(3).max(300), username: z.string().min(1).max(300), password: z.string().min(1).max(1000), hint: z.string().max(300).default("") }), await body(req));
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(siteOf(v.site))) throw new HttpError(400, "Enter the website's address, for example example.com.");
    return { id: saveLogin(v) };
  }],
  ["PATCH", /^\/api\/vault\/([\w-]+)$/, async (m, req) => {
    const v = parse(z.object({ username: z.string().min(1).max(300), password: z.string().min(1).max(1000), hint: z.string().max(300) }).partial(), await body(req));
    if (!updateLogin(m[1], v)) throw new HttpError(404, "no such login");
    return {};
  }],
  ["DELETE", /^\/api\/vault\/([\w-]+)$/, (m) => { removeLogin(m[1]); return {}; }],

  ["DELETE", /^\/api\/memory\/([\w-]+)$/, (m) => { run("DELETE FROM memory WHERE id = ?", m[1]); return {}; }],
  ["DELETE", /^\/api\/rules\/([\w-]+)$/, (m) => { run("DELETE FROM rules WHERE id = ?", m[1]); return {}; }],
  ["DELETE", /^\/api\/skills\/([\w-]+)$/, (m) => { run("DELETE FROM skills WHERE id = ?", m[1]); return {}; }],

  ["POST", /^\/api\/bots\/([\w-]+)\/routines$/, async (m, req) => {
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
  ["PATCH", /^\/api\/routines\/([\w-]+)$/, async (m, req) => {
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
  ["POST", /^\/api\/routines\/([\w-]+)\/run$/, (m) => {
    const r = get<Routine>("SELECT * FROM routines WHERE id = ?", m[1]);
    if (!r) throw new HttpError(404, "no such routine");
    void runRoutine(r);
    return {};
  }],
  ["DELETE", /^\/api\/routines\/([\w-]+)$/, (m) => {
    run("DELETE FROM routine_runs WHERE routine_id = ?", m[1]);
    run("DELETE FROM routines WHERE id = ?", m[1]);
    return {};
  }],

  ["POST", /^\/api\/providers$/, async (_m, req) => {
    const p = parse(z.object({ name: z.string().min(1).max(60), base_url: z.url() }), await body(req));
    const id = uid();
    run("INSERT INTO providers (id, name, kind, base_url) VALUES (?, ?, 'openai-compat', ?)", id, p.name, p.base_url);
    return { id };
  }],
  // Keys go in, never out: the UI only learns whether one is set.
  ["PUT", /^\/api\/providers\/([\w-]+)\/key$/, async (m, req) => {
    const { key } = parse(z.object({ key: z.string().max(500) }), await body(req));
    if (!get("SELECT 1 FROM providers WHERE id = ?", m[1])) throw new HttpError(404, "no such provider");
    setKey(m[1], key.trim());
    return {};
  }],

  // Connectors are added and removed only here, by the user. Bots have no tool that reaches these routes.
  ["POST", /^\/api\/connectors$/, async (_m, req) => {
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
  ["DELETE", /^\/api\/connectors\/([\w-]+)$/, async (m) => { await removeConnector(m[1]); return {}; }],
  // Connect and list tools. Also how the user starts a sign-in: the status then carries the sign-in link.
  ["POST", /^\/api\/connectors\/([\w-]+)\/test$/, async (m) => {
    const c = get<ConnectorRow>("SELECT * FROM connectors WHERE id = ?", m[1]);
    if (!c) throw new HttpError(404, "no such connector");
    try {
      const tools = await listTools(c);
      return { ok: true, tools: tools.map((t) => ({ name: t.name, description: t.description.split("\n")[0].slice(0, 160) })) };
    } catch (e) {
      return { ok: false, error: scrub(c.id, e instanceof Error ? e.message : String(e)), status: connectorStatus(c.id) };
    }
  }],
  ["PUT", /^\/api\/bots\/([\w-]+)\/connectors$/, async (m, req) => {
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
  ["POST", /^\/api\/bots\/([\w-]+)\/teach\/start$/, async (m) => {
    const bot = botOr404(m[1]);
    if (!bot.browser) throw new HttpError(400, "Switch the web browser on for this Bot first.");
    if (anyRunning()) throw new HttpError(409, "Wait until no Bot is working, or stop it first.");
    if (recordingStatus()) throw new HttpError(409, "A recording is already in progress.");
    await startRecording(bot.id);
    bus.emit("event", { botId: "*", type: "browser" });
    return {};
  }],
  ["POST", /^\/api\/teach\/stop$/, async () => {
    const r = await stopRecording();
    bus.emit("event", { botId: "*", type: "browser" });
    return r ?? { botId: "", steps: [] };
  }],

  // "Take control": show the Bots' browser as a normal window so the user can sign in, then hide it again.
  ["POST", /^\/api\/browser\/mode$/, async (_m, req) => {
    const { headed } = parse(z.object({ headed: z.boolean() }), await body(req));
    if (anyRunning()) throw new HttpError(409, "Wait until no Bot is working, or stop it first.");
    if (recordingStatus()) throw new HttpError(409, "Finish the recording first.");
    await setHeaded(headed);
    bus.emit("event", { botId: "*", type: "browser" });
    return {};
  }],

  ["GET", /^\/api\/files$/, (_m, _req, url) => {
    const rel = url.searchParams.get("path") || ".";
    try {
      const p = resolveInWorkspace(rel);
      if (fs.statSync(p).isDirectory()) return { dir: true, entries: listDir(rel) };
      const size = fs.statSync(p).size;
      const buf = fs.readFileSync(p).subarray(0, 100_000);
      const binary = buf.includes(0);
      return { dir: false, size, binary, truncated: size > buf.length, content: binary ? "" : buf.toString("utf8") };
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "cannot read");
    }
  }],
];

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
const built = new Map<string, { type: string; body: Buffer }>();
if (!DEV) {
  const dist = path.join(ROOT, "web", "dist");
  if (!fs.existsSync(path.join(dist, "index.html"))) throw new Error("web/dist is missing. Run `npm start` (it builds the interface first).");
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else built.set("/" + path.relative(dist, full).split(path.sep).join("/"), { type: TYPES[path.extname(e.name)] ?? "application/octet-stream", body: fs.readFileSync(full) });
    }
  };
  walk(dist);
}
function serveBuilt(pathname: string, res: http.ServerResponse) {
  const file = built.get(pathname) ?? built.get("/index.html")!;
  res.writeHead(200, { "content-type": file.type, "cache-control": pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache" }).end(file.body);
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
  if (hook) {
    try {
      const r = get<Routine>("SELECT * FROM routines WHERE id = ? AND kind = 'webhook'", hook[1]);
      const given = Buffer.from((req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""));
      const want = Buffer.from(r?.hook_key ?? randomBytes(24).toString("base64url"));
      const ok = !!r && given.length === want.length && timingSafeEqual(given, want);
      const payload = (await rawBody(req, 100_000)).toString("utf8");
      if (!ok) { res.writeHead(401).end("unauthorized"); return; }
      if (!r!.enabled) { res.writeHead(409).end("routine is paused"); return; }
      void runRoutine(r!, payload);
      res.writeHead(200, { "content-type": "application/json" }).end('{"accepted":true}');
    } catch { res.writeHead(400).end("bad request"); }
    return;
  }
  if (url.pathname.startsWith("/hooks/")) { res.writeHead(404).end(); return; }

  const avatar = url.pathname.match(/^\/api\/bots\/([\w-]+)\/avatar$/);
  if (avatar && req.method === "GET") {
    const file = path.join(AVATARS, avatar[1]);
    const buf = fs.existsSync(file) ? fs.readFileSync(file) : null;
    const type = buf && sniffImage(buf);
    if (!buf || !type) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": type, "x-content-type-options": "nosniff", "cache-control": "private, max-age=31536000" }).end(buf);
    return;
  }
  const upload = url.pathname.match(/^\/api\/bots\/([\w-]+)\/(avatar|upload)$/);
  if (upload && (req.method === "PUT" || req.method === "POST")) {
    try {
      if (!origin) throw new HttpError(403, "missing origin");
      botOr404(upload[1]);
      if (upload[2] === "avatar") {
        const buf = await rawBody(req, 2_000_000);
        if (!sniffImage(buf)) throw new HttpError(400, "Use a PNG, JPEG, WebP or GIF image.");
        fs.writeFileSync(path.join(AVATARS, upload[1]), buf);
        run("UPDATE bots SET avatar = ? WHERE id = ?", Date.now(), upload[1]);
        res.writeHead(200, { "content-type": "application/json" }).end("{}");
      } else {
        const buf = await rawBody(req, 20_000_000);
        const name = path.basename(url.searchParams.get("name") ?? "file").replace(/[^\w. -]/g, "_").slice(0, 100) || "file";
        const rel = path.join("uploads", `${Date.now().toString(36)}-${name}`);
        const target = resolveInWorkspace(rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, buf);
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ path: rel, name, size: buf.length, image: !!sniffImage(buf) }));
      }
    } catch (e) {
      res.writeHead(e instanceof HttpError ? e.status : 500, { "content-type": "application/json" }).end(JSON.stringify({ error: e instanceof Error ? e.message : "error" }));
    }
    return;
  }

  const shot = req.method === "GET" && url.pathname.match(/^\/api\/bots\/([\w-]+)\/browser\/shot$/);
  if (shot) {
    const img = screenshot(shot[1]);
    if (!img) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "no-store" }).end(img);
    return;
  }

  try {
    if (req.method !== "GET" && !origin) throw new HttpError(403, "missing origin");
    for (const [method, pattern, handler] of routes) {
      const m = req.method === method && url.pathname.match(pattern);
      if (!m) continue;
      const out = await handler(m, req, url);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out ?? {}));
      return;
    }
    throw new HttpError(404, "not found");
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);
    res.writeHead(status, { "content-type": "application/json" })
      .end(JSON.stringify({ error: e instanceof Error ? e.message : "error" }));
  }
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => { void Promise.all([shutdownBrowser(), shutdownConnectors()]).finally(() => process.exit(0)); });
}

setRedirectBase(`http://localhost:${PORT}`);
server.listen(PORT, "127.0.0.1", () => {
  startScheduler();
  startChannels();
  applyPhoneAccess();
  console.log(`KodeBots is running at http://localhost:${PORT}`);
});
