import { all, get, run, uid, zoneFor } from "./db.ts";
import { isRunning, submit } from "./agent.ts";
import { nextRun, type Schedule } from "./schedule.ts";

export type Routine = {
  id: string; bot_id: string; name: string; prompt: string; schedule: string; enabled: number;
  next_run: number | null; kind: "schedule" | "webhook" | "email" | "slack" | "watch"; hook_key: string | null; trigger?: string; watch_state?: string; fresh?: number;
};

/** A Bot's time zone for its daily routines; "" is this Mac's. */
export const zoneOf = (botId: string): string => zoneFor(get<{ timezone: string }>("SELECT timezone FROM bots WHERE id = ?", botId)?.timezone);

/** True for a one-time routine that is off because its time has passed. */
export const isSpent = (r: Pick<Routine, "kind" | "schedule" | "enabled" | "bot_id">): boolean => {
  if (r.kind !== "schedule" || r.enabled) return false;
  const s = JSON.parse(r.schedule) as Schedule;
  return s.type === "once" && nextRun(s, Date.now(), zoneOf(r.bot_id)) === null;
};

/** After a Bot's time zone changes, its scheduled routines move to the new clock. */
export function rescheduleBot(botId: string) {
  const zone = zoneOf(botId);
  for (const r of all<Routine>("SELECT * FROM routines WHERE bot_id = ? AND kind = 'schedule' AND enabled = 1", botId)) {
    // A one-time routine whose time is already past on the new clock keeps the moment it had.
    const next = nextRun(JSON.parse(r.schedule) as Schedule, Date.now(), zone) ?? r.next_run;
    run("UPDATE routines SET next_run = ? WHERE id = ?", next, r.id);
  }
}

/** Run a routine now. `payload` is what a webhook sent; it reaches the Bot labelled as outside data. */
export async function runRoutine(r: Routine, payload?: string) {
  const now = Date.now();
  if (r.kind === "schedule") {
    // A one-time routine has no next time once it has run: it switches itself off. (A test run before its time leaves it set.)
    const next = r.enabled ? nextRun(JSON.parse(r.schedule) as Schedule, now, zoneOf(r.bot_id)) : null;
    run("UPDATE routines SET last_run = ?, next_run = ?, enabled = ? WHERE id = ?", now, next, next === null ? 0 : 1, r.id);
  } else run("UPDATE routines SET last_run = ? WHERE id = ?", now, r.id);
  const text = payload ? `${r.prompt}\n\nPayload:\n${payload}` : r.prompt;
  // Anything that arrived from outside (a webhook, an email, a Slack message) reaches the Bot framed as data.
  const res = await submit(r.bot_id, { text, origin: payload ? "webhook" : "routine", label: r.name, routineId: r.id, task: r.prompt, fresh: r.fresh ? r.id : undefined, ...(r.kind === "watch" ? { started: "watch" } : {}) })
    .catch((e) => ({ status: "error" as const, text: String(e) }));
  run("INSERT INTO routine_runs (id, routine_id, ts, status, summary, cost) VALUES (?, ?, ?, ?, ?, ?)", uid(), r.id, now, res.status, res.text.slice(0, 400), "cost" in res ? res.cost ?? null : null);
  // The Record on Today lists them, so many are kept; not without end, for a routine that runs every ten minutes.
  run("DELETE FROM routine_runs WHERE routine_id = ? AND id NOT IN (SELECT id FROM routine_runs WHERE routine_id = ? ORDER BY ts DESC LIMIT 500)", r.id, r.id);
}

// Checks twice a minute. A routine whose Bot is busy waits for the next check instead of queueing up.
export function startScheduler() {
  setInterval(() => {
    const due = all<Routine>("SELECT * FROM routines WHERE kind = 'schedule' AND enabled = 1 AND next_run IS NOT NULL AND next_run <= ?", Date.now());
    for (const r of due) if (!isRunning(r.bot_id)) void runRoutine(r);
  }, 30_000);
}
