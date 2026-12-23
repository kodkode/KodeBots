import { z } from "zod";
import { DAYS, describeSchedule, longDate } from "../web/src/schedule-words.ts";
export { DAYS, describeSchedule };

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe("Local time, HH:MM, 24-hour");
/** True for a day that exists: "2026-02-30" has the right shape and is not one. */
const realDate = (d: string) => { const [y, m, day] = d.split("-").map(Number); const t = new Date(Date.UTC(y, m - 1, day)); return t.getUTCMonth() === m - 1 && t.getUTCDate() === day; };

export const scheduleSchema = z.union([
  z.object({ type: z.literal("interval"), minutes: z.number().int().min(5).max(10080) }),
  z.object({
    type: z.literal("daily"), time: clock,
    days: z.array(z.enum(DAYS)).min(1).max(7).optional().describe("Only on these days of the week; leave out for every day"),
  }),
  z.object({
    type: z.literal("once"), time: clock,
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(realDate, "That date does not exist.").describe("The one day it runs, YYYY-MM-DD"),
  }),
]);
export type Schedule = z.infer<typeof scheduleSchema>;

/** True for a time zone name this Mac knows ("Europe/London"). "" means this Mac's own zone. */
export function validZone(zone: string): boolean {
  if (!zone) return true;
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return true; } catch { return false; }
}

/** The wall-clock date and time a moment shows in a zone. */
function wall(t: number, zone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(t).map((p) => [p.type, Number(p.value)]));
  return parts as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** The moment a zone's clock shows this date and time. A time skipped by a clock change lands just after it. */
function atWall(zone: string, y: number, mo: number, d: number, h: number, mi: number): number {
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let t = want;
  for (let i = 0; i < 3; i++) {
    const w = wall(t, zone);
    const shown = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
    if (shown === want) return t;
    t += want - shown;
  }
  return t;
}

/** The moment `zone`'s clock (this Mac's when "" or unknown) shows this date and time. */
function moment(zone: string, y: number, mo: number, d: number, h: number, mi: number): number {
  return zone && validZone(zone) ? atWall(zone, y, mo, d, h, mi) : new Date(y, mo - 1, d, h, mi, 0, 0).getTime();
}

/** When a routine runs next, or null when it never will again (a one-time routine whose time has passed). A time
 *  is read on the clock of `zone` (a Bot's own time zone), or this Mac's when "". */
export function nextRun(s: Schedule, from: number, zone = ""): number | null {
  if (s.type === "interval") return from + s.minutes * 60_000;
  const [h, m] = s.time.split(":").map(Number);
  if (s.type === "once") {
    const [y, mo, d] = s.date.split("-").map(Number);
    const t = moment(zone, y, mo, d, h, m);
    return t > from ? t : null;
  }
  const here = new Date(from);
  const today = zone && validZone(zone) ? wall(from, zone) : { year: here.getFullYear(), month: here.getMonth() + 1, day: here.getDate() };
  // Today and the seven days after it: the last covers "every Monday" asked on a Monday after its time.
  for (let ahead = 0; ahead <= 7; ahead++) {
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day + ahead));
    if (s.days && !s.days.includes(DAYS[day.getUTCDay()])) continue;
    const t = moment(zone, day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), h, m);
    if (t > from) return t;
  }
  return null;
}

/** For a schedule somebody is setting now: when it first runs. Throws in plain words when that time has passed. */
export function firstRun(s: Schedule, zone = ""): number {
  const t = nextRun(s, Date.now(), zone);
  if (t === null) throw new Error("That date and time have already passed. Choose a later one.");
  return t;
}

/** The date and time on a clock, in words a Bot can use: "Wednesday 23 December 2026, 14:05 (Asia/Jerusalem)". */
export function nowInWords(zone = "", t = Date.now()): string {
  const timeZone = zone && validZone(zone) ? zone : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone });
  return `${longDate(t, timeZone)}, ${time} (${timeZone})`;
}
