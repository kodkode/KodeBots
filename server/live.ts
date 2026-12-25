// Live values on a Page (2026-12-13): a Page can hold ```live blocks (web/src/page-button.ts), and when its reader
// chooses "Allow live data" the server reads each one from a connected app and the app shows the answer in place of
// the saved value. A Page is written by a Bot, with no card, possibly in a run that outside text started, and
// these reads fire whenever the Page is opened. So the gate is here, not in the choice on screen: a value is read
// only through a tool the person already lets that Bot always use, in an app that is on for it, and never one
// the app says changes things. That is nothing the Bot could not already do by itself in chat. Everything else
// keeps its saved value, with the reason. Answers are text from outside: one plain capped line, never Markdown,
// never shown to a model, never written back into the Page.
import { callTool, connectorsFor, onlyReads, readsOnly, refusal, type ConnectorRow } from "./connectors.ts";
import { get, hasRule } from "./db.ts";
import { scrubSecrets } from "./vault.ts";
import { MAX_LIVE, callKey, livesIn, oneLine, type LiveValue } from "../web/src/page-button.ts";

/** Why a value was not read live. */
export type LiveWhy = "missing" | "off" | "rule" | "writes" | "failed" | "path" | "many";
/** `wait`: the app has not answered yet; ask again in a moment (the call goes on, and is not made twice). */
export type LiveResult = { value?: string; why?: LiveWhy; at?: number; wait?: true };

// PATIENCE: how long one request waits for an app. A slow app must not hold back the values of a quick one.
const TIMEOUT = 15_000, PATIENCE = 1_200, KEEP = 60_000, KEEP_HINT = 10 * 60_000, FRESH_EVERY = 5_000;
/** One app call's answer, kept a minute: several values often read the same call, and a Page is opened often. */
type Answer = { at: number; text?: string; failed?: true };
const answers = new Map<string, Answer>();
const running = new Map<string, Promise<Answer>>();
const hints = new Map<string, { at: number; reads: boolean | undefined }>();
const lastFresh = new Map<string, number>();

async function reads(c: ConnectorRow, tool: string): Promise<boolean | undefined> {
  const key = `${c.id}\n${tool}`, known = hints.get(key);
  if (known && Date.now() - known.at < KEEP_HINT) return known.reads;
  const v = await readsOnly(c, tool);
  hints.set(key, { at: Date.now(), reads: v });
  return v;
}

function answer(botId: string, c: ConnectorRow, v: LiveValue, fresh: boolean): Promise<Answer> {
  const key = `${botId}\n${c.id}\n${callKey("", v.tool, v.arguments)}`;
  const going = running.get(key);   // first: a call under way is newer than anything kept
  if (going) return going;
  const known = answers.get(key);
  if (known && !fresh && Date.now() - known.at < KEEP) return Promise.resolve(known);
  const job = callTool(c, v.tool, v.arguments, AbortSignal.timeout(TIMEOUT))
    .then((text): Answer => ({ at: Date.now(), text }), (): Answer => ({ at: Date.now(), failed: true }))
    .then((r) => { answers.set(key, r); running.delete(key); if (answers.size > 500) answers.delete(answers.keys().next().value!); return r; });
  running.set(key, job);
  return job;
}

/** One field of a JSON answer: names and list positions joined by dots, `length` for a count. No path: the answer itself. */
export function pick(text: string, path: string): string | undefined {
  if (!path) return oneLine(text) || undefined;
  let at: unknown;
  try { at = JSON.parse(text); } catch { return undefined; }
  for (const part of path.split(".").map((p) => p.trim()).filter(Boolean)) {
    if (Array.isArray(at)) at = part === "length" ? at.length : /^\d+$/.test(part) ? at[Number(part)] : undefined;
    else if (at && typeof at === "object" && Object.hasOwn(at, part)) at = (at as Record<string, unknown>)[part];
    else return undefined;
  }
  if (typeof at === "number" || typeof at === "boolean") return String(at);
  if (typeof at === "string") return oneLine(at) || undefined;
  return undefined;
}

/** The Page's live values, in the order of its blocks. `fresh` reads past the minute's cache (after a button's call), at most every few seconds. */
export async function liveValues(page: { id: string; bot_id: string; content: string }, fresh: boolean): Promise<LiveResult[]> {
  const lives = livesIn(page.content);
  if (fresh) {
    const last = lastFresh.get(page.id) ?? 0;
    if (Date.now() - last < FRESH_EVERY) fresh = false; else lastFresh.set(page.id, Date.now());
  }
  const mine = connectorsFor(page.bot_id);
  const one = async (v: LiveValue, n: number): Promise<LiveResult> => {
    if (n >= MAX_LIVE) return { why: "many" };
    const c = mine.find((x) => x.name.toLowerCase() === v.connector.toLowerCase());
    if (!c) return { why: get("SELECT 1 FROM connectors WHERE name = ? COLLATE NOCASE", v.connector) ? "off" : "missing" };
    if (!hasRule(page.bot_id, "connector", `${c.id}:${v.tool}`)) return { why: "rule" };
    // For a Bot that may only read, asked anew each time: an app that did not answer then is "failed", not "writes".
    if (onlyReads(page.bot_id, c.id) ? await refusal(page.bot_id, c, v.tool) : (await reads(c, v.tool)) === false) return { why: "writes" };
    const got = await answer(page.bot_id, c, v, fresh);
    if (got.failed || got.text === undefined) return { why: "failed" };
    const value = pick(scrubSecrets(got.text), v.path);
    return value === undefined ? { why: "path" } : { value, at: got.at };
  };
  return Promise.all(lives.map((v, n) => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<LiveResult>((done) => { timer = setTimeout(() => done({ wait: true }), PATIENCE); });
    return Promise.race([one(v, n).catch((): LiveResult => ({ why: "failed" })), late]).finally(() => clearTimeout(timer));
  }));
}
