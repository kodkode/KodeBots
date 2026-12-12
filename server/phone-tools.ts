// Tools that use the apps on the user's own iPhone: Calendar, Reminders, Contacts, where the phone is, timers,
// Apple Home and Apple Health.
// The Mac cannot reach into a phone, so a call here waits for a paired iPhone that has KodeBots open: the phone is
// told a request is waiting, fetches it, does the work with the phone's own permission, and sends back the result.
// Rules: only in the user's own chat with a Bot (not a routine, a group or another Bot's request), and always
// behind an approval card, since what comes back is personal and goes to the model.
import { z } from "zod";
import { DENIED, EXPIRED, tool, type Ctx } from "./tool-types.ts";

const when = (what: string) => z.string().max(40).optional().describe(`${what}, in the phone's local time, like 2026-12-14T15:00 (or 2026-12-14 for a whole day)`);

export const NOT_HERE = "The phone's apps can be used only when the person asks in this Bot's own chat: not from a routine, a group chat or another Bot's request.";
async function onPhone(ctx: Ctx, app: string, action: string, changes: boolean, title: string, summary: string, args: Record<string, unknown>, everyTime = false): Promise<string> {
  // Said before the card, so nobody is asked to approve something that will not happen.
  if (ctx.origin !== "chat" || ctx.inGroup) throw new Error(NOT_HERE);
  // `everyTime`: a card on each use. No saved "always allow" covers it and Auto Review cannot wave it through.
  const decision = await ctx.approve(everyTime ? { title, summary, review: false } : { title, summary, rule: { kind: "phone", pattern: `${app}:${changes ? "change" : "read"}` } });
  if (decision === "deny") throw new Error(DENIED);
  if (decision === "expired") throw new Error(EXPIRED);
  return ctx.phone({ app, action, args });
}
const lines = (o: Record<string, unknown>) => Object.entries(o).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `${k}: ${v}`).join("\n") || "(no details)";

/** What can be set on an Apple Home accessory. The phone maps each name to exactly one kind of HomeKit setting. */
const HOME_SETTINGS = ["power", "brightness", "hue", "saturation", "color_temperature", "speed", "position", "temperature", "mode", "lock", "door", "security"] as const;
/** These let someone into the house or switch off its alarm, so they get a card on every use. */
export const HOME_GUARDED = new Set<string>(["lock", "door", "security"]);

/** What can be read from Apple Health. The phone maps each name to exactly one kind of Health record. */
const HEALTH_KINDS = ["steps", "distance", "active_energy", "exercise_minutes", "flights", "heart_rate", "resting_heart_rate", "hrv", "sleep", "workouts", "weight"] as const;

export const PHONE_TOOLS = [
  tool({
    name: "phone_calendar",
    description:
      "Read or change the calendar on the person's iPhone (the phone's own Calendar app, with every account it shows). " +
      "list: events between `from` and `to` (default: the next 7 days). add: a new event; it goes in their default calendar " +
      "unless you name one. update or delete: by the `id` that list gave. A repeating event cannot be changed or deleted, and " +
      "nobody is ever invited. Works only when they ask in this chat with KodeBots open on the phone.",
    input: z.object({
      action: z.enum(["list", "add", "update", "delete"]),
      from: when("list: start of the range"), to: when("list: end of the range"),
      id: z.string().max(300).optional().describe("update, delete: the event's id from list"),
      title: z.string().max(300).optional(), start: when("add, update: when it starts"), end: when("add, update: when it ends (default: an hour after the start)"),
      all_day: z.boolean().optional(), location: z.string().max(300).optional(), notes: z.string().max(4000).optional(),
      calendar: z.string().max(120).optional().describe("add: the calendar's name, if not the default one"),
    }),
    summarize: (i) => `${i.action}${i.title ? " · " + i.title : ""}`,
    run: async (i, ctx) => {
      const { action, ...args } = i;
      if (action === "add" && (!i.title || !i.start)) throw new Error("A new event needs a title and a start.");
      if ((action === "update" || action === "delete") && !i.id) throw new Error("Give the event's id from list.");
      const title = action === "list" ? "read your iPhone's calendar" : action === "add" ? "add an event to your iPhone's calendar" : action === "update" ? "change an event in your iPhone's calendar" : "delete an event from your iPhone's calendar";
      return onPhone(ctx, "calendar", action, action !== "list", title, action === "list" && !i.from && !i.to ? "Events in the next 7 days" : lines(args), args);
    },
  }),
  tool({
    name: "phone_reminders",
    description:
      "Read or change the reminders on the person's iPhone (the Reminders app). list: open reminders (set include_completed " +
      "for finished ones too). add: a new reminder, in their default list unless you name one. update, complete or delete: by " +
      "the `id` that list gave. Works only when they ask in this chat with KodeBots open on the phone.",
    input: z.object({
      action: z.enum(["list", "add", "update", "complete", "delete"]),
      id: z.string().max(300).optional().describe("update, complete, delete: the reminder's id from list"),
      title: z.string().max(300).optional(), due: when("add, update: when it is due"), notes: z.string().max(4000).optional(),
      list: z.string().max(120).optional().describe("list: only this list. add: the list's name, if not the default one"),
      include_completed: z.boolean().optional(),
    }),
    summarize: (i) => `${i.action}${i.title ? " · " + i.title : ""}`,
    run: async (i, ctx) => {
      const { action, ...args } = i;
      if (action === "add" && !i.title) throw new Error("A new reminder needs a title.");
      if (["update", "complete", "delete"].includes(action) && !i.id) throw new Error("Give the reminder's id from list.");
      const title = action === "list" ? "read your iPhone's reminders" : action === "add" ? "add a reminder on your iPhone" : action === "update" ? "change a reminder on your iPhone" : action === "complete" ? "check off a reminder on your iPhone" : "delete a reminder from your iPhone";
      return onPhone(ctx, "reminders", action, action !== "list", title, action === "list" && !i.list ? `Your ${i.include_completed ? "" : "open "}reminders` : lines(args), args);
    },
  }),
  tool({
    name: "phone_contacts",
    description:
      "Look someone up in the contacts on the person's iPhone, for a phone number, email, address or birthday (search, by " +
      "name), or list their contacts' names when they ask to see them (list). Read only: contacts are never changed. " +
      "Works only when they ask in this chat with KodeBots open on the phone.",
    input: z.object({ action: z.enum(["search", "list"]), query: z.string().max(120).optional().describe("search: a name or part of one") }),
    summarize: (i) => (i.action === "search" ? `search · ${i.query ?? ""}` : "list"),
    run: async (i, ctx) => {
      if (i.action === "search" && !i.query?.trim()) throw new Error("Give a name to look up.");
      return onPhone(ctx, "contacts", i.action, false, i.action === "search" ? `look up "${i.query}" in your iPhone's contacts` : "list your iPhone's contacts", i.action === "search" ? `Name: ${i.query}` : "Names and first phone number of each contact", { query: i.query });
    },
  }),
  tool({
    name: "phone_location",
    description:
      "Read where the person's iPhone is right now: a latitude and longitude with how precise it is, not an address or " +
      "place name. Works only when they ask in this chat with KodeBots open on the phone.",
    input: z.object({}),
    summarize: () => "where the phone is",
    run: async (_i, ctx) => onPhone(ctx, "location", "read", false, "read where your iPhone is", "A position (latitude and longitude), once.", {}),
  }),
  tool({
    name: "phone_timer",
    description:
      "Set a timer or a one-time alarm on the person's iPhone, or list and cancel the ones you set. timer: `minutes` from " +
      "now, up to 24 hours. alarm: the next time the phone's clock shows `time` (HH:MM, 24-hour). On a recent iPhone " +
      "(iOS 26 or later) it rings like the phone's own alarm, also in silent mode, and a timer counts down on the Lock " +
      "Screen; on an older one it is a KodeBots notification with a sound that silent mode or a Focus can hide. The " +
      "phone's answer says which: pass that on when you confirm. Works only when they ask in this chat with KodeBots " +
      "open on the phone.",
    input: z.object({
      action: z.enum(["timer", "alarm", "list", "cancel"]),
      minutes: z.number().min(0.1).max(1440).optional().describe("timer: how long"),
      time: z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/).optional().describe("alarm: the clock time, like 07:30"),
      label: z.string().max(120).optional().describe("what it is for"),
      id: z.string().max(120).optional().describe("cancel: the id from list; leave out to cancel them all"),
    }),
    summarize: (i) => (i.action === "timer" ? `timer · ${i.minutes} min` : i.action === "alarm" ? `alarm · ${i.time}` : i.action),
    run: async (i, ctx) => {
      const { action, ...args } = i;
      if (action === "timer" && !i.minutes) throw new Error("Give the timer's length in minutes.");
      if (action === "alarm" && !i.time) throw new Error("Give the alarm's time as HH:MM.");
      const title = action === "timer" ? "start a timer on your iPhone" : action === "alarm" ? "set an alarm on your iPhone" : action === "list" ? "list the timers and alarms it set on your iPhone" : "cancel a timer or alarm on your iPhone";
      return onPhone(ctx, "timer", action, action !== "list", title, action === "list" ? "The ones KodeBots set" : action === "cancel" && !i.id ? "All the ones KodeBots set" : lines(args), args);
    },
  }),
  tool({
    name: "phone_health",
    description:
      "Read the person's Apple Health data through their iPhone, to answer a question about their activity, sleep, heart " +
      "or workouts. Read only: Health data is never changed. `what`: the kinds you need, from steps, distance (walked or " +
      "run), active_energy, exercise_minutes, flights, heart_rate, resting_heart_rate, hrv, sleep, workouts, weight. They " +
      "come back per day between `from` and `to` (default: the last 7 days; at most 92 days in one call): totals for " +
      "activity, average with lowest and highest for heart rate, time asleep per night with its stages, and each workout " +
      "with its kind, length, distance and energy. Only what the person allowed in the phone's Health permission comes " +
      "back (they may have shared only the last 30 days), and the phone cannot tell \"not allowed\" from \"no data\": when " +
      "something is empty, say both are possible. " +
      "You are not a doctor: report what the data shows and leave diagnosis to one. The person is asked every time. " +
      "Works only when they ask in this chat with KodeBots open on the phone.",
    input: z.object({
      what: z.array(z.enum(HEALTH_KINDS)).min(1).max(HEALTH_KINDS.length).describe("which kinds of data"),
      from: when("start of the range"), to: when("end of the range"),
    }),
    summarize: (i) => [...new Set(i.what)].join(", ").replaceAll("_", " "),
    run: async (i, ctx) => {
      const what = [...new Set(i.what)];
      // Refused here, before the person is asked for something the phone would turn down anyway.
      // Only the clearly over-long range: the dates are in the phone's time zone, so the phone judges the rest.
      const start = i.from ? Date.parse(i.from) : NaN, end = Math.min(i.to ? Date.parse(i.to) : Date.now(), Date.now());
      if (end - start > 93 * 86_400_000) throw new Error("That is more than 92 days in one call. Ask for a shorter range, or for several ranges one after another.");
      const range = i.from || i.to ? `${i.from ?? "7 days before"} to ${i.to ?? "now"}` : "The last 7 days";
      // Every time: what comes back is about the person's body and goes to the model, so no standing permission covers it.
      return onPhone(ctx, "health", "read", false, "read your Apple Health data", `${what.join(", ").replaceAll("_", " ")}\n${range}`, { what, from: i.from, to: i.to }, true);
    },
  }),
  tool({
    name: "phone_home",
    description:
      "Read or change the person's Apple Home accessories through their iPhone: lights, plugs, fans, blinds, thermostats, " +
      "locks, garage doors and security systems. list: every accessory with its `id`, room, and the settings it has with " +
      "their values now. set: change one setting of one accessory; give the `id` and `name` exactly as list showed them. " +
      "Settings and values: power on|off; brightness 0-100; hue 0-360; saturation 0-100; color_temperature (mired); " +
      "speed 0-100 (fan); position 0-100 (blind, 100 is fully open); temperature (target, in Celsius); " +
      "mode off|heat|cool|auto (thermostat); lock locked|unlocked; door open|closed (garage); security home|away|night|off. " +
      "A lock, a garage door and a security system ask the person every time. " +
      "Works only when they ask in this chat with KodeBots open on the phone.",
    input: z.object({
      action: z.enum(["list", "set"]),
      id: z.string().max(80).optional().describe("set: the accessory's id from list"),
      name: z.string().max(200).optional().describe("set: the accessory's name as list showed it; the phone refuses if it does not match the id"),
      setting: z.enum(HOME_SETTINGS).optional().describe("set: which setting"),
      value: z.string().max(40).optional().describe("set: the new value, as text"),
      room: z.string().max(120).optional().describe("list: only this room"),
    }),
    summarize: (i) => (i.action === "list" ? `list${i.room ? " · " + i.room : ""}` : `${i.name ?? "?"} · ${i.setting} ${i.value}`),
    run: async (i, ctx) => {
      if (i.action === "list") return onPhone(ctx, "home", "list", false, "read your Apple Home accessories", i.room ? `Accessories in ${i.room}, with what each is set to` : "Every accessory, with what each is set to", { room: i.room });
      if (!i.id || !i.name?.trim() || !i.setting || !i.value?.trim()) throw new Error("To change an accessory give its id and name from list, the setting and the new value.");
      const value = i.value.trim().toLowerCase(), guarded = HOME_GUARDED.has(i.setting);
      const words: Record<string, string> = { lock: value === "unlocked" ? "unlock" : "lock", door: value === "open" ? "open" : "close", security: value === "off" ? "turn off" : "set" };
      const title = i.setting === "lock" ? `${words.lock} “${i.name}” in Apple Home` : i.setting === "door" ? `${words.door} “${i.name}” in Apple Home`
        : i.setting === "security" ? `${words.security} the security system “${i.name}” in Apple Home` : `change “${i.name}” in Apple Home`;
      return onPhone(ctx, "home", "set", true, title, `Accessory: ${i.name}\n${i.setting.replace("_", " ")}: ${value}`, { id: i.id, name: i.name.trim(), setting: i.setting, value }, guarded);
    },
  }),
];
