import { z } from "zod";

export const scheduleSchema = z.union([
  z.object({ type: z.literal("interval"), minutes: z.number().int().min(5).max(10080) }),
  z.object({ type: z.literal("daily"), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe("Local time, HH:MM, 24-hour") }),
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

/** When a routine runs next. A daily time is read on the clock of `zone` (a Bot's own time zone), or this Mac's when "". */
export function nextRun(s: Schedule, from: number, zone = ""): number {
  if (s.type === "interval") return from + s.minutes * 60_000;
  const [h, m] = s.time.split(":").map(Number);
  if (!zone || !validZone(zone)) {
    const d = new Date(from);
    d.setHours(h, m, 0, 0);
    if (d.getTime() <= from) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  const today = wall(from, zone);
  let t = atWall(zone, today.year, today.month, today.day, h, m);
  if (t <= from) {
    const tomorrow = new Date(Date.UTC(today.year, today.month - 1, today.day + 1));
    t = atWall(zone, tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, tomorrow.getUTCDate(), h, m);
  }
  return t;
}

export function describeSchedule(s: Schedule, zone = ""): string {
  if (s.type === "daily") return `every day at ${s.time}${zone ? ` (${zone.replace(/_/g, " ")} time)` : ""}`;
  if (s.minutes % 1440 === 0) return `every ${s.minutes / 1440} day(s)`;
  if (s.minutes % 60 === 0) return `every ${s.minutes / 60} hour(s)`;
  return `every ${s.minutes} minutes`;
}
