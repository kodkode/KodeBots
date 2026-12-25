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

// Channels let the user talk to their Bots from somewhere other than this app. An inbound message carries
// the user's authority, so the whole design is about who may send one:
//  - chat apps (Telegram, Slack) are paired with a one-time code shown in this app; only that one chat counts;
//  - email is accepted only from an allow-listed address that the mailbox provider itself authenticated.
// Nothing is ever allowed over a channel: the Bot says it is waiting, and the card is answered in the app. It can be refused.
// Bots reply only to the paired chat or address.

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

function pickBot(text: string, fallbackId?: string): { bot: BotRow | undefined; text: string } {
  const bots = all<BotRow>("SELECT * FROM bots ORDER BY is_primary DESC, created");
  // "@Name ..." at the start sends the message to that Bot; otherwise the channel's Bot, else the primary one.
  const m = /^@([\p{L}\p{N}\p{M}_-]+)[\s,:]+([^]*)$/u.exec(text.trim());
  if (m) {
    const named = bots.find((b) => b.name.trim().replace(/\s+/g, "-").toLowerCase() === m[1].toLowerCase());
    if (named) return { bot: named, text: m[2] };
  }
  return { bot: bots.find((b) => b.id === fallbackId) ?? bots[0], text: text.trim() };
}

const recent: number[] = [];
async function deliver(via: string, raw: string, fallbackBot: string | undefined, reply: (text: string) => Promise<unknown>) {
  const now = Date.now();
  while (recent.length && recent[0] < now - 3600_000) recent.shift();
  if (recent.length >= 60 && !stopWord(raw.trim().replace(/^@\S+[\s,:]+/, ""))) { // a call to stop always gets through
    await reply("Too many messages in the last hour. Try again later, or use the app."); return; }
  recent.push(now);
  const { bot, text } = pickBot(raw, fallbackBot);
  if (!bot) { await reply("There are no Bots yet. Create one in the KodeBots app first."); return; }
  if (!text) return;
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
  waiting.set(bot.id, reply);
  try {
    const res = await submit(bot.id, { text, origin: "chat", via });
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
        if (!msg?.text || msg.chat?.type !== "private") continue; // one-to-one chats only
        const reply = send(cfg.token, msg.chat.id);
        if (!cfg.chatId) {
          if (tryPair("telegram", msg.text)) { const c = read(); c.telegram!.chatId = msg.chat.id; write(c); cfg.chatId = msg.chat.id; await reply("Paired with KodeBots. Send a message to talk to your Bots; start with @Name to pick one."); }
          else await reply("This bot is not paired yet. Open KodeBots → Settings → Channels, start pairing, and send me the six-digit code.");
          continue;
        }
        if (msg.chat.id !== cfg.chatId) continue; // anyone else is ignored without a reply
        void deliver("Telegram", msg.text, cfg.botId, reply).then(() => sent("telegram"), (e) => sent("telegram", "Telegram", e));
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
          if (m.type !== "events_api" || e?.type !== "message" || e.bot_id || e.subtype || !e.text) return;
          // A message in a channel the app was invited to can start a routine watching it. It reaches the Bot
          // only as outside data, and nothing is posted back.
          if (e.channel_type === "channel" || e.channel_type === "group") {
            void (async () => {
              const cur = read().slack!;
              let name = channelNames.get(e.channel);
              if (name === undefined) {
                name = await api(cur.botToken, "conversations.info", { channel: e.channel }).then((d) => String(d.channel?.name ?? "")).catch(() => "");
                channelNames.set(e.channel, name);
              }
              for (const r of slackRoutines(e.channel, name, e.text)) startFromOutside(r, `Slack message in #${name || e.channel}\nFrom: <@${e.user}>\n\n${String(e.text).slice(0, 15_000)}`);
            })().catch((err) => console.error("slack routine:", err.message));
            return;
          }
          // Otherwise, direct messages from the paired person only: no other bots, no edits.
          if (e.channel_type !== "im") return;
          const cur = read().slack!;
          const reply = (text: string) => api(cur.botToken, "chat.postMessage", { channel: e.channel, text: text.slice(0, 39_000) });
          if (!cur.userId) {
            if (tryPair("slack", e.text)) { const c = read(); c.slack!.userId = e.user; c.slack!.channel = e.channel; write(c); void reply("Paired with KodeBots. Message me to talk to your Bots; start with @Name to pick one."); }
            else void reply("This app is not paired yet. Open KodeBots → Settings → Channels, start pairing, and send me the six-digit code.");
            return;
          }
          if (e.user !== cur.userId) return;
          void deliver("Slack", e.text, cur.botId, reply).then(() => sent("slack"), (err) => sent("slack", "Slack", err));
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
            for (const r of emailRoutines(from, mail.subject ?? "")) {
              startFromOutside(r, `Email to the Bots' mailbox\nFrom: ${mail.from?.text ?? from}\nSubject: ${mail.subject ?? ""}\nDate: ${mail.date?.toISOString() ?? ""}\n\n${body}`);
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
          void deliver("Email", text, cfg.botId, reply).then(() => sent("email"), (e) => sent("email", `the mail server ${cfg.smtpHost}`, e));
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
