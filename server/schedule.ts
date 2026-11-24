import { z } from "zod";

export const scheduleSchema = z.union([
  z.object({ type: z.literal("interval"), minutes: z.number().int().min(5).max(10080) }),
  z.object({ type: z.literal("daily"), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe("Local time, HH:MM, 24-hour") }),
]);
export type Schedule = z.infer<typeof scheduleSchema>;

export function nextRun(s: Schedule, from: number): number {
  if (s.type === "interval") return from + s.minutes * 60_000;
  const [h, m] = s.time.split(":").map(Number);
  const d = new Date(from);
  d.setHours(h, m, 0, 0);
  if (d.getTime() <= from) d.setDate(d.getDate() + 1);
  return d.getTime();
}

export function describeSchedule(s: Schedule): string {
  if (s.type === "daily") return `every day at ${s.time}`;
  if (s.minutes % 1440 === 0) return `every ${s.minutes / 1440} day(s)`;
  if (s.minutes % 60 === 0) return `every ${s.minutes / 60} hour(s)`;
  return `every ${s.minutes} minutes`;
}
