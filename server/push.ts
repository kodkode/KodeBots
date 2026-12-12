import http2 from "node:http2";
import fs from "node:fs";
import path from "node:path";
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { DATA_DIR, all, get, run } from "./db.ts";
import { bus } from "./agent.ts";
import { onSpending } from "./costs.ts";

// Push notifications to paired phones, through Apple's push service. This is what reaches a phone while the
// KodeBots app is closed: the Mac asks Apple, and Apple wakes the phone.
//  - Off until a push key is set up (scripts/push.sh). Without one, nothing here contacts anyone.
//  - The key (a .p8 from the Apple Developer account) stays in data/push/ on this Mac. Phones never get it.
//  - A phone hands over its push address when its own Notifications switch is on (see /m/push in mobile.ts);
//    removing the phone on the Mac removes the address with it.
//  - What is sent passes through Apple, so it is kept to the Bot's name and a few fixed words ("Finished.").
//    The Bot's answer itself is never in a notification: the phone fetches it from the Mac when opened.

const DIR = path.join(DATA_DIR, "push");
type Config = { keyId: string; teamId: string; topic: string; sandbox: boolean };

let loaded: { stamp: string; config: Config; key: KeyObject } | null = null;
let token: { value: string; made: number } | null = null; // see providerToken
let complaint = "";
/** The push setup, read again whenever its files change, or null when there is none (or it cannot be read). */
function setup() {
  try {
    const conf = path.join(DIR, "config.json"), keyFile = path.join(DIR, "key.p8");
    const stamp = `${fs.statSync(conf).mtimeMs} ${fs.statSync(keyFile).mtimeMs}`;
    if (loaded?.stamp === stamp) return loaded;
    const c = JSON.parse(fs.readFileSync(conf, "utf8"));
    if (!/^[A-Z0-9]{10}$/.test(c.keyId) || !/^[A-Z0-9]{10}$/.test(c.teamId) || !/^[A-Za-z0-9.-]{3,200}$/.test(c.topic)) throw new Error("data/push/config.json is not valid");
    token = null;
    return (loaded = { stamp, config: { keyId: c.keyId, teamId: c.teamId, topic: c.topic, sandbox: c.sandbox !== false }, key: createPrivateKey(fs.readFileSync(keyFile)) });
  } catch (e: any) {
    // No files means push was never set up, which is fine. Files that cannot be used are worth one line in the log.
    const message = e?.code === "ENOENT" ? "" : String(e?.message ?? e);
    if (message && message !== complaint) console.error("push:", message);
    complaint = message;
    return (loaded = null);
  }
}
/** Whether this Mac can send push notifications at all. */
export const pushReady = () => !!setup();

// Apple wants a short signed note saying who is asking, reused for a while: made too often it is refused,
// and after an hour it is too old.
function providerToken(s: NonNullable<ReturnType<typeof setup>>): string {
  if (token && Date.now() - token.made < 40 * 60_000) return token.value;
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = `${part({ alg: "ES256", kid: s.config.keyId })}.${part({ iss: s.config.teamId, iat: Math.floor(Date.now() / 1000) })}`;
  // The signature in the plain two-number form Apple expects, not the wrapped form Node makes by default.
  const signature = sign("sha256", Buffer.from(head), { key: s.key, dsaEncoding: "ieee-p1363" }).toString("base64url");
  token = { value: `${head}.${signature}`, made: Date.now() };
  return token.value;
}

// One connection to Apple, opened when there is something to send and closed after a quiet while.
// BOTCLAW_APNS points it at a stand-in for the checks in scripts/security-check.ts.
let link: http2.ClientHttp2Session | null = null;
function connection(sandbox: boolean): http2.ClientHttp2Session {
  if (link && !link.closed && !link.destroyed) return link;
  const made = http2.connect(process.env.BOTCLAW_APNS ?? (sandbox ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com"));
  const drop = () => { if (link === made) link = null; };
  made.on("error", (e) => { console.error("push:", e.message); drop(); });
  made.on("close", drop);
  made.on("goaway", () => { drop(); made.close(); });
  made.setTimeout(10 * 60_000, () => { drop(); made.close(); });
  return (link = made);
}

type Answer = { status: number; reason: string };
function post(s: NonNullable<ReturnType<typeof setup>>, address: string, payload: unknown, collapse: string, activity = false): Promise<Answer> {
  return new Promise((done) => {
    let settled = false;
    const finish = (a: Answer) => { if (!settled) { settled = true; done(a); } };
    try {
      const req = connection(s.config.sandbox).request({
        ":method": "POST", ":path": `/3/device/${address}`,
        authorization: `bearer ${providerToken(s)}`,
        // A Live Activity has its own kind and topic, and is only worth hearing for a short while.
        "apns-topic": activity ? `${s.config.topic}.push-type.liveactivity` : s.config.topic, "apns-push-type": activity ? "liveactivity" : "alert",
        "apns-priority": "10", // also for a number-only correction: sent as "no hurry" (5), it was accepted and never shown
        "apns-expiration": String(Math.floor(Date.now() / 1000) + (activity ? 15 * 60 : 24 * 3600)), // a phone that is off still hears within a day
        ...(activity ? {} : { "apns-collapse-id": collapse.slice(0, 64) }),
      });
      let status = 0, body = "";
      req.setTimeout(15_000, () => { req.close(); finish({ status: 0, reason: "no answer from Apple" }); });
      req.on("response", (h) => { status = Number(h[":status"]); });
      req.on("data", (c) => { body += c; });
      req.on("end", () => { let reason = ""; try { reason = JSON.parse(body).reason ?? ""; } catch { /* an empty body means it went through */ } finish({ status, reason }); });
      req.on("error", (e) => finish({ status: 0, reason: e.message }));
      req.end(JSON.stringify(payload));
    } catch (e) { finish({ status: 0, reason: e instanceof Error ? e.message : "error" }); }
  });
}

/** A push address as Apple's phones make them: hex, and nothing that could be read as part of a path. */
export const validPushAddress = (a: unknown): a is string => typeof a === "string" && /^[0-9a-f]{64,200}$/.test(a);
/** A Live Activity's address is the same kind of thing, only longer (128 bytes where a phone's own is 32). */
export const validActivityAddress = (a: unknown): a is string => typeof a === "string" && /^[0-9a-f]{64,512}$/.test(a);
export function setPushAddress(deviceId: string, address: string) { run("UPDATE phone_devices SET push_token = ? WHERE id = ?", address, deviceId); }

let lastProblem = "";
/** Send one payload to every phone that asked to be told. */
async function deliver(payload: unknown, collapse: string) {
  const s = setup();
  if (!s) return;
  const phones = all<{ id: string; push_token: string }>("SELECT id, push_token FROM phone_devices WHERE push_token != ''");
  for (const phone of phones) {
    let answer = await post(s, phone.push_token, payload, collapse);
    if (answer.status === 403 && answer.reason === "ExpiredProviderToken") { token = null; answer = await post(s, phone.push_token, payload, collapse); }
    if (answer.status === 200) { lastProblem = ""; continue; }
    // Apple says this address is no longer a phone with the app on it: forget it. The app hands over a new one when it next opens.
    if (answer.status === 410 || ["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered"].includes(answer.reason)) { setPushAddress(phone.id, ""); continue; }
    const problem = `${answer.status} ${answer.reason}`;
    if (problem !== lastProblem) console.error("push: Apple answered", problem);
    lastProblem = problem;
  }
}

// --- Live Activities -----------------------------------------------------------------------
// When you leave the app while a Bot is working, the phone can show that on the Lock Screen and in the Dynamic
// Island. The phone starts it and hands over an address for that one activity; the Mac uses it to say "needs
// your OK", "working again" or "finished", so the phone never shows a Bot as working after it stopped. Only that
// one word goes through Apple: no name, and nothing the Bot said. Addresses are kept in memory only and forgotten
// when the run ends, the phone comes back to the app, or the Mac restarts.
type Phase = "working" | "needs" | "done" | "problem" | "stopped";
const activities = new Map<string, { botId: string; deviceId: string; made: number }>(); // by address
export function setActivityAddress(deviceId: string, botId: string, address: string) {
  for (const [a, v] of activities) if (v.deviceId === deviceId && (v.botId === botId || Date.now() - v.made > 8 * 3600_000)) activities.delete(a);
  if (address) activities.set(address, { botId, deviceId, made: Date.now() });
}
export function dropActivities(deviceId: string) { for (const [a, v] of activities) if (v.deviceId === deviceId) activities.delete(a); }
async function activity(botId: string, phase: Phase) {
  const s = setup();
  const now = Math.floor(Date.now() / 1000), end = phase !== "working" && phase !== "needs";
  for (const [address, v] of activities) {
    if (v.botId !== botId) continue;
    if (end) activities.delete(address);
    if (!s) continue;
    const payload = { aps: {
      timestamp: now, event: end ? "end" : "update", "content-state": { phase, since: now },
      // If nothing more is heard for a while, the phone shows the activity as out of date rather than as still true.
      ...(end ? { "dismissal-date": now + 10 * 60 } : { "stale-date": now + 20 * 60 }),
    } };
    let answer = await post(s, address, payload, "", true);
    if (answer.status === 403 && answer.reason === "ExpiredProviderToken") { token = null; answer = await post(s, address, payload, "", true); }
    if (answer.status !== 200) {
      activities.delete(address);
      const problem = `activity ${answer.status} ${answer.reason}`;
      if (problem !== lastProblem) console.error("push: Apple answered", problem);
      lastProblem = problem;
    }
  }
}
bus.on("event", (e: any) => {
  if (!activities.size || e.groupId) return;
  if (e.type === "status" && e.finished) void activity(e.botId, e.outcome === "error" || e.outcome === "skipped" ? "problem" : e.outcome === "stopped" ? "stopped" : "done");
  else if (e.type === "item" && !e.item?.group_id && (e.item?.kind === "approval" || e.item?.kind === "secure_form")) void activity(e.item.bot_id, e.item.data?.status === "pending" ? "needs" : "working");
});

// The red number on the app's icon: how many chats have something new or are waiting for you, the same
// chats the app marks with a dot. api.ts knows how to count them and says so here at startup.
let unread: () => number = () => 0;
export function countUnreadWith(count: () => number) { unread = count; }
let badgeSent: number | null = null;
let badgeTimer: NodeJS.Timeout | null = null;
/** Something was read or answered, here or on a phone: once things settle, correct the number on the icon, silently. */
export function badgeSoon() {
  if (badgeTimer) return;
  badgeTimer = setTimeout(() => {
    badgeTimer = null;
    const n = unread();
    if (n === badgeSent || !setup()) return;
    badgeSent = n;
    void deliver({ aps: { badge: n } }, "badge");
  }, 2000);
  badgeTimer.unref();
}

/** Tell every phone that asked to be told. `open` says which chat a tap on the notification leads to. */
async function tell(title: string, body: string, open: { bot?: string; group?: string }, collapse: string) {
  const badge = (badgeSent = unread());
  await deliver({ aps: { alert: { title, body }, sound: "default", badge, "thread-id": open.group ?? open.bot ?? "kodebots" }, ...open }, collapse);
}

// --- When to speak up ----------------------------------------------------------------------
// The same moments the Mac's own notifications use: a Bot finished, or it is waiting for you.

// While you are at the Mac with KodeBots in front, the phone is not buzzed for what you are watching happen:
// the interface says "still here" every little while (see "presence" in api.ts) and stops once you have not
// touched it for a minute. Something that happens in that time is held back, not dropped: if the "still
// here" then runs out without another one, you had walked off, and the phone is told after all. If you are
// still there, or you switched to another window yourself, you saw it.
let atMacUntil = 0, leftAt = 0;
export function seenAtMac(here: boolean) { if (here) atMacUntil = Date.now() + 45_000; else { atMacUntil = 0; leftAt = Date.now(); } }
function unlessSeen(send: () => void) {
  const happened = Date.now(), wait = atMacUntil - happened;
  if (wait <= 0) return send();
  setTimeout(() => { if (Date.now() >= atMacUntil && leftAt < happened) send(); }, wait + 500).unref();
}

// Spending passed 80% of the daily cap, or reached it: the Mac's window shows it, and phones are told unless
// the person is at the Mac. Fixed words only, like every other notice.
onSpending((kind) => {
  bus.emit("event", { botId: "*", type: "spending", kind });
  const body = kind === "near" ? "Today's spending has reached 80% of your daily cap." : "Today's spending cap is reached: routines and other unattended work stop until tomorrow.";
  unlessSeen(() => void tell("KodeBots", body, {}, `spend-${kind}`));
});

const told = new Set<string>(); // items already announced: an item is sent again each time it changes
bus.on("event", (e: any) => {
  // Whatever is or is not announced below, the number on the icon follows what is unread.
  if ((e.type === "status" && e.finished) || e.type === "item") badgeSoon();
  if (e.type === "status" && e.finished && e.outcome !== "stopped") {
    const bot = get<{ name: string; notifications: number }>("SELECT name, notifications FROM bots WHERE id = ?", e.botId);
    if (!bot?.notifications) return;
    const body = e.outcome === "error" ? "Ran into a problem." : e.outcome === "skipped" ? "Stopped: the daily spending cap is reached." : e.groupId ? "Replied in a group chat." : "Finished.";
    unlessSeen(() => void tell(bot.name.trim(), body, e.groupId ? { group: e.groupId } : { bot: e.botId }, `done-${e.botId}`));
  } else if (e.type === "item" && e.item?.data?.status === "pending" && (e.item.kind === "approval" || e.item.kind === "secure_form") && !told.has(e.item.id)) {
    told.add(e.item.id);
    if (told.size > 500) told.delete(told.values().next().value!);
    const bot = get<{ name: string; notifications: number }>("SELECT name, notifications FROM bots WHERE id = ?", e.item.bot_id);
    if (!bot?.notifications) return;
    // Fixed words only. What the Bot wants to do, or which site it is on, is shown once the app is open.
    const body = e.item.kind === "approval" ? "Needs your OK to continue." : "Is waiting for you to sign in.";
    const id = e.item.id;
    unlessSeen(() => {
      // Held back and answered in the meantime: nothing left to say.
      if (get<{ s: string }>("SELECT json_extract(data, '$.status') AS s FROM items WHERE id = ?", id)?.s !== "pending") return;
      void tell(bot.name.trim(), body, e.item.group_id ? { group: e.item.group_id } : { bot: e.item.bot_id }, `ask-${id}`);
    });
  }
});
