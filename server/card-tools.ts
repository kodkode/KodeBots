// Cards a Bot can put in the chat (as in Grok Bot): a question with choices, a routine it suggests, a file it
// made. And the small things a person asks a Bot for in chat instead of opening settings: its routines and its
// notifications.
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { connectorsFor } from "./connectors.ts";
import { all, get, run, zoneFor } from "./db.ts";
import { resolveInWorkspace, workspaceRoot } from "./sandbox.ts";
import { describeSchedule, firstRun, nextRun, scheduleSchema, type Schedule } from "./schedule.ts";
import { tool } from "./tool-types.ts";

export const CARD_TOOLS = [
  tool({
    name: "ask_user",
    description:
      "Ask the person one question and show the possible answers as buttons (lettered A, B, C…). Use it when you " +
      "need a choice from them before you can go on, and the choices are few and clear. They can also type their " +
      "own answer. After calling it, end your turn: their answer arrives as their next message. Do not use it for " +
      "permission to run a tool (the app asks for that itself), or for passwords and codes.",
    input: z.object({
      question: z.string().trim().min(1).max(600),
      options: z.array(z.string().trim().min(1).max(160)).min(2).max(6).describe("The choices, each a few words"),
    }),
    summarize: (i) => i.question.slice(0, 80),
    run: async (i, ctx) => {
      ctx.post("question", { text: i.question, options: i.options, status: "pending" });
      return "The question is in the chat with its choices as buttons. End your turn now and wait; the answer comes as the person's next message.";
    },
  }),
  tool({
    name: "suggest_routine",
    description:
      "Suggest a routine instead of creating it: the person sees a 'Suggested routine' card with Add and Dismiss. " +
      "Use it when you notice recurring work you could take over and they have not asked for a routine. When they " +
      "ask for one outright, use create_routine. Write the prompt to stand alone, as for create_routine.",
    input: z.object({
      name: z.string().trim().min(1).max(80), prompt: z.string().trim().min(1).max(20000), schedule: scheduleSchema,
      why: z.string().trim().max(300).default("").describe("One line: what this would take off their plate"),
    }),
    summarize: (i) => `${i.name} — ${describeSchedule(i.schedule)}`,
    run: async (i, ctx) => {
      firstRun(i.schedule, zoneFor(ctx.bot.timezone)); // a one-time suggestion for a time already past is refused here
      ctx.post("suggestion", { name: i.name, prompt: i.prompt, schedule: i.schedule, scheduleText: describeSchedule(i.schedule, zoneFor(ctx.bot.timezone)), why: i.why, status: "pending" });
      return "Suggested. The card is in the chat; it becomes a routine only if the person chooses Add. Do not create it yourself.";
    },
  }),
  tool({
    name: "connector_card",
    description:
      "Put a card for one connected app (a connector) into the chat: its name, whether it is connected and whether " +
      "you may use it, with a Manage button for the person. Use it when they ask whether an app is connected, ask " +
      "you to connect or manage one, or when you need an app you do not have. You cannot connect an app or give " +
      "yourself one: only the person can, and the card is how they get there.",
    input: z.object({
      app: z.string().trim().min(1).max(80).describe("The app's name, as connector_list_tools shows it or as the person said it"),
      note: z.string().trim().max(200).default("").describe("Optional: one line on why you are showing it"),
    }),
    summarize: (i) => i.app,
    run: async (i, ctx) => {
      const want = i.app.toLowerCase();
      const mine = connectorsFor(ctx.bot.id);
      const known = all<{ id: string; name: string }>("SELECT id, name FROM connectors ORDER BY name");
      const hit = known.find((c) => c.name.toLowerCase() === want) ?? known.find((c) => c.name.toLowerCase().includes(want) || want.includes(c.name.toLowerCase()));
      // The card reads the app's state as it is when looked at, so it stays right after the person changes it.
      ctx.post("connector", { connector: hit?.id ?? "", name: hit?.name ?? i.app, note: i.note });
      if (hit && mine.some((c) => c.id === hit.id)) return `The card for ${hit.name} is in the chat. You may use this app.`;
      return `The card for ${hit?.name ?? i.app} is in the chat. You cannot use this app now: the person decides whether to connect it and let you use it. Do not ask again in this turn.`;
    },
  }),
  tool({
    name: "send_file",
    description:
      "Put a file from the workspace into the chat as a card the person can open (and find later in your Library). " +
      "Use it for a finished result: a report, a spreadsheet, a document, an image. Path is relative to the workspace root.",
    input: z.object({ path: z.string().min(1).max(400), note: z.string().trim().max(200).default("").describe("Optional: one line on what the file is") }),
    summarize: (i) => i.path,
    run: async (i, ctx) => {
      const p = resolveInWorkspace(i.path);
      const st = fs.statSync(p);
      if (!st.isFile()) return "That is a folder, not a file.";
      const rel = path.relative(fs.realpathSync(workspaceRoot), p);
      ctx.post("file", { path: rel, name: path.basename(rel), size: st.size, note: i.note });
      return `Sent ${rel} to the chat as a file card.`;
    },
  }),
  tool({
    name: "list_routines",
    description: "List this Bot's own routines: name, when each runs, whether it is paused, and its instruction.",
    input: z.object({}),
    summarize: () => "",
    run: async (_i, ctx) => {
      const { describeWatch, watchOf } = await import("./watch.ts"); // loaded here: watch.ts needs the agent, which needs this list
      return all("SELECT * FROM routines WHERE bot_id = ? ORDER BY rowid", ctx.bot.id).map((r) =>
        `${r.name}${r.enabled ? "" : " (paused)"}${r.fresh ? " (each run starts fresh)" : ""} — ${r.kind === "schedule" ? describeSchedule(JSON.parse(r.schedule) as Schedule, zoneFor(ctx.bot.timezone)) : r.kind === "watch" ? `runs when there is something ${describeWatch(watchOf(r), ctx.bot.id)}` : `started by ${r.kind}`}\n  ${String(r.prompt).slice(0, 600)}`).join("\n\n") || "(no routines yet)";
    },
  }),
  tool({
    name: "update_routine",
    description:
      "Change one of this Bot's own routines, found by its current name: its name, its instruction, its schedule, " +
      "whether each run starts fresh (as for create_routine), or whether it is paused. Give only what should change. The person approves each change. Routines started by a " +
      "webhook, an email, Slack or a watch keep their trigger; only their name, instruction and pause can change here. " +
      "For a watch, how often it checks and the words it waits for can change too, never what it watches.",
    input: z.object({
      routine: z.string().trim().min(1).max(80).describe("The routine's current name"),
      name: z.string().trim().min(1).max(80).optional(), prompt: z.string().trim().min(1).max(20000).optional(),
      schedule: scheduleSchema.optional(), paused: z.boolean().optional(), fresh: z.boolean().optional(),
      minutes: z.number().int().min(10).max(10080).optional().describe("For a watch: how often it checks; 15 or more for a page, 10 or more for an app"),
      mentions: z.string().trim().max(200).optional().describe("For a watch: run only when the new text contains these words; empty for anything new"),
    }),
    gate: (i) => ({
      title: `change the routine “${i.routine}”`,
      summary: [i.name && `New name: ${i.name}`, i.schedule && `When: ${describeSchedule(i.schedule)}`, i.paused !== undefined && (i.paused ? "Pause it" : "Resume it"), i.fresh !== undefined && (i.fresh ? "Start each run fresh, without this chat" : "Continue this chat in each run"), i.minutes && `Check every ${i.minutes} minutes`, i.mentions !== undefined && (i.mentions ? `Only when the new text mentions “${i.mentions}”` : "Run for anything new"), i.prompt && `New instruction:\n${i.prompt}`].filter(Boolean).join("\n") || "(nothing to change)",
      review: false,
    }),
    summarize: (i) => i.routine,
    run: async (i, ctx) => {
      const { isSpent } = await import("./scheduler.ts"); // loaded here: scheduler.ts needs the agent, which needs this list
      const r = get("SELECT * FROM routines WHERE bot_id = ? AND lower(name) = lower(?)", ctx.bot.id, i.routine);
      if (!r) return `No routine named "${i.routine}". Use list_routines to see their names.`;
      if (r.builtin) return "That routine is kept by the app (the daily check-in); the person changes it under the Bot's details.";
      const schedule = r.kind === "schedule" && i.schedule ? i.schedule : (JSON.parse(r.schedule) as Schedule);
      const zone = zoneFor(ctx.bot.timezone);
      // A one-time routine that has run is off; giving it a new time switches it on again.
      const enabled = i.paused === undefined ? !!r.enabled || (!!i.schedule && isSpent(r as any)) : !i.paused;
      if (r.kind === "schedule" && enabled && (i.schedule || !r.enabled)) firstRun(schedule, zone); // refuses a time already past
      if ((i.minutes !== undefined || i.mentions !== undefined) && r.kind !== "watch") return `"${r.name}" is not a watch, so it has no check interval or words to wait for. Nothing was changed.`;
      if (r.kind === "watch" && (i.minutes !== undefined || i.mentions !== undefined)) {
        const { cleanWatch, watchOf } = await import("./watch.ts"); // loaded here: watch.ts needs the agent, which needs this list
        const old = watchOf(r);
        // Only how often and which words: what is watched stays as the person set it up.
        run("UPDATE routines SET trigger = ? WHERE id = ?", JSON.stringify(cleanWatch({ ...old, minutes: i.minutes ?? old.minutes, contains: i.mentions ?? old.contains })), r.id);
      }
      // A watch that paused itself starts clean when it is switched back on (as in the routine form).
      if (r.kind === "watch" && enabled && !r.enabled) run("UPDATE routines SET watch_state = json_remove(watch_state, '$.error', '$.churn') WHERE id = ?", r.id);
      run("UPDATE routines SET name = ?, prompt = ?, schedule = ?, enabled = ?, next_run = ?, fresh = ? WHERE id = ?",
        i.name ?? r.name, i.prompt ?? r.prompt, JSON.stringify(schedule), enabled ? 1 : 0,
        r.kind === "schedule" && enabled ? nextRun(schedule, Date.now(), zone) ?? r.next_run : null, (i.fresh ?? !!r.fresh) ? 1 : 0, r.id);
      return `Routine "${i.name ?? r.name}" updated${r.kind === "schedule" ? `: ${describeSchedule(schedule, zone)}` : ""}${enabled ? "" : " (paused)"}.`;
    },
  }),
  tool({
    name: "set_notifications",
    description: "Turn this Bot's notifications to the person on or off, when they ask for that. With them off, the person is not alerted when you finish or wait for them.",
    input: z.object({ on: z.boolean() }),
    summarize: (i) => (i.on ? "on" : "off"),
    run: async (i, ctx) => {
      run("UPDATE bots SET notifications = ? WHERE id = ?", i.on ? 1 : 0, ctx.bot.id);
      return `Notifications are now ${i.on ? "on" : "off"} for this Bot.`;
    },
  }),
];
