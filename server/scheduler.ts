import { all, run, uid } from "./db.ts";
import { isRunning, submit } from "./agent.ts";
import { nextRun, type Schedule } from "./schedule.ts";

export type Routine = {
  id: string; bot_id: string; name: string; prompt: string; schedule: string; enabled: number;
  next_run: number | null; kind: "schedule" | "webhook"; hook_key: string | null;
};

/** Run a routine now. `payload` is what a webhook sent; it reaches the Bot labelled as outside data. */
export async function runRoutine(r: Routine, payload?: string) {
  const now = Date.now();
  if (r.kind === "schedule") {
    run("UPDATE routines SET last_run = ?, next_run = ? WHERE id = ?", now, r.enabled ? nextRun(JSON.parse(r.schedule) as Schedule, now) : null, r.id);
  } else run("UPDATE routines SET last_run = ? WHERE id = ?", now, r.id);
  const text = payload ? `${r.prompt}\n\nPayload:\n${payload}` : r.prompt;
  const res = await submit(r.bot_id, { text, origin: r.kind === "webhook" ? "webhook" : "routine", label: r.name, task: r.prompt })
    .catch((e) => ({ status: "error" as const, text: String(e) }));
  run("INSERT INTO routine_runs (id, routine_id, ts, status, summary, cost) VALUES (?, ?, ?, ?, ?, ?)", uid(), r.id, now, res.status, res.text.slice(0, 400), "cost" in res ? res.cost ?? null : null);
  // Keep the last 20 runs of each routine.
  run("DELETE FROM routine_runs WHERE routine_id = ? AND id NOT IN (SELECT id FROM routine_runs WHERE routine_id = ? ORDER BY ts DESC LIMIT 20)", r.id, r.id);
}

// Checks twice a minute. A routine whose Bot is busy waits for the next check instead of queueing up.
export function startScheduler() {
  setInterval(() => {
    const due = all<Routine>("SELECT * FROM routines WHERE kind = 'schedule' AND enabled = 1 AND next_run IS NOT NULL AND next_run <= ?", Date.now());
    for (const r of due) if (!isRunning(r.bot_id)) void runRoutine(r);
  }, 30_000);
}
