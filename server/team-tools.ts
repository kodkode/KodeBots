import { z } from "zod";
import { all, get, run, uid } from "./db.ts";
import { tool, type BotRow } from "./tool-types.ts";

// Set by agent.ts at startup; avoids a circular import of the run loop.
export const team: { handoff: (from: BotRow, to: BotRow, message: string) => void; running: (botId: string) => boolean } = { handoff: () => {}, running: () => false };

const ago = (ts: number) => { const m = Math.round((Date.now() - ts) / 60_000); return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
const flat = (s: unknown, n: number) => { const t = String(s ?? "").replace(/[*_`#>|]+/g, "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };

export const TEAM_TOOLS = [
  tool({
    name: "team_overview",
    description:
      "See what the person's other Bots have been doing: whether each is working, its latest reply, routine runs and " +
      "anything waiting for the person's OK. Read-only. Use it to check in, to coordinate work, or before handing work on.",
    input: z.object({ hours: z.number().int().min(1).max(168).default(24).describe("How far back to look") }),
    summarize: (i) => `last ${i.hours} h`,
    run: async (i, ctx) => {
      const since = Date.now() - i.hours * 3_600_000;
      const lines: string[] = [];
      for (const b of all<BotRow>("SELECT * FROM bots WHERE id != ? AND hidden = 0 ORDER BY created", ctx.bot.id)) {
        const reply = get("SELECT ts, data FROM items WHERE bot_id = ? AND kind = 'assistant' AND ts > ? ORDER BY ts DESC LIMIT 1", b.id, since);
        const waiting = all("SELECT data FROM items WHERE bot_id = ? AND kind IN ('approval', 'secure_form') AND json_extract(data, '$.status') = 'pending'", b.id);
        const runs = all("SELECT r.name, x.ts, x.status, x.summary FROM routine_runs x JOIN routines r ON r.id = x.routine_id WHERE r.bot_id = ? AND x.ts > ? ORDER BY x.ts DESC LIMIT 5", b.id, since);
        const parts = [`## ${b.name.trim()}${b.job ? ` (${flat(b.job, 80)})` : ""}${team.running(b.id) ? " · working now" : ""}`];
        if (reply) parts.push(`Latest reply, ${ago(reply.ts)}: ${flat(JSON.parse(reply.data).text, 240)}`);
        for (const r of runs) parts.push(`Routine "${r.name}" ${ago(r.ts)}: ${r.status}${r.summary ? ` — ${flat(r.summary, 160)}` : ""}`);
        for (const w of waiting) { const d = JSON.parse(w.data); parts.push(`Waiting for the person's OK: ${d.title ?? `sign in to ${d.site}`}`); }
        if (parts.length > 1) lines.push(parts.join("\n"));
      }
      return lines.length ? lines.join("\n\n") : `Nothing from the other Bots in the last ${i.hours} hours.`;
    },
  }),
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
      "briefing), not for chat replies. Saving under an existing title replaces that Page. A Page can hold charts: " +
      "a fenced code block with the language `chart` and JSON like {\"type\":\"bar\",\"title\":\"Sales\",\"labels\":[\"Jan\",\"Feb\"]," +
      "\"series\":[{\"name\":\"2026\",\"values\":[12,19]}]} (type bar, line or pie; up to 6 series, 60 labels; a pie uses " +
      "the first series). Tables with more than six rows get a filter box, so trackers can be one long table. A Page can " +
      "hold buttons that run one of your routines when the user presses them and confirms: a fenced code block with the " +
      "language `button` and JSON like {\"label\":\"Run the weekly digest\",\"routine\":\"Weekly pipeline digest\"} " +
      "(the routine's exact name; create the routine first). A button can instead make one call in one of your " +
      "connectors, with fixed arguments: {\"label\":\"File an issue\",\"connector\":\"Linear\",\"tool\":\"create_issue\"," +
      "\"arguments\":{\"title\":\"Follow up\"}} (the connector's name, the tool's exact name, arguments matching its " +
      "schema, under 1000 characters). Before each press the user is shown the connector, the tool and every " +
      "argument, and confirms; no model takes part, so everything the call needs must be in the arguments. " +
      "Add a button only when the user asks for one. A Page can show a value that is read live from one of your " +
      "connectors each time the user opens it: a fenced code block with the language `live` and JSON like " +
      "{\"label\":\"Open issues\",\"connector\":\"Linear\",\"tool\":\"list_issues\",\"arguments\":{\"state\":\"open\"}," +
      "\"path\":\"issues.length\",\"value\":\"12\"}. `value` is what you saw when you wrote the Page; it is shown until the " +
      "user allows live data, and to anyone reading a shared link. `path` (optional) picks one field of a JSON " +
      "answer: names and list positions joined by dots, `length` for a count; without it the whole answer is the " +
      "value, cut to one short line. Only a tool that just reads, and that the user has already answered \"Always " +
      "allow\" for, is read live; any other keeps the saved value. At most 12 per Page.",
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
