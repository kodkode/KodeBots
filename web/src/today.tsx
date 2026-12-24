import { useEffect, useRef, useState } from "react";
import { api, untilLoaded, type Bot, type Item, type State } from "./api.ts";
import { AppTile, Avatar, Icon, Loading, dollars } from "./ui.tsx";
import { ItemView } from "./chat.tsx";
import { Record as Records } from "./record.tsx";
import { Allowed } from "./allowed.tsx";
import { appTitle, signInPage } from "./connectors.tsx";

type Run = { ts: number; status: string; summary: string; cost: number | null; routine_id: string; name: string; bot_id: string };
type Reply = { id: string; bot_id: string; ts: number; unread: boolean; preview: string };
type PageRow = { id: string; bot_id: string; title: string; updated: number };
type Next = { id: string; name: string; bot_id: string; at: number; when: string };
type TodayData = { waiting: Item[]; runs: Run[]; next: Next[]; replies: Reply[]; pages: PageRow[]; spend: { today: number; cap: number } };

const clock = (ts: number) => {
  const d = new Date(ts), now = new Date();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return time;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  return d.toDateString() === y.toDateString() ? `Yesterday ${time}` : d.toLocaleDateString([], { month: "short", day: "numeric" });
};
export const RUN_STATUS: Record<string, string> = { done: "Done", error: "Failed", stopped: "Stopped", skipped: "Skipped" };

/** "9:00 AM", "Tomorrow 9:00 AM", "Friday 9:00 AM", then a date. */
const ahead = (ts: number) => {
  const d = new Date(ts), now = new Date(), t = new Date(now);
  t.setDate(now.getDate() + 1);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === now.toDateString() ? time : d.toDateString() === t.toDateString() ? `Tomorrow ${time}`
    : `${d.toLocaleDateString([], ts - now.getTime() < 6 * 86400_000 ? { weekday: "long" } : { month: "short", day: "numeric" })} ${time}`;
};

/** One place for the start of the day: what waits for your OK, what is running and what comes next, what ran without you in the last 24 hours,
 *  each Bot's latest reply, and the Pages written this week. Everything opens where it lives. */
export function Today({ state, tick, openBot, openGroup, openPage, onError }: {
  state: State; tick: number; openBot: (id: string, itemId?: string) => void; openGroup: (id: string) => void;
  openPage: (botId: string, pageId: string) => void; onError: (m: string) => void;
}) {
  const [data, setData] = useState<TodayData | null>(null);
  const [view, setView] = useState<"today" | "record" | "allowed">("today");
  const first = useRef(true);
  // Anything that changes what this shows (a card answered, a reply, a routine finishing) bumps `tick`;
  // a burst of them reloads once.
  useEffect(() => {
    let stop = () => {};
    const t = setTimeout(() => { stop = untilLoaded(() => api<TodayData>("GET", "/api/today").then(setData), (e) => onError(e.message)); }, first.current ? 0 : 400);
    first.current = false;
    return () => { clearTimeout(t); stop(); };
  }, [tick]); // eslint-disable-line
  const bot = (id: string) => state.bots.find((b) => b.id === id);
  const who = (b: Bot | undefined, ts: number, onClick: () => void) => (
    <button className="today-who" onClick={onClick}>{b && <Avatar bot={b} size={20} />}<span>{b?.name.trim() ?? "Deleted Bot"}</span><span className="muted">{clock(ts)}</span></button>
  );
  const [holding, setHolding] = useState(false);
  const hold = (on: boolean) => { setHolding(true); api("POST", "/api/hold", { on }).catch((e) => onError(e.message)).finally(() => setHolding(false)); };
  const now = new Date();
  const waiting = data?.waiting.filter((i) => bot(i.bot_id)) ?? [];
  const signIns = state.connectors.filter((c) => c.status.state === "needs-sign-in" && c.bots?.length !== 0); // one no Bot uses can wait
  const working = state.bots.filter((b) => b.running && !b.attention); // one that waits for you is listed above
  const share = data && data.spend.cap > 0 ? data.spend.today / data.spend.cap : 0;

  return (
    <main className="chat today">
      <header>
        <span className="spacer" />
        <span className="switch" role="group" aria-label="View">
          <button aria-pressed={view === "today"} onClick={() => setView("today")}>Today</button>
          <button aria-pressed={view === "record"} onClick={() => setView("record")} title="Everything your Bots did, and every approval">Record</button>
          <button aria-pressed={view === "allowed"} onClick={() => setView("allowed")} title="What your Bots may do without asking you">Allowed</button>
        </span>
        <span className="spacer right">
          {!state.held && state.bots.length > 0 && <button className="pill stop-all" aria-label="Stop everything" disabled={holding} onClick={() => hold(true)} title="Stops every Bot now and holds all routines until you resume"><Icon name="stop" size={14} /><span>Stop everything</span></button>}
        </span>
      </header>
      <div className="transcript">
        {view === "record" ? (
          <div className="column today-col">
            <div className="today-head"><h1>Record</h1><p className="muted">Everything your Bots did, and every approval you gave or refused.</p></div>
            <Records state={state} tick={tick} openBot={openBot} openGroup={openGroup} onError={onError} />
          </div>
        ) : view === "allowed" ? (
          <div className="column today-col">
            <div className="today-head"><h1>Allowed</h1><p className="muted">What your Bots may do without asking you, beyond their own files and notes.</p></div>
            <Allowed state={state} tick={tick} openBot={openBot} onError={onError} />
          </div>
        ) : <div className="column today-col">
          <div className="today-head">
            <h1>{now.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}</h1>
            {data && (
              <p className="muted">
                {waiting.length ? `${waiting.length} waiting for your OK` : "Nothing is waiting for your OK"}
                {` · ${data.runs.length} routine run${data.runs.length === 1 ? "" : "s"} in the last day`}
                {" · "}<span className={share >= 0.8 ? "warn" : ""}>{dollars(data.spend.today)} spent today{data.spend.cap > 0 ? ` of ${dollars(data.spend.cap)}` : ""}</span>
              </p>
            )}
          </div>
          {!data && <Loading rows={5} />}

          {waiting.length > 0 && (
            <section className="today-section">
              <h2>Needs your OK</h2>
              {waiting.map((i) => (
                <div className="today-card" key={i.id}>
                  {who(bot(i.bot_id), i.ts, () => (i.group_id ? openGroup(i.group_id) : openBot(i.bot_id)))}
                  <ItemView item={i} bot={bot(i.bot_id)!} onError={onError} openPages={() => {}} />
                </div>
              ))}
            </section>
          )}

          {!!state.held && (
            <div className="held" role="status">
              <span><strong>Everything is stopped</strong><span className="muted">Since {clock(state.held)}. No routine, watch or outside trigger starts until you resume. You can still write to a Bot.</span></span>
              <button className="primary" disabled={holding} onClick={() => hold(false)}>Resume</button>
            </div>
          )}

          {signIns.length > 0 && (
            <section className="today-section">
              <h2>Needs you to sign in</h2>
              <div className="today-list">
                {signIns.map((c) => {
                  const page = signInPage(c.status.authUrl), users = (c.bots ?? []).map((id) => bot(id)?.name.trim()).filter(Boolean);
                  return (
                    <div className="today-row still" key={c.id}>
                      <AppTile name={appTitle(c)} size={28} />
                      <span className="today-text"><strong>{appTitle(c)}</strong>
                        <span className="muted clamp2" dir="auto">{users.length ? `${users.join(", ")} cannot use it until you do.` : "It cannot be used until you do."}{!page && " Sign in on the Mac KodeBots runs on."}</span></span>
                      {page && <a className="button small-button" href={page} target="_blank" rel="noreferrer" aria-label={`Sign in to ${appTitle(c)}`}>Sign in</a>}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {working.length > 0 && (
            <section className="today-section">
              <h2>Working now</h2>
              <div className="today-list">
                {working.map((b) => (
                  <button className="today-row" key={b.id} onClick={() => openBot(b.id)}>
                    <Avatar bot={b} size={28} />
                    <span className="today-text">
                      <span className="today-line"><strong dir="auto">{b.name.trim()}</strong><span className="now-dot" />
                        {b.queued > 0 && <span className="today-time muted">{b.queued} waiting</span>}</span>
                      <span className="muted clamp2" dir="auto">{b.preview || "Working"}</span>
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {data && data.next.length > 0 && (
            <section className="today-section">
              <h2>{state.held ? "Coming up, once you resume" : "Coming up"}</h2>
              <div className="today-list">
                {data.next.filter((r) => bot(r.bot_id)).map((r) => {
                  const b = bot(r.bot_id)!;
                  return (
                    <button className="today-row" key={r.id} onClick={() => openBot(r.bot_id)}>
                      <Avatar bot={b} size={28} />
                      <span className="today-text">
                        <span className="today-line"><strong dir="auto">{r.name}</strong><span className="muted">· {b.name.trim()}</span><span className="today-time muted">{ahead(r.at)}</span></span>
                        <span className="muted clamp1">{r.when.charAt(0).toUpperCase() + r.when.slice(1)}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {data && data.runs.length > 0 && (
            <section className="today-section">
              <h2>Routines, last 24 hours</h2>
              <div className="today-list">
                {data.runs.map((r) => {
                  const b = bot(r.bot_id);
                  return (
                    <button className="today-row" key={r.routine_id + r.ts} onClick={() => openBot(r.bot_id)}>
                      {b ? <Avatar bot={b} size={28} /> : <span className="palette-dot" />}
                      <span className="today-text">
                        <span className="today-line">
                          <strong dir="auto">{r.name}</strong><span className="muted">· {b?.name.trim() ?? "Deleted Bot"}</span>
                          <span className={"run-status " + r.status}>{RUN_STATUS[r.status] ?? r.status}</span>
                          <span className="today-time muted">{r.cost != null ? `${dollars(r.cost)} · ` : ""}{clock(r.ts)}</span>
                        </span>
                        {r.summary && <span className="muted clamp2" dir="auto">{r.summary}</span>}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {data && data.replies.length > 0 && (
            <section className="today-section">
              <h2>Latest replies</h2>
              <div className="today-list">
                {data.replies.filter((r) => bot(r.bot_id)).map((r) => {
                  const b = bot(r.bot_id)!;
                  return (
                    <button className="today-row" key={r.id} onClick={() => openBot(r.bot_id, r.id)}>
                      <Avatar bot={b} size={28} />
                      <span className="today-text">
                        <span className="today-line">
                          <strong dir="auto">{b.name.trim()}</strong>
                          {r.unread && <span className="dot unread" title="Unread" />}
                          <span className="today-time muted">{clock(r.ts)}</span>
                        </span>
                        <span className="muted clamp2" dir="auto">{r.preview}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {data && data.pages.length > 0 && (
            <section className="today-section">
              <h2>Pages this week</h2>
              <div className="today-list">
                {data.pages.filter((p) => bot(p.bot_id)).map((p) => {
                  const b = bot(p.bot_id)!;
                  return (
                    <button className="today-row" key={p.id} onClick={() => openPage(p.bot_id, p.id)}>
                      <span className="today-page"><Icon name="file" size={16} /></span>
                      <span className="today-text">
                        <span className="today-line"><strong dir="auto">{p.title}</strong><span className="muted">· {b.name.trim()}</span><span className="today-time muted">{clock(p.updated)}</span></span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {data && !waiting.length && !signIns.length && !working.length && !data.next.length && !data.runs.length && !data.replies.length && !data.pages.length && (
            <p className="muted">{state.bots.length ? "A quiet day so far: no routine has run and no Bot has replied in the last 24 hours."
              : "Once you have a Bot, this shows what waits for your OK, what is running and what comes next. Create one with the + at the top left."}</p>
          )}
        </div>}
      </div>
    </main>
  );
}
