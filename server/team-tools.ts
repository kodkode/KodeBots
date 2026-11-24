import { z } from "zod";
import { all, get, run, uid } from "./db.ts";
import { tool, type BotRow } from "./tool-types.ts";

// Set by agent.ts at startup; avoids a circular import of the run loop.
export const team: { handoff: (from: BotRow, to: BotRow, message: string) => void } = { handoff: () => {} };

export const TEAM_TOOLS = [
  tool({
    name: "message_bot",
    description:
      "Hand a piece of work to another of the user's Bots, or ask it something. The message is delivered to that " +
      "Bot's own chat and it works on it when free; its answer comes back to you later as a note, so do not wait " +
      "for it. Write the message to stand alone: the other Bot has not seen your conversation. Use this when " +
      "another Bot's job covers the task. A Bot that was itself started by another Bot's message cannot hand off further.",
    input: z.object({ bot: z.string().min(1).describe("The other Bot's name"), message: z.string().min(1).max(20000) }),
    summarize: (i) => `${i.bot}: ${i.message.slice(0, 120)}`,
    run: async (i, ctx) => {
      // One hop only: a Bot woken by another Bot reports back instead of passing work on, so Bots cannot
      // loop or build chains nobody is watching.
      if (ctx.origin === "bot") throw new Error("You were started by another Bot's message, so you cannot hand off further. Do the work yourself or say what you could not do.");
      const others = all<BotRow>("SELECT * FROM bots WHERE id != ?", ctx.bot.id);
      const to = others.find((b) => b.name.trim().toLowerCase() === i.bot.trim().toLowerCase());
      if (!to) throw new Error(others.length ? `No Bot named "${i.bot}". The user's other Bots: ${others.map((b) => b.name.trim()).join(", ")}.` : "The user has no other Bots.");
      team.handoff(ctx.bot, to, i.message);
      return `Delivered to ${to.name.trim()}. Its answer will reach you later as a note; carry on with anything else, or end your turn.`;
    },
  }),
  tool({
    name: "page_save",
    description:
      "Create or replace a Page: a titled document in Markdown that the user can open, read and edit in the app, " +
      "and that you can keep up to date. Use Pages for results worth keeping (a report, a plan, a tracker, a " +
      "briefing), not for chat replies. Saving under an existing title replaces that Page.",
    input: z.object({ title: z.string().min(1).max(120), content: z.string().max(200_000).describe("The whole Page in Markdown") }),
    summarize: (i) => i.title,
    run: async (i, ctx) => {
      const existing = get("SELECT id FROM pages WHERE bot_id = ? AND title = ? COLLATE NOCASE", ctx.bot.id, i.title);
      if (existing) run("UPDATE pages SET content = ?, updated = ? WHERE id = ?", i.content, Date.now(), existing.id);
      else run("INSERT INTO pages (id, bot_id, title, content, updated) VALUES (?, ?, ?, ?, ?)", uid(), ctx.bot.id, i.title, i.content, Date.now());
      return `Page "${i.title}" ${existing ? "updated" : "created"}. The user can open it under Pages.`;
    },
  }),
  tool({
    name: "page_read",
    description: "Read one of your Pages by title, including edits the user made. Leave the title out to list your Pages.",
    input: z.object({ title: z.string().optional() }),
    summarize: (i) => i.title ?? "all pages",
    run: async (i, ctx) => {
      if (!i.title) return all("SELECT title, updated FROM pages WHERE bot_id = ? ORDER BY updated DESC", ctx.bot.id).map((p) => `${p.title} (updated ${new Date(p.updated).toLocaleString()})`).join("\n") || "You have no Pages yet.";
      return get("SELECT content FROM pages WHERE bot_id = ? AND title = ? COLLATE NOCASE", ctx.bot.id, i.title)?.content ?? `No Page titled "${i.title}".`;
    },
  }),
];
