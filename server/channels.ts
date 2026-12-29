import { randomInt } from "node:crypto";
import { emailRoutines, slackRoutines, startFromOutside } from "./hooks.ts";
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import { readMail } from "./mail-text.ts";
import { all, get, getKey, setKey } from "./db.ts";
import { bus, isRunning, resolveApproval, stopBot, stopWord, submit } from "./agent.ts";
import { yesOrNo } from "../web/src/yes-no.ts";
import { heldSince, resumeEverything, stopEverything } from "./scheduler.ts";
import type { BotRow } from "./tool-types.ts";
import { authenticated } from "./mail-auth.ts";
import { whyNot } from "./plain-error.ts";
import { saveUploadBytes } from "./uploads.ts";

// Channels let the user talk to their Bots from somewhere other than this app. An inbound message carries
// the user's authority, so the whole design is about who may send one:
//  - chat apps (Telegram, Slack) are paired with a one-time code shown in this app; only that one chat counts;
//  - email is accepted only from an allow-listed address that the mailbox provider itself authenticated.
// Nothing is ever allowed over a channel: the Bot says it is waiting, and the card is answered in the app. It can be refused.
// Bots reply only to the paired chat or address.
// Photos and files sent with a message come along (see "Photos and files" below), and only ever from that same
// paired chat or address: nothing is fetched or stored for anyone else.

type Telegram = { token: string; chatId?: number; botId?: string; enabled: boolean };
type Slack = { appToken: string; botToken: string; userId?: string; channel?: string; botId?: string; enabled: boolean };
type Email = {
  imapHost: string; imapPort: number; smtpHost: string; smtpPort: number; user: string; password: string;
  allowFrom: string; authServer?: string; botId?: string; enabled: boolean;
};
type Config = { telegram?: Telegram; slack?: Slack; email?: Email };
export type Kind = keyof Config;

const read = (): Config => { try { return JSON.parse(getKey("channels") ?? "{}"); } catch { return {}; } };
const write = (c: Config) => setKey("channels", Object.keys(c).length ? JSON.stringify(c) : "");
// "works" is set once the service has taken the saved details; "unsent" says why the last reply did not go out.
const state: Record<Kind, { running: boolean; error: string; works?: boolean; unsent?: string; pairCode?: string; pairUntil?: number }> = {
  telegram: { running: false, error: "" }, slack: { running: false, error: "" }, email: { running: false, error: "" },
};

/** What the interface may know: never tokens or passwords. */
export function channelStatus() {
  const c = read();
  return {
    telegram: { configured: !!c.telegram, enabled: !!c.telegram?.enabled, paired: !!c.telegram?.chatId, botId: c.telegram?.botId ?? "", ...pub("telegram") },
    slack: { configured: !!c.slack, enabled: !!c.slack?.enabled, paired: !!c.slack?.userId, botId: c.slack?.botId ?? "", ...pub("slack") },
    email: {
      configured: !!c.email, enabled: !!c.email?.enabled, paired: !!c.email?.allowFrom, botId: c.email?.botId ?? "",
      imapHost: c.email?.imapHost ?? "", imapPort: c.email?.imapPort ?? 993, smtpHost: c.email?.smtpHost ?? "", smtpPort: c.email?.smtpPort ?? 465,
      user: c.email?.user ?? "", allowFrom: c.email?.allowFrom ?? "", authServer: c.email?.authServer ?? "", ...pub("email"),
    },
  };
}
const pub = (k: Kind) => ({ running: state[k].running, works: !!state[k].works, error: state[k].error || state[k].unsent || "", pairCode: state[k].pairUntil && state[k].pairUntil! > Date.now() ? state[k].pairCode : undefined });

export function configure(kind: Kind, input: Record<string, unknown>) {
  const c = read();
  // Secrets left blank keep their saved value, so the form never needs them sent back.
  const prev = (c[kind] ?? {}) as Record<string, unknown>;
  const next = { ...prev, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== "" && v !== undefined)) } as Record<string, unknown>;
  // A new token or mailbox is a different identity: forget who was paired with the old one.
  if (kind === "telegram" && input.token && input.token !== prev.token) delete next.chatId;
  if (kind === "slack" && ((input.appToken && input.appToken !== prev.appToken) || (input.botToken && input.botToken !== prev.botToken))) { delete next.userId; delete next.channel; }
  (c as any)[kind] = next;
  write(c);
  restart(kind);
}
export function removeChannel(kind: Kind) {
  const c = read();
  delete c[kind];
  write(c);
  restart(kind);
}
/** A six-digit code, valid for ten minutes. Sending it from the chat app pairs that one chat. */
export function startPairing(kind: "telegram" | "slack"): string {
  const code = String(randomInt(100000, 1000000));
  state[kind].pairCode = code;
  state[kind].pairUntil = Date.now() + 10 * 60_000;
  return code;
}
function tryPair(kind: "telegram" | "slack", text: string): boolean {
  const s = state[kind];
  if (!s.pairCode || !s.pairUntil || s.pairUntil < Date.now()) return false;
  if (text.trim() !== s.pairCode) return false;
  s.pairCode = undefined; s.pairUntil = undefined;
  return true;
}

// --- Handing a message to a Bot ------------------------------------------------------------

const waiting = new Map<string, (text: string) => Promise<unknown>>(); // botId -> how to reach the user while it works
bus.on("event", (e: any) => {
  if (e.type === "item" && (e.item.kind === "approval" || e.item.kind === "secure_form") && e.item.data.status === "pending") {
    void waiting.get(e.botId)?.(`I need your OK in the KodeBots app to continue (${e.item.data.title ?? "sign in to " + e.item.data.site}).${e.item.kind === "approval" ? " To refuse, reply “no” here." : ""}`).catch(() => {});
  }
});

function pickBot(text: string, fallbackId?: string, alone = false): { bot: BotRow | undefined; text: string } {
  const bots = all<BotRow>("SELECT * FROM bots ORDER BY is_primary DESC, created");
  // "@Name ..." at the start sends the message to that Bot; otherwise the channel's Bot, else the primary one.
  // `alone`: a photo or file came with it, so "@Name" with nothing after it is a whole caption.
  const m = /^@([\p{L}\p{N}\p{M}_-]+)(?:[\s,:]+([^]*))?$/u.exec(text.trim());
  if (m && (m[2] !== undefined || alone)) {
    const named = bots.find((b) => b.name.trim().replace(/\s+/g, "-").toLowerCase() === m[1].toLowerCase());
    if (named) return { bot: named, text: m[2] ?? "" };
  }
  return { bot: bots.find((b) => b.id === fallbackId) ?? bots[0], text: text.trim() };
}

// --- Photos and files sent with a message ----------------------------------------------------
// A photo or file sent over a channel is saved in the workspace's uploads folder, like one attached in the app, and
// goes to the Bot with the message. Each is fetched only when the message is about to be handed over, which is after
// every check of who sent it. The limits are the app's own: ten files a message, 20 MB each. Whatever does not
// arrive is named, to the person in a reply and to the Bot in the message, so neither has to guess.

/** One photo or file as the channel offers it: its name (untrusted; the uploads folder cleans it), its size if known, and how to fetch it. */
type Sent = { name: string; size?: number; get: () => Promise<Buffer> };
const MAX_FILES = 10, MAX_BYTES = 20_000_000;
/** A reason a file did not arrive, in words for the person. Anything else thrown is reported as "could not be fetched". */
class Untaken extends Error {}

/** The body of an answer, given up on as soon as it is larger than a file may be. */
async function bytesOf(res: Response): Promise<Buffer> {
  if (Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) { await res.body?.cancel().catch(() => {}); throw new Untaken("over 20 MB"); }
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.length;
    if (size > MAX_BYTES) throw new Untaken("over 20 MB");
    parts.push(Buffer.from(part));
  }
  return Buffer.concat(parts);
}

/** Fetches and saves what was sent. Returns the workspace paths; what did not make it is added to `left`. */
async function take(sent: Sent[], left: string[]): Promise<string[]> {
  const files: string[] = [], used = new Map<string, number>();
  for (const f of sent.slice(0, MAX_FILES)) {
    let name = f.name.replace(/\s+/g, " ").trim().slice(0, 90) || "file";
    // An album's photos all have one name, and files saved in the same instant under one name would replace each other.
    const n = (used.get(name.toLowerCase()) ?? 0) + 1;
    used.set(name.toLowerCase(), n);
    if (n > 1) name = /\.[^./]+$/.test(name) ? name.replace(/(\.[^./]+)$/, `-${n}$1`) : `${name}-${n}`;
    if ((f.size ?? 0) > MAX_BYTES) { left.push(`${name} (over 20 MB)`); continue; }
    try {
      const buf = await f.get();
      if (buf.length > MAX_BYTES) throw new Untaken("over 20 MB");
      if (!buf.length) throw new Untaken("it arrived empty");
      files.push((await saveUploadBytes(name, buf)).path);
    } catch (e) {
      // Never the error's own words: a fetch can fail with the address in it, and Telegram's address holds the token.
      left.push(`${name} (${e instanceof Untaken ? e.message : "could not be fetched"})`);
    }
  }
  if (sent.length > MAX_FILES) left.push(`${sent.length - MAX_FILES} more ${sent.length - MAX_FILES === 1 ? "file" : "files"} (only ${MAX_FILES} go with one message)`);
  return files;
}

const recent: number[] = [];
/** `sent`: photos and files that came with the message, not fetched yet. `left`: what came with it and cannot be passed on at all. */
async function deliver(via: string, raw: string, fallbackBot: string | undefined, reply: (text: string) => Promise<unknown>, sent: Sent[] = [], left: string[] = []) {
  const now = Date.now();
  while (recent.length && recent[0] < now - 3600_000) recent.shift();
  if (recent.length >= 60 && !stopWord(raw.trim().replace(/^@\S+[\s,:]+/, ""))) { // a call to stop always gets through
    await reply("Too many messages in the last hour. Try again later, or use the app."); return; }
  recent.push(now);
  const { bot, text: words } = pickBot(raw, fallbackBot, sent.length > 0);
  if (!bot) { await reply("There are no Bots yet. Create one in the KodeBots app first."); return; }
  // A photo with no caption is still a message: the same words the app uses for one.
  const text = words || (sent.length ? "(see the attached files)" : "");
  if (!text) { if (left.length) await reply(`Not passed on to ${bot.name.trim()}: ${left.join("; ")}.`); return; }
  // "Stop" stops, at once, also from far away: it must not wait in line behind the work it is about.
  const stop = stopWord(text), changed = () => bus.emit("event", { botId: "*", type: "setup" });
  if (stop === "everything") { stopEverything(); changed(); await reply("Everything is stopped. No routine starts until you send “resume”, or press Resume in the app."); return; }
  if (stop && isRunning(bot.id)) { stopBot(bot.id); await reply(`${bot.name.trim()} is stopped. To stop all your Bots and their routines, send “stop everything”.`); return; }
  if (heldSince() && /^\/?resume[.!]*$/i.test(text.trim())) { resumeEverything(); changed(); await reply("Resumed. Routines run again from their next time on."); return; }
  // A Bot waiting for your OK reads nothing until it has it, so a "yes" would wait in line behind its own question. From
  // here a card can be refused, never allowed: whoever holds your Telegram or Slack could otherwise allow anything.
  const cards = all<{ id: string; data: string }>("SELECT id, data FROM items WHERE bot_id = ? AND kind IN ('approval', 'secure_form') AND json_extract(data, '$.status') = 'pending'", bot.id);
  if (cards.length) {
    const name = bot.name.trim(), said = yesOrNo(text, false);
    if (said === "no" && cards.length === 1 && resolveApproval(cards[0].id, "deny") === "ok") { await reply(`Refused: ${JSON.parse(cards[0].data).title ?? "what it asked"}. ${name} carries on without it.`); return; }
    if (said) { await reply(`${name} is still waiting. ${said === "yes" ? "To be safe, that can only be allowed" : "That has to be answered"} in the KodeBots app, on your Mac or iPhone.`); return; }
    await reply(`${name} reads this once you have answered its question in the KodeBots app.`);
  }
  // Only now, with the sender checked and the message on its way to a Bot, is anything fetched or stored.
  const files = await take(sent, left);
  const untaken = left.length ? reply(`Not passed on to ${bot.name.trim()}: ${left.join("; ")}.`) : null;
  if (!words && !files.length) { await untaken; return; } // nothing arrived that a Bot could work with, and the person is told so
  await untaken?.catch(() => {}); // what did arrive still goes to the Bot if this note cannot be sent; its message says the same
  const told = left.length ? `${text}\n\n[From the app, not the user: more was sent with this message over ${via} and did not arrive: ${left.join("; ")}]` : text;
  waiting.set(bot.id, reply);
  try {
    const res = await submit(bot.id, { text: told, origin: "chat", via, ...(files.length ? { files } : {}) });
    const out = res.status === "done" ? res.text || "Done." : res.status === "stopped" ? "Stopped." : `That did not finish: ${res.text || res.status}`;
    await reply(`${bot.name.trim()}: ${out}`);
  } finally {
    if (waiting.get(bot.id) === reply) waiting.delete(bot.id);
  }
}

/** What went wrong with a service, in words that say what to do. */
const trouble = (who: string, e: any) => { const why = whyNot(e); return why ? `Could not reach ${who}: ${why}. KodeBots keeps trying.` : String(e?.message ?? e); };
/** Notes whether the last reply went out. A reply that is lost shows under Settings, Channels until one gets through. */
function sent(kind: Kind, who = "", e?: any) {
  if (e) console.error(`${kind}:`, e.message);
  state[kind].unsent = !e ? "" : `The last reply was not sent. ${e.code === "EAUTH" ? `${who[0].toUpperCase()}${who.slice(1)} does not accept this address and password.` : trouble(who, e).replace(" KodeBots keeps trying.", "")}`;
}

// --- Telegram: long polling, so nothing on this Mac is exposed to the internet ---------------

const TG = process.env.BOTCLAW_TELEGRAM_API ?? "https://api.telegram.org";
let tgRun = 0;
async function telegramLoop(run: number) {
  const s = state.telegram;
  let offset = 0;
  const call = async (token: string, method: string, body: unknown, timeout = 40_000) => {
    const res = await fetch(`${TG}/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
    const data = await res.json().catch(() => ({})) as any;
    // 404 is what Telegram says to something that is not shaped like a token.
    if (!data.ok && (res.status === 401 || res.status === 404)) throw new Error("Telegram does not accept the bot token. Copy it again from @BotFather.");
    if (!data.ok && res.status === 409) throw new Error("Another program already answers for this Telegram bot. Give KodeBots a bot of its own.");
    if (!data.ok) throw new Error((res.status < 500 && data.description) || `Telegram has trouble just now (error ${res.status}). KodeBots keeps trying.`);
    return data.result;
  };
  const send = (token: string, chatId: number) => async (text: string) => {
    for (let i = 0; i < text.length; i += 3900) await call(token, "sendMessage", { chat_id: chatId, text: text.slice(i, i + 3900) });
  };
  // A file is asked for by its ID, then fetched from an address that has the token in it: no error from here
  // carries that address, and `take` reports any other failure in its own words.
  const fetchFile = (token: string, id: string) => async () => {
    const info = await call(token, "getFile", { file_id: id }).catch((e) => { throw /too big/i.test(String(e?.message)) ? new Untaken("over 20 MB, the most Telegram hands to a bot") : new Error("getFile failed"); });
    const where = String(info?.file_path ?? "");
    if (!where || where.split("/").includes("..")) throw new Error("no file path");
    const res = await fetch(`${TG}/file/bot${token}/${where.split("/").map(encodeURIComponent).join("/")}`, { signal: AbortSignal.timeout(120_000) }).catch(() => { throw new Error("download failed"); });
    if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new Error(`download answered ${res.status}`); }
    return bytesOf(res);
  };
  /** What came with a message: photos and files to fetch, things that cannot be passed on, and words for what is neither (a place, a contact). */
  const media = (token: string, msg: any) => {
    const files: Sent[] = [], left: string[] = [], words: string[] = [];
    const file = (f: any, name: string) => { if (f?.file_id) files.push({ name, size: Number(f.file_size) || undefined, get: fetchFile(token, String(f.file_id)) }); };
    const ext = (mime: unknown, fallback: string) => /^[\w-]+\/([a-z0-9]{2,5})$/i.exec(String(mime ?? ""))?.[1] ?? fallback;
    if (Array.isArray(msg.photo) && msg.photo.length) {
      // Telegram offers each photo in several sizes: the largest that a bot may fetch.
      const sizes = [...msg.photo].sort((a: any, b: any) => (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0));
      file(sizes.find((p: any) => (p.file_size ?? 0) <= MAX_BYTES) ?? sizes[0], "photo.jpg");
    }
    // A GIF arrives as both an animation and a document: the document is the same file, with its name.
    if (msg.document) file(msg.document, String(msg.document.file_name || `file.${ext(msg.document.mime_type, "bin")}`));
    else if (msg.animation) file(msg.animation, String(msg.animation.file_name || "animation.mp4"));
    if (msg.video) file(msg.video, String(msg.video.file_name || `video.${ext(msg.video.mime_type, "mp4")}`));
    if (msg.audio) file(msg.audio, String(msg.audio.file_name || `audio.${ext(msg.audio.mime_type, "mp3")}`));
    if (msg.voice) file(msg.voice, "voice-message.ogg");
    if (msg.video_note) file(msg.video_note, "video-message.mp4");
    if (msg.sticker) { if (msg.sticker.is_animated || msg.sticker.is_video) left.push("an animated sticker (only a still one is a picture)"); else file(msg.sticker, "sticker.webp"); }
    if (msg.venue) words.push(`[Place shared: ${[msg.venue.title, msg.venue.address].filter(Boolean).join(", ")} (${msg.venue.location?.latitude}, ${msg.venue.location?.longitude})]`);
    else if (msg.location) words.push(`[Location shared: ${msg.location.latitude}, ${msg.location.longitude}]`);
    if (msg.contact) words.push(`[Contact shared: ${[msg.contact.first_name, msg.contact.last_name].filter(Boolean).join(" ")}, ${msg.contact.phone_number}]`);
    for (const [key, what] of [["poll", "a poll"], ["dice", "a dice throw"], ["game", "a game"], ["story", "a story"], ["invoice", "an invoice"], ["paid_media", "paid media"], ["checklist", "a checklist"]] as const) {
      if (msg[key]) left.push(`${what} (only text, photos and files can be passed on)`);
    }
    return { files, left, words };
  };
  // An album arrives as one message per photo, all with the same group ID: they are held for a moment and handed
  // over as one message, so the Bot answers once and sees them together.
  const albums = new Map<string, { said: string[]; sent: Sent[]; left: string[]; timer?: NodeJS.Timeout }>();
  s.running = true; s.error = "";
  while (run === tgRun) { // the first look does not wait for a message, so a wrong token shows at once
    const cfg = read().telegram;
    if (!cfg?.enabled || !cfg.token) break;
    try {
      const updates = await call(cfg.token, "getUpdates", { offset, timeout: s.works ? 25 : 0, allowed_updates: ["message"] });
      if (run !== tgRun) break; // the settings changed while this was waiting: the new round fetches these messages itself
      s.error = ""; s.works = true;
      for (const u of updates) {
        offset = u.update_id + 1;
        const msg = u.message;
        if (!msg || msg.chat?.type !== "private") continue; // one-to-one chats only
        // A photo's or file's words are its caption. Nothing is fetched here: only what a message carries is looked at.
        const got = media(cfg.token, msg);
        const said = [String(msg.text ?? msg.caption ?? "").trim(), ...got.words].filter(Boolean).join("\n");
        if (!said && !got.files.length && !got.left.length) continue; // a notice from Telegram itself, say
        const reply = send(cfg.token, msg.chat.id);
        if (!cfg.chatId) {
          if (tryPair("telegram", String(msg.text ?? msg.caption ?? ""))) { const c = read(); c.telegram!.chatId = msg.chat.id; write(c); cfg.chatId = msg.chat.id; await reply("Paired with KodeBots. Send a message to talk to your Bots; start with @Name to pick one."); }
          else await reply("This bot is not paired yet. Open KodeBots → Settings → Channels, start pairing, and send me the six-digit code.");
          continue;
        }
        if (msg.chat.id !== cfg.chatId) continue; // anyone else is ignored without a reply, and nothing of theirs is fetched
        const hand = (words: string, files: Sent[], left: string[]) => void deliver("Telegram", words, cfg.botId, reply, files, left).then(() => sent("telegram"), (e) => sent("telegram", "Telegram", e));
        if (!msg.media_group_id) { hand(said, got.files, got.left); continue; }
        const key = String(msg.media_group_id), album = albums.get(key) ?? { said: [], sent: [], left: [] };
        albums.set(key, album);
        if (said) album.said.push(said);
        album.sent.push(...got.files); album.left.push(...got.left);
        clearTimeout(album.timer);
        album.timer = setTimeout(() => { albums.delete(key); hand(album.said.join("\n"), album.sent, album.left); }, 1500);
      }
    } catch (e: any) {
      if (run !== tgRun) break;
      s.error = s.works && e.name === "TimeoutError" ? "" : trouble("Telegram", e);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  if (run === tgRun) s.running = false;
}

/** Slack's answers are single words made for programs ("missing_scope"). */
function slackSays(data: { error?: string; needed?: string }, token: string, status: number) {
  const which = token.startsWith("xapp-") ? "app-level token (xapp-…)" : "bot token (xoxb-…)";
  if (/auth|token|account_inactive/.test(data.error ?? "")) return `Slack does not accept the ${which}. Copy it again from your Slack app's settings.`;
  if (data.error === "missing_scope") return `Your Slack app is missing a permission: ${data.needed || "see the scopes named above"}. Add it to the ${which}, then install the app again.`;
  return data.error ? `Slack answered “${data.error}”.` : `Slack has trouble just now (error ${status}). KodeBots keeps trying.`;
}

// --- Slack: Socket Mode, an outbound connection, so no public address is needed --------------

const SLACK = process.env.BOTCLAW_SLACK_API ?? "https://slack.com/api";
let slackRun = 0;
const channelNames = new Map<string, string>();   // Slack channel ID -> name, for routines that name a channel
async function slackLoop(run: number) {
  const s = state.slack;
  const api = async (token: string, method: string, body?: unknown) => {
    const res = await fetch(`${SLACK}/${method}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
    const data = await res.json().catch(() => ({})) as any;
    if (!data.ok) throw new Error(slackSays(data, token, res.status));
    return data;
  };
  // A file in Slack is fetched from its private address with the bot token, which needs the files:read permission.
  // Without it Slack answers with its sign-in page instead of the file, so that is what is looked for. The token
  // goes to Slack's own file servers only, and is not sent on if they point somewhere else.
  const NO_FILES = "the Slack app may not read files: add the files:read bot scope under OAuth & Permissions and install the app again";
  const fetchFile = (token: string, f: any) => async () => {
    const slacks = (u: URL) => (u.protocol === "https:" && (u.hostname === "slack.com" || u.hostname.endsWith(".slack.com"))) || u.origin === new URL(SLACK).origin;
    let url: URL;
    try { url = new URL(String(f.url_private_download || f.url_private)); } catch { throw new Untaken("Slack gave no address for it"); }
    if (!slacks(url)) throw new Untaken("it is not kept at Slack, so it was not fetched");
    for (let hop = 0; hop < 4; hop++) {
      const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, redirect: "manual", signal: AbortSignal.timeout(120_000) });
      const drop = () => res.body?.cancel().catch(() => {});
      if (res.status >= 300 && res.status < 400) {
        await drop();
        try { url = new URL(res.headers.get("location") ?? "", url); } catch { break; }
        if (!slacks(url)) break;
        continue;
      }
      const html = /^text\/html/i.test(res.headers.get("content-type") ?? "") && !/html/i.test(String(f.mimetype ?? "") + String(f.filetype ?? ""));
      if (res.status === 401 || res.status === 403 || html) { await drop(); break; }
      if (!res.ok) { await drop(); throw new Error(`download answered ${res.status}`); }
      return bytesOf(res);
    }
    throw new Untaken(NO_FILES);
  };
  /** The files of a message: those to fetch, and those Slack only points to or has put away. */
  const media = (token: string, e: any) => {
    const files: Sent[] = [], left: string[] = [];
    for (const f of Array.isArray(e.files) ? e.files : []) {
      const name = String(f?.name || f?.title || "file");
      if (f?.mode === "external") left.push(`${name} (a link to a file kept outside Slack)`);
      else if (f?.mode === "tombstone" || f?.mode === "hidden_by_limit") left.push(`${name} (Slack no longer shows it)`);
      else if (f?.file_access === "check_file_info" || !(f?.url_private_download || f?.url_private)) left.push(`${name} (${NO_FILES})`);
      else files.push({ name, size: Number(f.size) || undefined, get: fetchFile(token, f) });
    }
    return { files, left };
  };
  s.running = true; s.error = "";
  while (run === slackRun) {
    const cfg = read().slack;
    if (!cfg?.enabled || !cfg.appToken || !cfg.botToken) break;
    try {
      // The bot token is used only for replies: without this look, a wrong one would show when the first reply is lost.
      await api(cfg.botToken, "auth.test");
      const { url } = await api(cfg.appToken, "apps.connections.open");
      let opened = false;
      await new Promise<void>((resolve) => {
        const ws = new WebSocket(url);
        const stop = setInterval(() => { if (run !== slackRun) ws.close(); }, 2000);
        ws.onopen = () => { opened = true; if (run === slackRun) { s.error = ""; s.works = true; } };
        ws.onclose = () => { clearInterval(stop); resolve(); };
        ws.onerror = () => ws.close();
        ws.onmessage = (ev) => {
          const m = JSON.parse(String(ev.data));
          if (m.envelope_id) ws.send(JSON.stringify({ envelope_id: m.envelope_id }));
          if (m.type === "disconnect") { ws.close(); return; }
          const e = m.payload?.event;
          // A message with a file has the subtype "file_share" and may have no words; edits and the rest stay out.
          if (m.type !== "events_api" || e?.type !== "message" || e.bot_id || (e.subtype && e.subtype !== "file_share")) return;
          const hasFiles = Array.isArray(e.files) && e.files.length > 0;
          if (!e.text && !hasFiles) return;
          // A message in a channel the app was invited to can start a routine watching it. It reaches the Bot
          // only as outside data, and nothing is posted back.
          if (e.channel_type === "channel" || e.channel_type === "group") {
            if (!e.text) return; // a file posted with no words starts nothing
            void (async () => {
              const cur = read().slack!;
              let name = channelNames.get(e.channel);
              if (name === undefined) {
                name = await api(cur.botToken, "conversations.info", { channel: e.channel }).then((d) => String(d.channel?.name ?? "")).catch(() => "");
                channelNames.set(e.channel, name);
              }
              // Files posted in a channel are named, never fetched: they are not from the paired person.
              const names = hasFiles ? `\n\n[Files posted with it, not fetched: ${e.files.slice(0, 10).map((f: any) => String(f?.name || f?.title || "file").slice(0, 100)).join(", ")}]` : "";
              for (const r of slackRoutines(e.channel, name, e.text)) startFromOutside(r, `Slack message in #${name || e.channel}\nFrom: <@${e.user}>\n\n${String(e.text).slice(0, 15_000)}${names}`);
            })().catch((err) => console.error("slack routine:", err.message));
            return;
          }
          // Otherwise, direct messages from the paired person only: no other bots, no edits.
          if (e.channel_type !== "im") return;
          const cur = read().slack!;
          const reply = (text: string) => api(cur.botToken, "chat.postMessage", { channel: e.channel, text: text.slice(0, 39_000) });
          if (!cur.userId) {
            if (tryPair("slack", String(e.text ?? ""))) { const c = read(); c.slack!.userId = e.user; c.slack!.channel = e.channel; write(c); void reply("Paired with KodeBots. Message me to talk to your Bots; start with @Name to pick one."); }
            else void reply("This app is not paired yet. Open KodeBots → Settings → Channels, start pairing, and send me the six-digit code.");
            return;
          }
          if (e.user !== cur.userId) return; // anyone else is ignored, and nothing of theirs is fetched
          const got = media(cur.botToken, e);
          void deliver("Slack", String(e.text ?? ""), cur.botId, reply, got.files, got.left).then(() => sent("slack"), (err) => sent("slack", "Slack", err));
        };
      });
      // Said, and waited after: without this it would ask Slack for one connection after another without a pause.
      if (!opened) throw new Error("Slack takes the tokens, but the live connection to it does not open. A firewall or VPN may block it. KodeBots keeps trying.");
    } catch (e: any) {
      if (run !== slackRun) break;
      s.error = trouble("Slack", e);
      await new Promise((r) => setTimeout(r, 8000));
    }
  }
  if (run === slackRun) s.running = false;
}

// --- Email: a dedicated mailbox the app reads and answers from -------------------------------

const addr = (s: string) => s.trim().toLowerCase();
/** What is attached to a mail. A picture shown inside the mail counts; other parts that only build its page (a font, a style sheet) do not. */
function mailFiles(mail: Awaited<ReturnType<typeof readMail>>): Sent[] {
  return (mail.attachments ?? [])
    .filter((a) => Buffer.isBuffer(a.content) && (!a.related || /^image\//i.test(a.contentType ?? "")))
    .map((a, i) => ({ name: a.filename || `attachment-${i + 1}.${/^[\w-]+\/([a-z0-9]{2,5})$/i.exec(a.contentType ?? "")?.[1] ?? "bin"}`, size: a.content.length, get: async () => a.content }));
}

let mailRun = 0;
async function emailLoop(run: number) {
  const s = state.email;
  s.running = true; s.error = "";
  while (run === mailRun) {
    const cfg = read().email;
    if (!cfg?.enabled || !cfg.imapHost || !cfg.user || !cfg.password || !cfg.allowFrom) break;
    const allowed = cfg.allowFrom.split(",").map(addr).filter(Boolean);
    const client = new ImapFlow({ host: cfg.imapHost, port: cfg.imapPort, secure: cfg.imapPort === 993, auth: { user: cfg.user, pass: cfg.password }, logger: false });
    try {
      await client.connect();
      const lock = await client.getMailboxLock("INBOX");
      try {
        const unseen = (await client.search({ seen: false })) || [];
        for (const seq of unseen.slice(0, 20)) {
          const msg = await client.fetchOne(String(seq), { source: true });
          await client.messageFlagsAdd(String(seq), ["\\Seen"]);
          if (!msg || !msg.source) continue;
          const mail = await readMail(msg.source);
          const from = addr(mail.from?.value?.[0]?.address ?? "");
          const auto = String(mail.headers.get("auto-submitted") ?? "no").toLowerCase() !== "no" || /bulk|list|junk/i.test(String(mail.headers.get("precedence") ?? ""));
          if (!from || from === addr(cfg.user)) continue;
          // Mail from anyone else can start a routine whose filters it matches (an invoice arriving, say). It
          // reaches the Bot only as outside data, and nothing is sent back, so no mail loop can start.
          if (!allowed.includes(from)) {
            // Only mail whose sender the mail server verified, so a forged "from" cannot start a routine.
            if (!authenticated(mail.headers as Map<string, unknown>, from, cfg.imapHost.toLowerCase(), cfg.authServer)) continue;
            const body = (mail.text ?? "").trim().slice(0, 15_000);
            // What a stranger attached is named, never saved: only the allowed address can put a file in the workspace.
            const attached = mailFiles(mail).slice(0, 10).map((f) => f.name.replace(/\s+/g, " ").slice(0, 100));
            const names = attached.length ? `\n\n[Attached to it, not saved: ${attached.join(", ")}]` : "";
            for (const r of emailRoutines(from, mail.subject ?? "")) {
              startFromOutside(r, `Email to the Bots' mailbox\nFrom: ${mail.from?.text ?? from}\nSubject: ${mail.subject ?? ""}\nDate: ${mail.date?.toISOString() ?? ""}\n\n${body}${names}`);
            }
            continue;
          }
          if (auto) continue;
          if (!authenticated(mail.headers as Map<string, unknown>, from, cfg.imapHost.toLowerCase(), cfg.authServer)) continue; // spoofed or unverifiable: ignored silently
          const body = (mail.text ?? "").split(/\n(?:On .+ wrote:|-{2,} ?Original Message ?-{2,}|>)/)[0].trim().slice(0, 20_000);
          const text = [mail.subject && !/^re:/i.test(mail.subject) ? mail.subject : "", body].filter(Boolean).join("\n\n");
          const reply = async (out: string) => {
            const smtp = nodemailer.createTransport({ host: cfg.smtpHost, port: cfg.smtpPort, secure: cfg.smtpPort === 465, auth: { user: cfg.user, pass: cfg.password } });
            await smtp.sendMail({
              from: cfg.user, to: from, subject: /^re:/i.test(mail.subject ?? "") ? mail.subject : `Re: ${mail.subject ?? "your message"}`,
              text: out, inReplyTo: mail.messageId, references: mail.messageId, headers: { "Auto-Submitted": "auto-replied" },
            });
          };
          // Attachments come along, from here on only: the sender is on the list and the provider vouched for them.
          void deliver("Email", text, cfg.botId, reply, mailFiles(mail)).then(() => sent("email"), (e) => sent("email", `the mail server ${cfg.smtpHost}`, e));
        }
      } finally { lock.release(); }
      await client.logout();
      if (run !== mailRun) break;
      s.error = ""; s.works = true;
    } catch (e: any) {
      if (run !== mailRun) break;
      // The library's own words for a refused login are "Command failed"; the mark on the error tells them apart.
      s.error = e.authenticationFailed || /auth|credentials|login/i.test(e.message) ? "The mail server does not accept this address and password. Many providers want an app password here, made in your mail account's security settings."
        : trouble(`the mail server ${cfg.imapHost}`, e);
      try { client.close(); } catch {}
    }
    await new Promise((r) => setTimeout(r, 60_000));
  }
  if (run === mailRun) s.running = false;
}

function restart(kind: Kind) {
  state[kind].running = false; state[kind].error = ""; state[kind].works = false; state[kind].unsent = "";
  if (kind === "telegram") void telegramLoop(++tgRun);
  if (kind === "slack") void slackLoop(++slackRun);
  if (kind === "email") void emailLoop(++mailRun);
}
export function startChannels() { for (const k of ["telegram", "slack", "email"] as const) restart(k); }
