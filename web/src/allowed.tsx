import { useEffect, useState } from "react";
import { api, untilLoaded, type State } from "./api.ts";
import { RuleWords } from "./panels.tsx";
import { Avatar, Loading } from "./ui.tsx";

type Rule = { id: string; bot_id: string; kind: string; pattern: string; ts: number };

const since = (ts: number) => {
  const d = new Date(ts), now = new Date();
  return d.toDateString() === now.toDateString() ? "today" : d.toLocaleDateString([], { month: "short", day: "numeric", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
};

/** Everything the Bots may do without asking you, Bot by Bot, and one press to take each back. The same list as under
 *  a Bot's Details, for all of them at once: "Always allow" is chosen in passing, and is easy to lose track of. */
export function Allowed({ state, tick, openBot, onError }: { state: State; tick: number; openBot: (id: string) => void; onError: (m: string) => void }) {
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [busy, setBusy] = useState("");
  const read = () => api<{ rules: Rule[] }>("GET", "/api/rules").then((r) => setRules(r.rules));
  useEffect(() => untilLoaded(read, (e) => onError(e.message)), [tick, state.bots]); // eslint-disable-line
  const change = (id: string, p: Promise<unknown>) => { setBusy(id); p.then(read).catch((e) => onError(e.message)).finally(() => setBusy("")); };
  if (!rules) return <Loading rows={5} />;
  const bots = state.bots.map((b) => ({ b, own: rules.filter((r) => r.bot_id === b.id) })).filter((x) => x.own.length || x.b.auto_review);
  if (!bots.length) return <p className="muted">Nothing. Every command, website and app asks you first. When you choose “Always allow” on a card, it is listed here, and you can take it back.</p>;
  return (
    <>
      {bots.map(({ b, own }) => (
        <section className="today-section" key={b.id}>
          <h2 className="allowed-who"><button className="today-who" onClick={() => openBot(b.id)}><Avatar bot={b} size={20} /><span dir="auto">{b.name.trim()}</span></button></h2>
          <div className="today-list allowed">
            {!!b.auto_review && (
              <div className="line">
                <span>Auto Review <span className="muted">lets low-risk actions through after a check</span></span>
                <button className="link" disabled={!!busy} onClick={() => change(b.id, api("PATCH", `/api/bots/${b.id}`, { auto_review: false }))} aria-label={`Turn off Auto Review for ${b.name.trim()}`}>Turn off</button>
              </div>
            )}
            {own.map((r) => (
              <div className="line" key={r.id}>
                <span><RuleWords rule={r} state={state} />{r.ts > 0 && <span className="muted small"> since {since(r.ts)}</span>}</span>
                <button className="link" disabled={!!busy} onClick={() => change(r.id, api("DELETE", `/api/rules/${r.id}`))}>Remove</button>
              </div>
            ))}
          </div>
        </section>
      ))}
      <p className="muted small record-end">What you remove asks again from its next use.</p>
    </>
  );
}
