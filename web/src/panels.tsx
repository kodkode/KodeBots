import { useEffect, useRef, useState } from "react";
import { api, upload, type Bot, type Detail, type Routine, type State } from "./api.ts";
import { Avatar, COLORS, Icon, Md, SHAPES, Toggle } from "./ui.tsx";

export type PanelTab = "computer" | "pages" | "details";
type Common = { bot: Bot; detail: Detail; state: State; refresh: () => Promise<void>; onError: (m: string) => void };

export function RightPanel({ tab, setTab, tick, ...p }: Common & { tab: PanelTab; setTab: (t: PanelTab | null) => void; tick: number }) {
  return (
    <aside className="panel">
      <div className="tabs">
        {(["computer", "pages", "details"] as const).map((t) => (
          <button key={t} className={tab === t ? "active" : ""} onClick={() => setTab(t)}>{t === "computer" ? "Computer" : t === "pages" ? "Pages" : "Details"}</button>
        ))}
        <button className="round quiet close" onClick={() => setTab(null)} aria-label="Close panel"><Icon name="x" /></button>
      </div>
      {tab === "computer" ? <ComputerTab {...p} tick={tick} /> : tab === "pages" ? <PagesTab key={p.bot.id} {...p} /> : <DetailsTab key={p.bot.id} {...p} />}
    </aside>
  );
}

// ---------------------------------------------------------------- Computer

function ComputerTab({ bot, detail, state, refresh, onError, tick }: Common & { tick: number }) {
  const [busy, setBusy] = useState(false);
  const [path, setPath] = useState(".");
  const [data, setData] = useState<any>(null);
  const status = detail.browser;
  const anyRunning = state.bots.some((b) => b.running);
  useEffect(() => {
    api("GET", `/api/files?path=${encodeURIComponent(path)}`).then(setData).catch(() => { if (path !== ".") setPath("."); });
  }, [path, tick]);
  const mode = (headed: boolean) => {
    setBusy(true);
    api("POST", "/api/browser/mode", { headed }).then(refresh).catch((e) => onError(e.message)).finally(() => setBusy(false));
  };
  const parts = path === "." ? [] : path.split("/");

  return (
    <div className="panel-body">
      <section>
        <div className="row between">
          <h3>Browser</h3>
          {status.headed && <span className="pill warn">You're in control</span>}
        </div>
        {!bot.browser ? (
          <p className="muted small">The browser is off for {bot.name.trim()}. Turn it on under Details.</p>
        ) : status.headed ? (
          <>
            <p className="small">The Bots' browser is open as a Chrome window on your Mac. Sign in or do the step only you can do, then hand it back.</p>
            <div><button className="primary" disabled={busy || anyRunning} onClick={() => mode(false)}>I'm done</button></div>
          </>
        ) : (
          <>
            <p className="muted small clamp">{status.open && status.url !== "about:blank" ? status.url : "No page open yet."}</p>
            {status.hasShot && <img className="shot" alt={`What ${bot.name.trim()}'s browser shows`} src={`/api/bots/${bot.id}/browser/shot?t=${tick}`} />}
            <div className="row">
              <button disabled={busy || anyRunning} onClick={() => mode(true)}>Take control</button>
              <span className="muted small">{anyRunning ? "Available when no Bot is working." : "Opens the browser as a window so you can sign in."}</span>
            </div>
          </>
        )}
      </section>
      <section>
        <h3>Files</h3>
        <p className="muted small">The workspace all your Bots share. Shell commands are sandboxed to it; network is {bot.network ? "on" : "off"} for {bot.name.trim()}.</p>
        <div className="crumbs">
          <button className="link" onClick={() => setPath(".")}>workspace</button>
          {parts.map((p, i) => <span key={i}> / <button className="link" onClick={() => setPath(parts.slice(0, i + 1).join("/"))}>{p}</button></span>)}
        </div>
        {data?.dir && (
          <div className="files">
            {data.entries.length === 0 && <p className="muted small">Empty.</p>}
            {data.entries.map((e: any) => (
              <button key={e.name} className="file" onClick={() => setPath(path === "." ? e.name : `${path}/${e.name}`)}>
                <span>{e.name}{e.dir ? "/" : ""}</span>
                {!e.dir && <span className="muted">{e.size < 1024 ? `${e.size} B` : `${(e.size / 1024).toFixed(1)} KB`}</span>}
              </button>
            ))}
          </div>
        )}
        {data && !data.dir && (data.binary ? <p className="muted small">Binary file, {data.size} bytes.</p>
          : <><pre className="filebody">{data.content}</pre>{data.truncated && <p className="muted small">Showing the first 100 KB.</p>}</>)}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- Pages

function PagesTab({ bot, detail, refresh, onError }: Common) {
  const [open, setOpen] = useState<any>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ title: "", content: "" });
  const load = (id: string) => api("GET", `/api/pages/${id}`).then((p) => { setOpen(p); setEditing(false); }).catch((e) => onError(e.message));
  // A Bot may rewrite the open Page while it is on screen: follow it unless the user is editing.
  const updated = detail.pages.find((p) => p.id === open?.id)?.updated;
  useEffect(() => { if (open && updated && updated !== open.updated && !editing) void load(open.id); }, [updated]); // eslint-disable-line

  if (!open) {
    return (
      <div className="panel-body">
        <p className="muted small">Pages are documents {bot.name.trim()} writes for you: reports, plans, trackers. You can edit them, and the Bot reads your edits before updating.</p>
        {detail.pages.length === 0 && <p className="muted small">None yet. Ask {bot.name.trim()} to write its result up as a Page.</p>}
        <div className="files">
          {detail.pages.map((p) => (
            <button key={p.id} className="file page" onClick={() => load(p.id)}>
              <span><Icon name="file" size={14} /> {p.title}</span><span className="muted">{new Date(p.updated).toLocaleDateString([], { month: "short", day: "numeric" })}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="panel-body">
      <div className="row between">
        <button className="link" onClick={() => setOpen(null)}>← All Pages</button>
        <span className="row">
          {editing ? (
            <>
              <button onClick={() => setEditing(false)}>Cancel</button>
              <button className="primary" onClick={() => api("PUT", `/api/pages/${open.id}`, draft).then(() => load(open.id)).then(refresh).catch((e) => onError(e.message))}>Save</button>
            </>
          ) : (
            <>
              <button onClick={() => { setDraft({ title: open.title, content: open.content }); setEditing(true); }}>Edit</button>
              <button onClick={() => { if (confirm(`Delete the Page "${open.title}"?`)) void api("DELETE", `/api/pages/${open.id}`).then(() => setOpen(null)).then(refresh); }}>Delete</button>
            </>
          )}
        </span>
      </div>
      {editing ? (
        <div className="form">
          <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} aria-label="Page title" />
          <textarea className="page-edit" value={draft.content} onChange={(e) => setDraft({ ...draft, content: e.target.value })} aria-label="Page content (Markdown)" />
        </div>
      ) : (
        <article className="page-view">{!/^\s*# /.test(open.content) && <h1>{open.title}</h1>}<Md>{open.content}</Md></article>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Details

export type BotValues = { name: string; job: string; provider_id: string; model: string; effort: string; network: boolean; browser: boolean };

// `initial` is an existing Bot being edited (Save stays off until something changes).
// `start` only pre-fills a new Bot, for example from a template.
export function BotForm({ state, initial, start, submitLabel, onSubmit, onCancel }: {
  state: State; initial?: BotValues; start?: BotValues; submitLabel: string; onSubmit: (v: BotValues) => Promise<void>; onCancel?: () => void;
}) {
  const [v, setV] = useState<BotValues>(initial ?? start ?? { name: "", job: "", provider_id: "anthropic", model: state.claudeModels[0], effort: "medium", network: false, browser: false });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  // A template or a save from outside replaces the starting values.
  const key = JSON.stringify(initial ?? null);
  const seen = useRef(key);
  if (seen.current !== key) { seen.current = key; if (initial) setV(initial); }
  const provider = state.providers.find((p) => p.id === v.provider_id);
  const set = (patch: Partial<BotValues>) => setV((cur) => ({ ...cur, ...patch }));
  const dirty = !initial || JSON.stringify(initial) !== JSON.stringify(v);

  return (
    <form className="form" onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true); setErr("");
      try { await onSubmit(v); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
    }}>
      <label>Name<input value={v.name} onChange={(e) => set({ name: e.target.value })} placeholder="Chief of Staff" required /></label>
      <label>Job
        <textarea rows={4} value={v.job} onChange={(e) => set({ job: e.target.value })} placeholder="One job: what this Bot is responsible for, where it should look, and what it must ask before doing." />
      </label>
      <div className="two">
        <label>Provider
          <select value={v.provider_id} onChange={(e) => {
            const p = state.providers.find((x) => x.id === e.target.value)!;
            set({ provider_id: p.id, model: p.kind === "anthropic" ? state.claudeModels[0] : p.kind === "mock" ? "mock" : "" });
          }}>{state.providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        </label>
        <label>Model
          {provider?.kind === "anthropic" ? (
            <select value={v.model} onChange={(e) => set({ model: e.target.value })}>{[...new Set([...state.claudeModels, v.model])].map((m) => <option key={m}>{m}</option>)}</select>
          ) : (
            <input value={v.model} onChange={(e) => set({ model: e.target.value })} required disabled={provider?.kind === "mock"} placeholder="Model name as the provider lists it" />
          )}
        </label>
      </div>
      {provider?.kind === "anthropic" && (
        <label>Effort<select value={v.effort} onChange={(e) => set({ effort: e.target.value })}>{["low", "medium", "high", "xhigh", "max"].map((x) => <option key={x}>{x}</option>)}</select></label>
      )}
      {provider && provider.kind !== "mock" && !provider.hasKey && provider.id !== "ollama" && <p className="note">No API key saved for {provider.name}. Add one under Settings → Models &amp; keys.</p>}
      <Toggle checked={v.browser} onChange={(browser) => set({ browser })} label="Web browser" hint="Open public websites. You approve each site, separately for reading and for clicking or typing." />
      <Toggle checked={v.network} onChange={(network) => set({ network })} label="Network access from the shell" hint="Off: commands cannot reach the internet. On: they can download and upload." />
      {initial && (initial.provider_id !== v.provider_id || initial.model !== v.model) && <p className="note">Changing the model starts a new conversation. Memory carries over.</p>}
      {err && <p className="error">{err}</p>}
      <div className="row end">
        {onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
        <button className="primary" disabled={busy || !dirty}>{submitLabel}</button>
      </div>
    </form>
  );
}

const RULE_KIND: Record<string, string> = { connector: "Use", command: "Run", "site-read": "Read", "site-act": "Click and type on" };
const fmt = (ts: number) => new Date(ts).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function RoutineCard({ r, bot, call }: { r: Routine; bot: Bot; call: (m: string, u: string, b?: unknown) => Promise<any> }) {
  const [edit, setEdit] = useState<{ name: string; prompt: string } | null>(null);
  return (
    <div className="card">
      <div className="row between"><strong>{r.name}</strong><span className="muted small">{r.enabled ? r.scheduleText : "paused"}</span></div>
      {edit ? (
        <div className="form">
          <input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} aria-label="Routine name" />
          <textarea rows={4} value={edit.prompt} onChange={(e) => setEdit({ ...edit, prompt: e.target.value })} aria-label="What the Bot should do" />
          <div className="row"><button className="primary" onClick={() => call("PATCH", `/api/routines/${r.id}`, edit).then(() => setEdit(null))}>Save</button><button onClick={() => setEdit(null)}>Cancel</button></div>
        </div>
      ) : <p className="small clamp">{r.prompt}</p>}
      {r.hookUrl && <p className="muted small">POST to <code>{r.hookUrl}</code> with the key as a Bearer token.</p>}
      {r.enabled && r.next_run ? <p className="muted small">Next run {fmt(r.next_run)}</p> : null}
      {!edit && (
        <div className="row">
          <button onClick={() => call("POST", `/api/routines/${r.id}/run`, {})}>Test</button>
          <button onClick={() => call("PATCH", `/api/routines/${r.id}`, { enabled: !r.enabled })}>{r.enabled ? "Pause" : "Resume"}</button>
          <button onClick={() => setEdit({ name: r.name, prompt: r.prompt })}>Edit</button>
          <button onClick={() => { if (confirm(`Delete the routine "${r.name}"?`)) void call("DELETE", `/api/routines/${r.id}`); }}>Delete</button>
        </div>
      )}
      {r.runs.length > 0 && (
        <details className="runs">
          <summary>Last {r.runs.length} run{r.runs.length === 1 ? "" : "s"}</summary>
          {r.runs.map((x) => <div key={x.ts} className="run"><span className={"run-status " + x.status}>{x.status}</span><span className="muted">{fmt(x.ts)}</span><span className="clamp1">{x.summary}</span></div>)}
        </details>
      )}
    </div>
  );
}

function DetailsTab({ bot, detail, state, refresh, onError }: Common) {
  const call = (method: string, url: string, body?: unknown) => api(method, url, body).then((r) => refresh().then(() => r)).catch((e) => { onError(e.message); throw e; });
  const quiet = (p: Promise<unknown>) => { p.catch(() => {}); };
  const [routine, setRoutine] = useState({ name: "", prompt: "", kind: "daily", time: "08:00", minutes: 60 });
  const [hookKey, setHookKey] = useState<{ name: string; key: string } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const patch = (body: Record<string, unknown>) => quiet(call("PATCH", `/api/bots/${bot.id}`, body));

  return (
    <div className="panel-body">
      <section className="identity">
        <Avatar bot={bot} size={72} />
        <div className="shape-row">
          {Object.keys(SHAPES).map((s) => (
            <button key={s} className={"shape" + (bot.shape === s ? " active" : "")} onClick={() => patch({ shape: s })} aria-label={`Shape: ${s}`}>
              <svg width="22" height="22" viewBox="0 0 100 100"><path d={SHAPES[s]} fill="currentColor" /></svg>
            </button>
          ))}
        </div>
        <div className="shape-row">
          {COLORS.map((c) => <button key={c} className={"swatch" + (bot.color.toLowerCase() === c ? " active" : "")} style={{ background: c }} onClick={() => patch({ color: c })} aria-label={`Colour ${c}`} />)}
          <button className="pill" onClick={() => picker.current?.click()}>Upload</button>
          <input ref={picker} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void upload(`/api/bots/${bot.id}/avatar`, f, "PUT").then(refresh).catch((er) => onError(er.message));
            e.target.value = "";
          }} />
        </div>
      </section>

      <section>
        <Toggle checked={!!bot.is_primary} onChange={(on) => { if (on) quiet(call("POST", `/api/bots/${bot.id}/primary`, {})); }} label="Primary Bot" hint="Your main point of contact. It offers to take things on and passes work to other Bots. One Bot at a time." />
        <Toggle checked={!!bot.notifications} onChange={(notifications) => { if (notifications && typeof Notification !== "undefined") void Notification.requestPermission(); patch({ notifications }); }} label="Notifications" hint="Tell me when this Bot finishes or needs my OK while I'm in another window." />
        <Toggle checked={!!bot.auto_review} onChange={(auto_review) => patch({ auto_review })} label="Auto Review" hint="A model checks each action first: low-risk ones run without a card, the rest still ask. Your rules are under Settings → Auto Review. Off: every action asks." />
      </section>

      <section>
        <h3>Setup</h3>
        <BotForm state={state} submitLabel="Save"
          initial={{ name: bot.name, job: bot.job, provider_id: bot.provider_id, model: bot.model, effort: bot.effort, network: !!bot.network, browser: !!bot.browser }}
          onSubmit={async (v) => { await api("PATCH", `/api/bots/${bot.id}`, v); await refresh(); }} />
        <p className="muted small">A Bot reads its job, memory and skills when a conversation starts. Changes apply from the next “New chat”.</p>
      </section>

      <section>
        <h3>Connected apps</h3>
        {state.connectors.length === 0 && <p className="muted small">None added yet. Use “Connect apps” in the sidebar.</p>}
        {state.connectors.map((c) => {
          const on = detail.connectorIds.includes(c.id);
          return <Toggle key={c.id} checked={on} label={c.name} hint={c.description || (c.kind === "remote" ? c.url ?? "" : c.command ?? "")}
            onChange={() => quiet(call("PUT", `/api/bots/${bot.id}/connectors`, { ids: on ? detail.connectorIds.filter((x) => x !== c.id) : [...detail.connectorIds, c.id] }))} />;
        })}
      </section>

      <section>
        <h3>Routines</h3>
        {detail.routines.length === 0 && <p className="muted small">None yet. Add one here, or ask in chat to set a routine.</p>}
        {detail.routines.map((r) => <RoutineCard key={r.id} r={r} bot={bot} call={call} />)}
        {hookKey && (
          <div className="note">
            Key for “{hookKey.name}”, shown only once: <code>{hookKey.key}</code>
            <div className="row"><button onClick={() => { void navigator.clipboard.writeText(hookKey.key); }}>Copy</button><button onClick={() => setHookKey(null)}>Done</button></div>
          </div>
        )}
        <form className="form" onSubmit={(e) => {
          e.preventDefault();
          const body = routine.kind === "webhook" ? { kind: "webhook" }
            : { kind: "schedule", schedule: routine.kind === "daily" ? { type: "daily", time: routine.time } : { type: "interval", minutes: Number(routine.minutes) } };
          quiet(call("POST", `/api/bots/${bot.id}/routines`, { name: routine.name, prompt: routine.prompt, ...body }).then((r) => {
            if (r.hookKey) setHookKey({ name: routine.name, key: r.hookKey });
            setRoutine((x) => ({ ...x, name: "", prompt: "" }));
          }));
        }}>
          <input placeholder="Routine name" value={routine.name} onChange={(e) => setRoutine({ ...routine, name: e.target.value })} required />
          <textarea rows={2} placeholder="What the Bot should do each time" value={routine.prompt} onChange={(e) => setRoutine({ ...routine, prompt: e.target.value })} required />
          <div className="row">
            <select value={routine.kind} onChange={(e) => setRoutine({ ...routine, kind: e.target.value })} aria-label="When it runs">
              <option value="daily">Every day at</option><option value="interval">Every N minutes</option><option value="webhook">When a webhook is called</option>
            </select>
            {routine.kind === "daily" && <input type="time" value={routine.time} onChange={(e) => setRoutine({ ...routine, time: e.target.value })} required aria-label="Time" />}
            {routine.kind === "interval" && <input type="number" min={5} value={routine.minutes} onChange={(e) => setRoutine({ ...routine, minutes: Number(e.target.value) })} required aria-label="Minutes" />}
            <button>Add routine</button>
          </div>
        </form>
      </section>

      <section>
        <h3>Memory</h3>
        {detail.memory.length === 0 && <p className="muted small">Nothing saved yet. Ask the Bot to remember something.</p>}
        {detail.memory.map((m) => <div className="line" key={m.id}><span>{m.text}</span><button className="link" onClick={() => quiet(call("DELETE", `/api/memory/${m.id}`))}>Forget</button></div>)}
      </section>

      <section>
        <h3>Always allowed</h3>
        {detail.rules.length === 0 && <p className="muted small">Nothing. Every command, site and app tool asks first{bot.auto_review ? " unless Auto Review lets it through" : ""}.</p>}
        {detail.rules.map((r) => (
          <div className="line" key={r.id}>
            <span><span className="muted">{RULE_KIND[r.kind] ?? r.kind}</span> <code>{r.kind === "connector"
              ? `${state.connectors.find((c) => r.pattern.startsWith(c.id + ":"))?.name ?? "?"} · ${r.pattern.slice(r.pattern.indexOf(":") + 1)}` : r.pattern}</code></span>
            <button className="link" onClick={() => quiet(call("DELETE", `/api/rules/${r.id}`))}>Remove</button>
          </div>
        ))}
      </section>

      <section>
        <h3>Skills <span className="muted h3-note">shared by all Bots</span></h3>
        {state.skills.length === 0 && <p className="muted small">None yet. Ask a Bot to save a procedure as a skill, then call it with @name.</p>}
        {state.skills.map((s) => (
          <details className="card" key={s.id}>
            <summary><strong>{s.name}</strong> <span className="muted small">{s.description}</span></summary>
            <pre>{s.body}</pre>
            <div><button onClick={() => quiet(call("DELETE", `/api/skills/${s.id}`))}>Delete skill</button></div>
          </details>
        ))}
      </section>

      <section className="row">
        <button onClick={() => quiet(call("POST", `/api/bots/${bot.id}/duplicate`, {}))}>Duplicate</button>
        <button onClick={() => patch({ hidden: !bot.hidden })}>{bot.hidden ? "Show in sidebar" : "Hide"}</button>
        <button className="danger" onClick={() => { if (confirm(`Delete ${bot.name.trim()}, its conversation, memory, routines and Pages? Files in the workspace stay.`)) quiet(call("DELETE", `/api/bots/${bot.id}`)); }}>Delete Bot</button>
      </section>
    </div>
  );
}
