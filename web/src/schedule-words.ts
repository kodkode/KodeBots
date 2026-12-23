// What a schedule looks like and how it is said, shared by the server and the interface.

/** Days of the week by their short names, in the order JavaScript counts them (Sunday is 0). */
export const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** English dates without the comma after the weekday: "Friday 25 December 2026". */
export const longDate = (t: Date | number, timeZone: string) => new Date(t).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone }).replace(",", "");

export type ScheduleShape =
  | { type: "interval"; minutes: number }
  | { type: "daily"; time: string; days?: (typeof DAYS)[number][] }
  | { type: "once"; date: string; time: string };

/** "Monday to Friday", "every Sunday and Tuesday": three days or more in a row are named by their ends. */
function describeDays(days: readonly string[]): string {
  const on = DAYS.map((d) => days.includes(d)), n = on.filter(Boolean).length;
  const starts = DAYS.map((_, i) => i).filter((i) => on[i] && !on[(i + 6) % 7]);
  if (n >= 3 && starts.length === 1) return `${DAY_NAMES[starts[0]]} to ${DAY_NAMES[(starts[0] + n - 1) % 7]}`;
  const names = DAY_NAMES.filter((_, i) => on[i]);
  return `every ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`}`;
}

export function describeSchedule(s: ScheduleShape, zone = ""): string {
  const at = (time: string) => `${time}${zone ? ` (${zone.replace(/_/g, " ")} time)` : ""}`;
  if (s.type === "once") {
    return `once, on ${longDate(Date.parse(`${s.date}T12:00:00Z`), "UTC")} at ${at(s.time)}`;
  }
  if (s.type === "daily") {
    const some = s.days && new Set(s.days).size < 7;
    return `${some ? describeDays(s.days!) : "every day"} at ${at(s.time)}`;
  }
  if (s.minutes % 1440 === 0) return `every ${s.minutes / 1440} day(s)`;
  if (s.minutes % 60 === 0) return `every ${s.minutes / 60} hour(s)`;
  return `every ${s.minutes} minutes`;
}
