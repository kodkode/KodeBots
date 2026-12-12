// Tools that use the apps on the user's own iPhone: Calendar, Reminders, Contacts, where the phone is, and timers.
// The Mac cannot reach into a phone, so a call here waits for a paired iPhone that has KodeBots open: the phone is
// told a request is waiting, fetches it, does the work with the phone's own permission, and sends back the result.
// Rules: only in the user's own chat with a Bot (not a routine, a group or another Bot's request), and always
// behind an approval card, since what comes back is personal and goes to the model.
import { z } from "zod";
import { DENIED, EXPIRED, tool, type Ctx } from "./tool-types.ts";

const when = (what: string) => z.string().max(40).optional().describe(`${what}, in the phone's local time, like 2026-12-14T15:00 (or 2026-12-14 for a whole day)`);

export const NOT_HERE = "The phone's apps can be used only when the person asks in this Bot's own chat: not from a routine, a group chat or another Bot's request.";
async function onPhone(ctx: Ctx, app: string, action: string, changes: boolean, title: string, summary: string, args: Record<string, unknown>): Promise<string> {
  // Said before the card, so nobody is asked to approve something that will not happen.
  if (ctx.origin !== "chat" || ctx.inGroup) throw new Error(NOT_HERE);
  const decision = await ctx.approve({ title, summary, rule: { kind: "phone", pattern: `${app}:${changes ? "change" : "read"}` } });
  if (decision === "deny") throw new Error(DENIED);
  if (decision === "expired") throw new Error(EXPIRED);
  return ctx.phone({ app, action, args });
}
const lines = (o: Record<string, unknown>) => Object.entries(o).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `${k}: ${v}`).join("\n") || "(no details)";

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
      "now, up to 24 hours. alarm: the next time the phone's clock shows `time` (HH:MM, 24-hour). It arrives as a KodeBots " +
      "notification with a sound, not as an alarm in the Clock app, so it does not ring through silent mode or a Focus: " +
      "say so when you confirm. Works only when they ask in this chat with KodeBots open on the phone.",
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
];
