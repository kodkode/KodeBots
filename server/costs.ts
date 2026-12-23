import { all, get, getSetting, run, setSetting, today } from "./db.ts";

// What model calls cost, in US dollars. Every call is priced when it is recorded, by the model that made it, so
// changing a Bot's model later does not change what was already spent.
//
// Claude prices are Anthropic's own API list prices per million tokens, checked against
// platform.claude.com/docs/en/about-claude/pricing on 2026-11-27 (the 5.6 models on 2026-12-23): input, output, writing to the prompt cache (the
// app caches for 5 minutes, billed at 1.25 times input) and reading from it. Not counted: US-only inference (1.1x;
// the app does not ask for it), fast mode and batch (the app uses neither).
// Other providers' prices are not known to the app: the person can enter them under Settings, Usage. Until then
// those tokens are counted as "unpriced" and do not count toward the dollar cap. Local models (Ollama) and the
// scripted stand-in cost nothing.
export type Price = { input: number; output: number; cacheWrite: number; cacheRead: number };
const p = (input: number, output: number, cacheRead = input / 10, cacheWrite = input * 1.25): Price => ({ input, output, cacheWrite, cacheRead });
const CLAUDE: Record<string, Price> = {
  "claude-fable-5-2": p(8, 40, 0.2), "claude-mythos-5-2": p(8, 40, 0.2),
  "claude-fable-5-1": p(10, 50, 0.25), "claude-mythos-5-1": p(10, 50, 0.25), "claude-fable-5": p(10, 50), "claude-mythos-5": p(10, 50),
  "claude-opus-5-6": p(4, 20, 0.2), "claude-opus-5-5": p(4, 20, 0.2),
  "claude-opus-5": p(5, 25), "claude-opus-4-8": p(5, 25), "claude-opus-4-7": p(5, 25), "claude-opus-4-6": p(5, 25),
  "claude-sonnet-5-6": p(2, 10, 0.1), "claude-sonnet-5-5": p(2, 10, 0.1), "claude-sonnet-5": p(2, 10), "claude-sonnet-4-6": p(3, 15),
  "claude-haiku-5-5": p(0.1, 0.5), "claude-haiku-4-5": p(1, 5),
};
// Claude Haiku 5.5 costs more for a request whose prompt is over 100,000 tokens.
const HAIKU_LONG = { model: "claude-haiku-5-5", over: 100_000, price: p(0.5, 2.5) };
const FREE = new Set(["ollama", "mock"]);

export type Usage = { input: number; output: number; cached: number; cacheWrite?: number };
type Custom = Record<string, { input: number; output: number }>;
const custom = (): Custom => { try { return JSON.parse(getSetting("model_prices") || "{}"); } catch { return {}; } };

/** The price of a model as this app knows it, or null when nobody has said what it costs. */
export function priceOf(providerId: string, model: string): Price | null {
  if (FREE.has(providerId)) return p(0, 0);
  const known = CLAUDE[model] ?? CLAUDE[model.replace(/-\d{8}$/, "")];
  if (known) return known;
  const c = custom()[model];
  return c ? p(c.input, c.output, c.input, c.input) : null;
}

/** Dollars for one call. `input` includes any tokens written to the cache; `cached` were read from it. */
export function costOf(providerId: string, model: string, u: Usage): number | null {
  let price = priceOf(providerId, model);
  if (!price) return null;
  if (model === HAIKU_LONG.model && u.input + u.cached > HAIKU_LONG.over) price = HAIKU_LONG.price;
  const write = Math.min(u.cacheWrite ?? 0, u.input);
  return ((u.input - write) * price.input + write * price.cacheWrite + u.cached * price.cacheRead + u.output * price.output) / 1_000_000;
}

// The cost of the run a Bot is doing now (a Bot does one at a time), so a routine run can say what it cost.
const running = new Map<string, number>();
export const startRunCost = (botId: string) => running.set(botId, 0);
export const endRunCost = (botId: string) => { const c = running.get(botId) ?? 0; running.delete(botId); return c; };

let warn: (kind: "near" | "reached") => void = () => {};
/** Who to tell when today's spending passes 80% of the daily cap, and when it reaches it (push.ts). */
export function onSpending(fn: typeof warn) { warn = fn; }

/** Record one model call for a Bot: its tokens and, when the model's price is known, what it cost. */
export function charge(botId: string, providerId: string, model: string, u: Usage): number {
  const before = spentToday();
  const cost = costOf(providerId, model, u);
  run("INSERT INTO usage (bot_id, day, input, output, cached, calls, cost, cache_write, unpriced) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?) " +
    "ON CONFLICT(bot_id, day) DO UPDATE SET input = input + excluded.input, output = output + excluded.output, cached = cached + excluded.cached, " +
    "calls = calls + 1, cost = cost + excluded.cost, cache_write = cache_write + excluded.cache_write, unpriced = unpriced + excluded.unpriced",
    botId, today(), u.input, u.output, u.cached, cost ?? 0, u.cacheWrite ?? 0, cost === null ? u.input + u.output + u.cached : 0);
  noteSpending(botId, before, cost ?? 0);
  return cost ?? 0;
}

/** Record something a Bot did that is priced in dollars, not tokens (a picture): what the service said it cost. */
export function chargeDollars(botId: string, dollars: number) {
  const before = spentToday();
  const cost = Number.isFinite(dollars) && dollars > 0 ? dollars : 0;
  run("INSERT INTO usage (bot_id, day, input, output, cached, calls, cost, cache_write, unpriced) VALUES (?, ?, 0, 0, 0, 1, ?, 0, 0) " +
    "ON CONFLICT(bot_id, day) DO UPDATE SET calls = calls + 1, cost = cost + excluded.cost", botId, today(), cost);
  noteSpending(botId, before, cost);
}

function noteSpending(botId: string, before: number, cost: number) {
  if (running.has(botId)) running.set(botId, running.get(botId)! + cost);
  const cap = capDollars(), after = before + cost;
  if (cap > 0) {
    const day = today();
    // Each warning once a day, whatever happens to the cap afterwards.
    if (after >= cap * 0.8 && after < cap && getSetting("spend_warned_near") !== day) { setSetting("spend_warned_near", day); warn("near"); }
    if (after >= cap && getSetting("spend_warned_cap") !== day) { setSetting("spend_warned_cap", day); warn("reached"); }
  }
}

export const spentToday = () => get<{ c: number }>("SELECT COALESCE(SUM(cost), 0) AS c FROM usage WHERE day = ?", today())!.c;
export const capDollars = () => Number(getSetting("daily_cap_usd")) || 0;
// Models without a price cannot be counted in dollars, so they keep a cap in tokens of their own: the same
// 2,000,000 tokens a day that was the app's only cap before dollars.
export const UNPRICED_TOKEN_CAP = 2_000_000;
export const unpricedToday = () => get<{ t: number }>("SELECT COALESCE(SUM(unpriced), 0) AS t FROM usage WHERE day = ?", today())!.t;
/** Unattended work stops for the day once all Bots together have spent the cap (0 means no dollar cap), or once
 *  models without a price have used 2,000,000 tokens today. */
export const overCap = () => { const cap = capDollars(); return (cap > 0 && spentToday() >= cap) || unpricedToday() >= UNPRICED_TOKEN_CAP; };

/** Models in use by a Bot whose price only the person can give (not Claude, not free), with the price given so far. */
export function customPriced(): { model: string; provider: string; price: { input: number; output: number } | null }[] {
  const prices = custom(), seen = new Map<string, string>();
  for (const b of all<{ provider_id: string; model: string }>("SELECT DISTINCT provider_id, model FROM bots")) {
    if (!FREE.has(b.provider_id) && !CLAUDE[b.model]) seen.set(b.model, b.provider_id);
  }
  return [...seen].map(([model, provider]) => ({ model, provider, price: prices[model] ?? null }));
}

/** Usage recorded before costs were (no model was kept then): priced once, by each Bot's current model.
 *  Cache writes were not told apart then, so they are priced as plain input; the result is an estimate. */
export function priceOldUsage() {
  if (getSetting("costs_backfilled") === "1") return;
  const rows = all<{ bot_id: string; day: string; input: number; output: number; cached: number; provider_id: string | null; model: string | null }>(
    "SELECT u.bot_id, u.day, u.input, u.output, u.cached, b.provider_id, b.model FROM usage u LEFT JOIN bots b ON b.id = u.bot_id WHERE u.cost = 0 AND u.calls > 0");
  for (const r of rows) {
    const cost = r.model ? costOf(r.provider_id ?? "", r.model, r) : null;
    if (cost !== null) run("UPDATE usage SET cost = ? WHERE bot_id = ? AND day = ?", cost, r.bot_id, r.day);
    else run("UPDATE usage SET unpriced = input + output + cached WHERE bot_id = ? AND day = ?", r.bot_id, r.day);
  }
  setSetting("costs_backfilled", "1");
}
