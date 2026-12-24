import http from "node:http";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { all, get } from "./db.ts";
import { heldSince, runRoutine, type Routine } from "./scheduler.ts";

// Routines started from outside (as in Grok Bot): a webhook, a GitHub or Linear event, an email to the Bots'
// mailbox, or a Slack message in a channel. Whatever arrives is passed to the Bot as data from outside, never
// as the person's instruction, and the run counts as unattended work under the daily cap.
//
// Webhooks reach the main server on this Mac, and the tunnel's listener (see mobile.ts) when away access is set
// up, which is how GitHub and Linear reach it. Each kind proves itself its own way:
//  - any app: the routine's key as a Bearer token;
//  - GitHub: the X-Hub-Signature-256 header, an HMAC-SHA256 of the raw body keyed with the routine's key;
//  - Linear: the Linear-Signature header, the same HMAC (hex, no prefix) keyed with Linear's signing secret, which
//    the person pasted into the routine, and a webhookTimestamp in the body no older than two minutes.
// A wrong key, a wrong signature and an unknown routine all get the same answer.

export type Trigger = { source?: "generic" | "github" | "linear"; from?: string; subject?: string; channel?: string; contains?: string };
export const triggerOf = (r: { trigger?: string }): Trigger => { try { return JSON.parse(r.trigger || "{}"); } catch { return {}; } };

const MAX_PAYLOAD = 20_000;       // what the Bot is shown
const MAX_BODY = 1_000_000;       // what is read, so a large GitHub event can still be checked

/** A routine started from outside runs at most 30 times an hour, so a noisy source cannot run up a bill. */
const recent = new Map<string, number[]>();
export function mayStart(routineId: string): boolean {
  const now = Date.now(), list = (recent.get(routineId) ?? []).filter((t) => t > now - 3_600_000);
  if (list.length >= 30) { recent.set(routineId, list); return false; }
  list.push(now); recent.set(routineId, list);
  return true;
}

/** Starts a routine from outside with what arrived, if it is on and has not hit its hourly limit. */
export function startFromOutside(r: Routine, payload: string): "started" | "paused" | "limited" {
  if (!r.enabled || heldSince()) return "paused";
  if (!mayStart(r.id)) return "limited";
  void runRoutine(r, payload.length > MAX_PAYLOAD ? payload.slice(0, MAX_PAYLOAD) + "\n[cut]" : payload);
  return "started";
}

async function readBody(req: http.IncomingMessage): Promise<Buffer | null> {
  const parts: Buffer[] = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > MAX_BODY) return null; parts.push(c); }
  return Buffer.concat(parts);
}
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const hmac = (key: string, body: Buffer) => createHmac("sha256", key).update(body).digest("hex");

/** POST /hooks/:id, on this Mac or through the tunnel. */
export async function handleHook(req: http.IncomingMessage, res: http.ServerResponse, id: string) {
  const answer = (status: number, text: string) => res.writeHead(status, { "content-type": "text/plain" }).end(text);
  try {
    const body = await readBody(req);
    if (!body) return answer(413, "too large");
    const r = get<Routine & { trigger: string }>("SELECT * FROM routines WHERE id = ? AND kind = 'webhook'", id);
    // Something is always compared, so an unknown routine takes as long as a wrong key.
    const key = r?.hook_key ?? randomBytes(24).toString("base64url");
    const source = r ? triggerOf(r).source ?? "generic" : "generic";
    let ok = false, label = "";
    if (source === "github") {
      ok = same(String(req.headers["x-hub-signature-256"] ?? ""), `sha256=${hmac(key, body)}`);
      label = `GitHub event: ${String(req.headers["x-github-event"] ?? "unknown").slice(0, 40)}\n`;
    } else if (source === "linear") {
      ok = same(String(req.headers["linear-signature"] ?? ""), hmac(key, body));
      if (ok) { try { ok = Math.abs(Date.now() - Number(JSON.parse(body.toString("utf8")).webhookTimestamp)) < 120_000; } catch { ok = false; } }
      label = "Linear event\n";
    } else {
      ok = same((req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""), key);
    }
    if (!r || !ok) return answer(401, "unauthorized");
    const result = startFromOutside(r, label + body.toString("utf8"));
    if (result === "paused") return answer(409, "routine is paused");
    if (result === "limited") return answer(429, "too many runs this hour");
    res.writeHead(200, { "content-type": "application/json" }).end('{"accepted":true}');
  } catch { answer(400, "bad request"); }
}

/** An email to the Bots' mailbox from someone other than the person: the routines whose filters it matches. */
export function emailRoutines(from: string, subject: string): Routine[] {
  return all<Routine & { trigger: string }>("SELECT * FROM routines WHERE kind = 'email' AND enabled = 1").filter((r) => {
    const t = triggerOf(r);
    return (!t.from || from.toLowerCase().includes(t.from.toLowerCase())) && (!t.subject || subject.toLowerCase().includes(t.subject.toLowerCase()));
  }).slice(0, 3);
}

/** A Slack message in a channel: the routines watching that channel (by ID or name) whose words it contains. */
export function slackRoutines(channelId: string, channelName: string, text: string): Routine[] {
  return all<Routine & { trigger: string }>("SELECT * FROM routines WHERE kind = 'slack' AND enabled = 1").filter((r) => {
    const t = triggerOf(r), want = (t.channel ?? "").replace(/^#/, "").toLowerCase();
    return (!want || want === channelId.toLowerCase() || want === channelName.toLowerCase()) && (!t.contains || text.toLowerCase().includes(t.contains.toLowerCase()));
  }).slice(0, 3);
}
