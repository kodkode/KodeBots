import { useEffect, useMemo, useState } from "react";
import { api, type Item, type State } from "./api.ts";
import { stepLabel } from "./chat.tsx";
import { RUN_STATUS } from "./today.tsx";
import { Avatar, Loading, dollars } from "./ui.tsx";

/** One line of the record: a step a Bot took, an answer you gave, a sign-in, or a routine's run. */
type Entry = { id: string; bot_id: string; group_id: string; ts: number; kind: "tool" | "approval" | "secure_form" | "run"; data: any };
type Answer = { entries: Entry[]; more: boolean; until: number };
const KINDS = [["all", "Everything"], ["answers", "Approvals"], ["runs", "Routines"], ["steps", "Steps"]] as const;

const dayName = (ts: number) => {
  const d = new Date(ts), now = new Date(), y = new Date(now);
  y.setDate(now.getDate() - 1);
  return d.toDateString() === now.toDateString() ? "Today" : d.toDateString() === y.toDateString() ? "Yesterday"
    : d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
};
/** What happened, in a word or two, and whether it is worth a colour. */
const said = (e: Entry): [string, string] =>
  e.kind === "run" ? [RUN_STATUS[e.data.status] ?? e.data.status, e.data.status]
    : e.kind === "secure_form" ? (e.data.status === "filled" ? ["Signed in", "done"] : ["Sign-in closed", "skipped"])
    : [stepLabel(e as unknown as Item), e.kind === "tool" ? (e.data.status === "error" ? "error" : "") : e.data.status === "deny" ? "error" : e.data.status === "expired" || e.data.status === "stopped" ? "skipped" : "done"];
const about = (e: Entry) => String(e.kind === "run" ? e.data.name : e.kind === "secure_form" ? e.data.site : e.kind === "approval" ? e.data.title : e.data.summary ?? "").split("\n")[0];
const detail = (e: Entry) => String(e.kind === "run" ? e.data.summary : e.kind === "approval" ? (e.data.status === "auto" && e.data.reason ? e.data.reason : e.data.summary) : "").split("\n")[0];

/** Everything the Bots did, newest first, with every approval you gave or refused. A line opens the place in the chat. */
export function Record({ state, tick, openBot, openGroup, onError }: {
  state: State; tick: number; openBot: (id: string, itemId?: string) => void; openGroup: (id: string) => void; onError: (m: string) => void;
}) {
  const [kind, setKind] = useState<(typeof KINDS)[number][0]>("all");
  const [bot, setBot] = useState("");
  const [q, setQ] = useState("");
  const [data, setData] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);
  const url = (o: { until?: number; skip?: number } = {}) => "/api/record?" + new URLSearchParams({ kind, bot, q: q.trim(), ...(o.until ? { until: String(o.until), skip: String(o.skip) } : {}) });
  // Read again when a filter changes or something happens. While older lines are open it stays as it is: reading is not interrupted.
  const further = (data?.entries.length ?? 0) > 60;
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => api<Answer>("GET", url()).then((r) => { if (live) setData(r); }).catch((e) => onError(e.message)), q ? 250 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [kind, bot, q, further ? 0 : tick]); // eslint-disable-line
  const older = () => {
    if (!data || busy) return;
    const asked = url();
    setBusy(true);
    api<Answer>("GET", url({ until: data.until, skip: data.entries.length }))
      .then((r) => setData((cur) => (cur && asked === url() ? { ...r, entries: [...cur.entries, ...r.entries.filter((e) => !cur.entries.some((x) => x.id === e.id))] } : cur)))
      .catch((e) => onError(e.message)).finally(() => setBusy(false));
  };
  const days = useMemo(() => {
    const out: [string, Entry[]][] = [];
    for (const e of data?.entries ?? []) { const d = dayName(e.ts); if (out.at(-1)?.[0] !== d) out.push([d, []]); out.at(-1)![1].push(e); }
    return out;
  }, [data]);
  const filtered = kind !== "all" || !!bot || !!q.trim();

  return (
    <>
      {(filtered || !data || data.entries.length > 0) && <div className="record-bar">
        <div className="chips pick lib-filter" role="group" aria-label="Show">
          {KINDS.map(([id, name]) => <button key={id} aria-pressed={kind === id} className={"chip" + (kind === id ? " on" : "")} onClick={() => setKind(id)}>{name}</button>)}
        </div>
        <select value={bot} onChange={(e) => setBot(e.target.value)} aria-label="Bot">
          <option value="">All Bots</option>
          {state.bots.map((b) => <option key={b.id} value={b.id}>{b.name.trim()}</option>)}
        </select>
        <input type="search" dir="auto" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the record" aria-label="Search the record" />
      </div>}
      {!data && <Loading rows={6} />}
      {data && !data.entries.length && <p className="muted">{filtered ? "Nothing in the record matches." : "Nothing yet. What your Bots do, and what you allow or refuse, is listed here."}</p>}
      {days.map(([day, list]) => (
        <section className="today-section" key={day}>
          <h2>{day}</h2>
          <div className="today-list">
            {list.map((e) => {
              const b = state.bots.find((x) => x.id === e.bot_id), [word, tone] = said(e), more = detail(e), what = about(e);
              return (
                <button className="today-row record-row" key={e.id} onClick={() => (e.group_id ? openGroup(e.group_id) : openBot(e.bot_id, e.kind === "run" ? undefined : e.id))}>
                  {b ? <Avatar bot={b} size={24} /> : <span className="palette-dot" />}
                  <span className="today-text">
                    <span className="today-line">
                      <span className={"run-status " + tone}>{word}</span>
                      <strong dir="auto">{what}</strong>
                      <span className="today-time muted">{e.data.cost != null ? `${dollars(e.data.cost)} · ` : ""}{new Date(e.ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
                    </span>
                    {more && more !== what && <span className="muted clamp1" dir="auto">{more}</span>}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      ))}
      {data?.more && <button className="record-more" disabled={busy} onClick={older}>{busy ? "Loading…" : "Show earlier"}</button>}
      {data && !data.more && data.entries.length > 0 && !filtered && <p className="muted small record-end">That is everything. What a deleted Bot did went with it.</p>}
    </>
  );
}
