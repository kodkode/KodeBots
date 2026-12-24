// Re-runnable check of how messages wait their turn, how routines are scheduled and what a fresh run keeps apart.
// Run against a development copy, like security-check.ts:
//   BOTCLAW_DATA=/some/scratch/dir PORT=8790 node scripts/behaviour-check.ts
// "--restart-before" leaves a Bot busy with two messages waiting; restart the copy, then "--restart-after" checks them.
import { AsyncLocalStorage } from "node:async_hooks";
import { all, get, run } from "../server/db.ts";
import { PHONE_EVENTS } from "../server/phone-policy.ts";
import { DAYS, describeSchedule, nextRun, scheduleSchema, type Schedule } from "../server/schedule.ts";

const PORT = Number(process.env.PORT ?? 8790);
const origin = `http://localhost:${PORT}`;
let failed = 0;
const printTo = new AsyncLocalStorage<string[]>();
const check = (name: string, ok: boolean, detail: unknown = "") => {
  if (!ok) failed++;
  const line = `${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  <- " + (typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 400)}`;
  const lines = printTo.getStore();
  if (lines) lines.push(line); else console.log(line);
};
const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(origin + path, { method, headers: { origin, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => ({})) as any };
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => Promise<boolean>, ms = 15_000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(120)) if (await ok()) return true; return false; };
const mk = async (name: string) => (await call("POST", "/api/bots", { name, provider_id: "mock", model: "mock", auto_review: false })).json.id as string;
const detail = async (id: string) => (await call("GET", `/api/bots/${id}`)).json;
const items = async (id: string) => (await detail(id)).items as any[];
const say = (id: string, text: string) => call("POST", `/api/bots/${id}/messages`, { text });
const idle = (id: string) => until(async () => !(await detail(id)).bot.running);
const mine = async (id: string) => (await items(id)).filter((i) => i.kind === "user").map((i) => i.data.text + (i.data.waiting ? " (waiting)" : "") + (i.data.unsent ? " (unsent)" : ""));
/** An approval card keeps a Bot busy for as long as nobody answers it. */
const busy = async (id: string, cmd = "run echo hi > busy.txt") => { await say(id, cmd); return until(async () => (await items(id)).some((i) => i.kind === "approval" && i.data.status === "pending")); };
const allow = async (id: string) => { const p = (await items(id)).find((i) => i.kind === "approval" && i.data.status === "pending"); if (p) await call("POST", `/api/approvals/${p.id}`, { decision: "once" }); };
const NAME = "Behaviour check restart";

if (process.argv.includes("--restart-before")) {
  const a = await mk(NAME);
  await busy(a); await say(a, "run echo first waiting"); await say(a, "old one");
  const old = (await items(a)).find((i) => i.data.text === "old one");
  run("UPDATE items SET ts = ? WHERE id = ?", Date.now() - 2 * 3600_000, old.id);
  console.log(await mine(a));
  process.exit(0);
}
if (process.argv.includes("--restart-after")) {
  const a = all<{ id: string }>("SELECT id FROM bots WHERE name = ?", NAME)[0]!.id;
  await until(async () => (await mine(a)).every((t) => !t.includes("(waiting)")));
  const m = await mine(a), list = await items(a);
  check("a message waiting at a restart is sent after it, and one from hours ago is marked not sent", m.includes("run echo first waiting") && m.includes("old one (unsent)"), m);
  check("the resent message really ran", list.some((i) => i.kind === "approval" && i.data.status === "pending" && /first waiting/.test(i.data.summary)), list.slice(-4));
  check("no step is left looking as if it still runs", !list.some((i) => i.kind === "tool" && i.data.status === "running"));
  await call("DELETE", `/api/bots/${a}`);
  process.exit(failed ? 1 : 0);
}

console.log("-- schedules");
{
  const zone = "Asia/Jerusalem", at = (t: string) => Date.parse(t), iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());
  const work = ["sun", "mon", "tue", "wed", "thu"] as (typeof DAYS)[number][];
  const next = (s: Schedule, from: string) => iso(nextRun(s, at(from), zone));
  check("chosen days skip the others", next({ type: "daily", time: "08:00", days: work }, "2026-12-24T12:00:00Z") === "2026-12-27T06:00:00.000Z");
  check("one day a week, asked on that day after its time, is a week later", next({ type: "daily", time: "08:00", days: ["wed"] }, "2026-12-23T12:00:00Z") === "2026-12-30T06:00:00.000Z");
  check("the clock change does not move the hour", next({ type: "daily", time: "08:00" }, "2027-03-25T12:00:00Z") === "2027-03-26T05:00:00.000Z" && next({ type: "daily", time: "08:00" }, "2027-10-30T12:00:00Z") === "2027-10-31T06:00:00.000Z");
  check("once is once", next({ type: "once", date: "2026-12-25", time: "09:00" }, "2026-12-23T12:00:00Z") === "2026-12-25T07:00:00.000Z" && next({ type: "once", date: "2026-12-23", time: "09:00" }, "2026-12-23T12:00:00Z") === null);
  check("a day that does not exist is refused", !scheduleSchema.safeParse({ type: "once", date: "2026-02-30", time: "09:00" }).success);
  check("days are described by their ends or by name", describeSchedule({ type: "daily", time: "08:00", days: work }) === "Sunday to Thursday at 08:00" && describeSchedule({ type: "daily", time: "08:00", days: ["fri", "sun"] }) === "every Sunday and Friday at 08:00" && describeSchedule({ type: "daily", time: "08:00", days: [...DAYS] }) === "every day at 08:00");
}

const conv = (id: string) => get<{ id: string }>("SELECT id FROM conversations WHERE bot_id = ? AND group_id = '' ORDER BY created DESC, rowid DESC LIMIT 1", id)!.id;
const history = (id: string) => all<{ raw: string }>("SELECT raw FROM history WHERE conv_id = ? ORDER BY seq", id).map((r) => r.raw);
const routine = async (bot: string, id: string) => (await detail(bot)).routines.find((r: any) => r.id === id);
const daily = { type: "daily", time: "03:00" };

/** Each part has a Bot of its own, so they run side by side; what one finds is printed together. */
const parts: Record<string, (a: string) => Promise<void>> = {
  "messages sent while a Bot works": async (a) => {
    await busy(a);
    await say(a, "remember first"); await say(a, "remember second");
    check("they are in the chat at once, marked as waiting", JSON.stringify((await mine(a)).slice(1)) === JSON.stringify(["remember first (waiting)", "remember second (waiting)"]), await mine(a));
    await allow(a); await idle(a);
    let list = await items(a);
    const pos = (t: string) => list.findIndex((i) => i.data.text === t);
    check("each then runs in turn, after what came before it", !(await mine(a)).some((t) => t.includes("(")) && list.slice(0, pos("remember first")).some((i) => i.kind === "assistant") && list.slice(pos("remember first"), pos("remember second")).some((i) => i.kind === "assistant") && list[list.length - 1].kind === "assistant", await mine(a));
    check("each is there once, with its conversation", list.filter((i) => i.data.text === "remember first").length === 1 && !!list[pos("remember first")].conv_id);
    await busy(a); await say(a, "remember third"); await say(a, "remember fourth");
    const third = (await items(a)).find((i) => i.data.text === "remember third"), fourth = (await items(a)).find((i) => i.data.text === "remember fourth");
    check("one that waits can be removed", (await call("DELETE", `/api/items/${third.id}`)).status === 200 && !(await mine(a)).some((t) => t.startsWith("remember third")) && (await detail(a)).bot.queued === 1);
    await call("POST", `/api/bots/${a}/stop`); await idle(a);
    check("Stop keeps the others, marked as not sent", (await mine(a)).includes("remember fourth (unsent)"), await mine(a));
    check("one that was not sent can be sent", (await call("POST", `/api/items/${fourth.id}/send`)).status === 200);
    await idle(a);
    list = await items(a);
    check("and is then answered", (await mine(a)).includes("remember fourth") && list[list.length - 1].kind === "assistant", await mine(a));
    check("a message the Bot has read can be neither sent again nor removed", (await call("POST", `/api/items/${fourth.id}/send`)).status === 409 && (await call("DELETE", `/api/items/${fourth.id}`)).status === 409);
    const reply = list.find((i) => i.kind === "assistant");
    check("nor can anything else in the chat", (await call("DELETE", `/api/items/${reply.id}`)).status === 409);
  },
  "a run that failed or was stopped": async (a) => {
    const last = async () => { const l = await items(a); return l[l.length - 1]; };
    const asked = async () => history(conv(a)).filter((h) => h.includes('"role":"user"')).length;
    await say(a, `fail once ${a}`); await idle(a);
    const err = await last();
    check("an error can be tried again", err.kind === "error" && err.data.again === "resume", err);
    check("trying again is taken", (await call("POST", `/api/items/${err.id}/again`)).status === 200);
    await idle(a);
    const p = (await items(a)).find((i) => i.kind === "approval" && i.data.status === "pending");
    if (p) { await allow(a); await idle(a); }
    check("the error goes, and your message is there once and told once", !(await items(a)).some((i) => i.id === err.id) && (await mine(a)).length === 1 && (await asked()) === 1, { mine: await mine(a), asked: await asked() });
    check("the same error cannot be tried twice", (await call("POST", `/api/items/${err.id}/again`)).status === 409);
    await say(a, `flaky ${a}`); await idle(a);
    const saved = async () => (await items(a)).filter((i) => i.kind === "tool" && i.data.tool === "remember").length;
    const before = await saved();
    await call("POST", `/api/items/${(await last()).id}/again`); await idle(a);
    check("a step that was finished is not done again", before === 1 && (await saved()) === 1 && (await last()).kind === "assistant", { before, now: await saved() });
    await say(a, `fail once later ${a}`); await idle(a);
    const old = await last();
    await say(a, "remember something else"); await idle(a);
    check("once the chat has moved on there is nothing to pick up", (await call("POST", `/api/items/${old.id}/again`)).status === 409);
    await busy(a); await call("POST", `/api/bots/${a}/stop`); await idle(a);
    const stop = await last();
    check("a stopped run can be continued", stop.data.text === "Stopped." && stop.data.again === "resume" && (await call("POST", `/api/items/${stop.id}/again`)).status === 200, stop);
    await idle(a);
    check("and then ends with an answer", (await last()).kind === "assistant", await last());
  },
  "a waiting message sent now": async (a) => {
    await busy(a);
    await say(a, "remember later"); await say(a, "remember now");
    const m = (await items(a)).find((i) => i.data.text === "remember now");
    check("it is taken", (await call("POST", `/api/items/${m.id}/now`)).status === 200 && (await detail(a)).bot.queued === 2);
    await allow(a); await idle(a);
    const l = await items(a), pos = (t: string) => l.findIndex((i) => i.data.text === t);
    check("it joins the work going on, ahead of the one before it", pos("remember now") < pos("remember later") && !(await mine(a)).some((t) => t.includes("(")), await mine(a));
    const between = l.slice(l.findIndex((i) => i.kind === "tool" && i.data.tool === "shell"), pos("remember now"));
    check("between two steps, not after the answer", !between.some((i) => i.kind === "assistant" && /Done/.test(i.data.text)), between.map((i) => i.kind));
    check("the Bot is told it came while it worked", history(conv(a)).some((h) => h.includes("while you were working") && h.includes("remember now")));
    check("a message already read cannot be sent now", (await call("POST", `/api/items/${m.id}/now`)).status === 409);
  },
  "a group turn that never came": async (a) => {
    const b = await mk("Behaviour check 2"), g = (await call("POST", "/api/groups", { name: "Behaviour check", botIds: [a, b] })).json.id;
    try {
    await busy(a);
    const seen = () => get<{ last_seen: number }>("SELECT last_seen FROM group_members WHERE group_id = ? AND bot_id = ?", g, a)!.last_seen;
    const before = seen(); await wait(30);
    await call("POST", `/api/groups/${g}/messages`, { text: "@Behaviour-check-group hello" });
    await call("POST", `/api/bots/${a}/stop`); await idle(a);
    check("the Bot is shown those lines next time", seen() === before, { before, after: seen() });
    } finally { await call("DELETE", `/api/groups/${g}`); await call("DELETE", `/api/bots/${b}`); }
  },
  "the date": async (a) => {
    await say(a, "remember blue"); await idle(a);
    check("every message to the model opens with it", history(conv(a)).filter((h) => h.includes('"role":"user"')).every((h) => /"text":"\[Now: \w+ \d+ \w+ \d{4}, \d\d:\d\d \([\w/]+\)\]/.test(h)), history(conv(a))[0]);
    check("and the chat does not show it", !(await mine(a)).some((t) => t.includes("[Now")));
  },
  "a routine that starts fresh": async (a) => {
    await say(a, "remember blue"); await idle(a);
    const kept = conv(a), size = history(kept).length;
    const fresh = (await call("POST", `/api/bots/${a}/routines`, { name: "Fresh one", prompt: "remember green", schedule: daily, fresh: true })).json.id;
    const plain = (await call("POST", `/api/bots/${a}/routines`, { name: "Plain one", prompt: "remember red", schedule: daily })).json.id;
    check("the setting is kept, and off unless asked for", !!(await routine(a, fresh)).fresh && !(await routine(a, plain)).fresh);
    await call("POST", `/api/routines/${fresh}/run`); await wait(150); await idle(a);
    await call("POST", `/api/routines/${fresh}/run`); await wait(150); await idle(a);
    check("its run leaves the chat's conversation alone", conv(a) === kept && history(kept).length === size, { same: conv(a) === kept, size, now: history(kept).length });
    check("its messages are in the chat all the same", (await items(a)).filter((i) => i.kind === "user" && i.data.routineName === "Fresh one").length === 2);
    check("nothing of its own conversation is left behind", !get("SELECT 1 FROM conversations WHERE bot_id = ? AND group_id = 'fresh'", a));
    const notes = all<{ id: string; text: string }>("SELECT id, text FROM inbox WHERE bot_id = ?", a);
    check("one note tells the chat what it reported last", notes.length === 1 && /Fresh one/.test(notes[0].text) && /ran without errors/.test(notes[0].text), notes);
    await say(a, "run echo x"); await until(async () => (await items(a)).some((i) => i.kind === "approval" && i.data.status === "pending")); await allow(a); await idle(a);
    check("and the next message carries that note", history(kept).slice(size).join("").includes("Fresh one") && !all("SELECT 1 FROM inbox WHERE bot_id = ?", a).length);
    const grown = history(kept).length;
    await call("POST", `/api/routines/${plain}/run`); await wait(150); await idle(a);
    check("a routine without the setting continues the chat, as before", history(kept).length > grown);
  },
  "a question asked in a fresh run": async (a) => {
    const asks = (await call("POST", `/api/bots/${a}/routines`, { name: "Asker", prompt: "ask Send the invoice to Dana?", schedule: daily, fresh: true })).json.id;
    await call("POST", `/api/routines/${asks}/run`); await wait(150); await idle(a);
    const q = (await items(a)).find((i) => i.kind === "question" && i.data.status === "pending");
    await call("POST", `/api/questions/${q.id}`, { answer: "remember to review it first" }); await wait(150); await idle(a);
    check("its answer reaches the chat together with the question", history(conv(a)).join("").includes("Send the invoice to Dana?\\\"]"), history(conv(a)).slice(-3));
  },
  "one-time routines": async (a) => {
    const day = (n: number) => { const d = new Date(Date.now() + n * 86400_000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
    const once = (date: string) => ({ type: "once", date, time: "09:00" });
    const past = await call("POST", `/api/bots/${a}/routines`, { name: "Past", prompt: "remember x", schedule: once(day(-2)) });
    check("a date already past is refused in plain words", past.status === 400 && /already passed/.test(past.json.error ?? ""), past);
    const one = (await call("POST", `/api/bots/${a}/routines`, { name: "One time", prompt: "remember once", schedule: once(day(2)) })).json.id;
    await call("POST", `/api/routines/${one}/run`); await wait(150); await idle(a);
    let r = await routine(a, one);
    check("a test run does not use it up", !!r.enabled && r.next_run > Date.now(), r);
    // As if its moment had come: the scheduler looks twice a minute.
    run("UPDATE routines SET schedule = ?, next_run = ? WHERE id = ?", JSON.stringify(once(day(-1))), Date.now() - 1000, one);
    const ran = (await routine(a, one)).last_run;
    await until(async () => (await routine(a, one)).last_run > ran, 40_000); await idle(a);
    r = await routine(a, one);
    check("once its time comes it runs and is finished", !r.enabled && r.next_run === null && r.finished === true, r);
    check("a finished one cannot be switched on as it is", (await call("PATCH", `/api/routines/${one}`, { enabled: true })).status === 400);
    check("it can be renamed and stays finished", (await call("PATCH", `/api/routines/${one}`, { name: "Renamed", schedule: once(day(-1)) })).status === 200 && (await routine(a, one)).finished === true);
    await call("PATCH", `/api/routines/${one}`, { schedule: once(day(3)) });
    r = await routine(a, one);
    check("a new date switches it on again", !!r.enabled && r.next_run > Date.now() && r.finished === false, r);
    await call("POST", `/api/bots/${a}/routines`, { name: "Fresh one", prompt: "remember z", schedule: daily, fresh: true });
    const template = (await call("GET", `/api/bots/${a}/template`)).json;
    check("a template leaves one-time routines out and keeps the fresh setting", !template.routines.some((x: any) => x.name === "Renamed") && template.routines.find((x: any) => x.name === "Fresh one")?.fresh === true, template.routines);
  },
  "read marks": async (a) => {
    check("a phone's stream carries them", PHONE_EVENTS.has("read") && PHONE_EVENTS.has("removed"));
    const gone = new AbortController();
    const res = await fetch(`${origin}/api/events`, { signal: gone.signal });
    let heard = "";
    void (async () => { for await (const part of res.body!) heard += new TextDecoder().decode(part as Uint8Array); })().catch(() => {});
    for (const what of ["unread", "read"]) {
      heard = "";
      await call("POST", `/api/bots/${a}/${what}`, {});
      check(`marking a chat ${what} tells every open app`, await until(async () => /"type":"read"/.test(heard), 3000), heard);
      check(`and the chat is ${what}`, (await detail(a)).bot.unread === (what === "unread"));
    }
    gone.abort();
  },
  "a Bot scheduling for itself": async (a) => {
    await busy(a, `use create_routine {"name":"Sunday to Thursday","prompt":"tidy up","schedule":{"type":"daily","time":"08:00","days":["sun","mon","tue","wed","thu"]},"fresh":true}`);
    const card = (await items(a)).find((i) => i.kind === "approval" && i.data.status === "pending");
    check("the card says which days, and that it starts fresh", /Sunday to Thursday at 08:00/.test(card?.data.summary) && /starts fresh/.test(card?.data.summary), card?.data);
    await allow(a); await idle(a);
    const made = (await detail(a)).routines.find((x: any) => x.name === "Sunday to Thursday");
    check("and that is what is saved", made?.schedule.days.length === 5 && !!made.fresh, made);
  },
};
await Promise.all(Object.entries(parts).map(async ([title, part], n) => {
  const lines: string[] = [];
  const a = await mk(title === "a group turn that never came" ? "Behaviour check group" : `Behaviour check ${n + 10}`);
  try { await printTo.run(lines, () => part(a)); }
  catch (e) { failed++; lines.push(`FAIL  ${title} stopped: ${e instanceof Error ? e.stack : e}`); }
  finally { await call("DELETE", `/api/bots/${a}`); }
  console.log([`-- ${title}`, ...lines].join("\n"));
}));
console.log(failed ? `\n${failed} FAILED` : "\nAll passed");
process.exit(failed ? 1 : 0);
