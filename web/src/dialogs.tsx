import { useEffect, useMemo, useState } from "react";
import { api, type Settings, type State, type Template } from "./api.ts";
import { Avatar, COLORS, Icon, Modal, SHAPES } from "./ui.tsx";
import { AvatarPicker, BotForm, type BotValues } from "./panels.tsx";

// ---------------------------------------------------------------- New Bot

export function NewBot({ state, onClose, onCreated, makePrimary, startTemplate }: {
  state: State; onClose: () => void; onCreated: (id: string) => Promise<void>; makePrimary?: boolean; startTemplate?: string;
}) {
  const [template, setTemplate] = useState<Template | null>(state.templates.find((t) => t.name === startTemplate) ?? null);
  const [addRoutine, setAddRoutine] = useState(true);
  const [look, setLook] = useState({ color: COLORS[(state.bots.length + 6) % COLORS.length], shape: Object.keys(SHAPES)[state.bots.length % 8] });
  const [name, setName] = useState(template?.name ?? "");
  const hasKey = state.providers.find((p) => p.id === "anthropic")?.hasKey;
  const first = state.providers.find((p) => p.hasKey) ?? state.providers.find((p) => p.kind === "mock")!;
  const base: BotValues = {
    name: "", job: "", provider_id: hasKey ? "anthropic" : first.id,
    model: hasKey || first.kind === "anthropic" ? state.claudeModels[0] : first.kind === "mock" ? "mock" : "", effort: "medium", network: false, browser: false,
  };
  const start = useMemo(() => (template ? { ...base, name: template.name, job: template.job } : base), [template]); // eslint-disable-line
  return (
    <Modal title={makePrimary ? "Create your primary Bot" : "New Bot"} onClose={onClose}>
      <AvatarPicker bot={{ id: "new", name, avatar: 0, ...look }} onChange={(p) => setLook((l) => ({ ...l, ...p }))} />
      <BotForm state={state} key={template?.name ?? "blank"} start={start} submitLabel="Get started" onCancel={onClose} onName={setName}
        onSubmit={async (v) => {
          const { id } = await api("POST", "/api/bots", { ...v, ...look });
          if (template?.routine && addRoutine) await api("POST", `/api/bots/${id}/routines`, { ...template.routine, kind: "schedule" });
          if (makePrimary) await api("POST", `/api/bots/${id}/primary`, {});
          await onCreated(id);
        }} />
      {template?.routine && (
        <label className="check"><input type="checkbox" checked={addRoutine} onChange={(e) => setAddRoutine(e.target.checked)} />
          <span>Also add the routine “{template.routine.name}”<br /><span className="muted small">You can change or remove it under Details.</span></span></label>
      )}
      <div className="field-label">Suggestions</div>
      <div className="suggestions">
        {state.templates.map((t, i) => (
          <button key={t.name} className={"suggestion" + (template?.name === t.name ? " on" : "")} onClick={() => { setTemplate(template?.name === t.name ? null : t); setName(template?.name === t.name ? "" : t.name); }}>
            <Avatar bot={{ id: `tpl-${i}`, name: t.name, color: COLORS[(i * 3 + 2) % COLORS.length], shape: Object.keys(SHAPES)[(i * 5 + 5) % 8], avatar: 0 }} size={38} />
            <span><strong>{t.name}</strong><span className="muted small clamp">{t.job}</span></span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

// Shown once when there are Bots but none is the primary one.
export function PrimaryIntro({ state, onClose, onPick, onCreate }: { state: State; onClose: () => void; onPick: (id: string) => void; onCreate: () => void }) {
  const [choosing, setChoosing] = useState(false);
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal intro" role="dialog" aria-label="Introducing Primary Bot">
        <span className="intro-avatar"><Avatar bot={{ id: "intro", name: "P", color: "#1b1b1b", shape: "circle", avatar: 0 }} size={64} /><span className="intro-star"><Icon name="star" size={12} /></span></span>
        <h2>Introducing Primary Bot</h2>
        <p className="muted">Your primary Bot works proactively. It is your go-to for everyday tasks, hands work to your other Bots, and checks in when it needs your help.</p>
        {choosing ? (
          <div className="files">
            {state.bots.map((b) => <button key={b.id} className="file page" onClick={() => onPick(b.id)}><span><Avatar bot={b} size={24} /> {b.name.trim()}</span></button>)}
          </div>
        ) : (
          <div className="row" style={{ justifyContent: "center" }}>
            <button onClick={() => setChoosing(true)}>Use an existing Bot</button>
            <button className="primary" onClick={onCreate}>Create Primary Bot</button>
          </div>
        )}
        <button className="link" onClick={onClose}>Not now</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Search palette

export function Palette({ state, onClose, onPick, onAction }: {
  state: State; onClose: () => void; onPick: (botId: string) => void; onAction: (m: "new" | "settings" | "connectors") => void;
}) {
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const results = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const bots = state.bots.filter((b) => !needle || b.name.toLowerCase().includes(needle) || b.job.toLowerCase().includes(needle))
      .map((b) => ({ key: b.id, label: b.name.trim(), hint: b.preview || b.job.split("\n")[0], bot: b, run: () => onPick(b.id) }));
    const actions = [
      { key: "new", label: "New Bot", hint: "Create a Bot", run: () => onAction("new") },
      { key: "apps", label: "Connect apps", hint: "Add or manage connectors", run: () => onAction("connectors") },
      { key: "settings", label: "Settings", hint: "Appearance, Auto Review, keys, usage", run: () => onAction("settings") },
    ].filter((a) => !needle || a.label.toLowerCase().includes(needle)).map((a) => ({ ...a, bot: undefined }));
    return [...bots, ...actions];
  }, [q, state.bots]); // eslint-disable-line
  useEffect(() => setIndex(0), [q]);
  return (
    <div className="overlay top" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-label="Search">
        <input autoFocus value={q} placeholder="Search Bots and actions" onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") { e.preventDefault(); setIndex((i) => Math.min(i + 1, results.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setIndex((i) => Math.max(i - 1, 0)); }
            else if (e.key === "Enter") results[index]?.run();
          }} />
        <div className="palette-list">
          {results.map((r, i) => (
            <button key={r.key} className={i === index ? "active" : ""} onMouseEnter={() => setIndex(i)} onClick={r.run}>
              {r.bot ? <Avatar bot={r.bot} size={24} /> : <span className="palette-dot" />}
              <span>{r.label}</span><span className="muted clamp1">{r.hint}</span>
            </button>
          ))}
          {results.length === 0 && <p className="muted small pad">Nothing found.</p>}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Settings

const PANES = ["General", "Auto Review", "Computer", "Models & keys", "Usage"] as const;
type Pane = typeof PANES[number];

export function SettingsDialog({ state, refresh, onClose, onError, openBot }: {
  state: State; refresh: () => Promise<void>; onClose: () => void; onError: (m: string) => void; openBot: (id: string) => void;
}) {
  const [pane, setPane] = useState<Pane>("General");
  const save = (patch: Partial<Settings>) => api("PUT", "/api/settings", patch).then(refresh).catch((e) => onError(e.message));
  return (
    <Modal title="Settings" wide onClose={onClose}>
      <div className="settings">
        <nav>{PANES.map((p) => <button key={p} className={pane === p ? "active" : ""} onClick={() => setPane(p)}>{p}</button>)}</nav>
        <div className="settings-body">
          {pane === "General" && <General state={state} save={save} onError={onError} openBot={openBot} />}
          {pane === "Auto Review" && <ReviewRules state={state} save={save} />}
          {pane === "Computer" && <Computer onError={onError} refresh={refresh} />}
          {pane === "Models & keys" && <Keys state={state} refresh={refresh} />}
          {pane === "Usage" && <Usage state={state} save={save} />}
        </div>
      </div>
    </Modal>
  );
}

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return <div className="seg">{options.map(([v, label]) => <button key={v} type="button" className={value === v ? "active" : ""} onClick={() => onChange(v)}>{label}</button>)}</div>;
}

function General({ state, save, onError, openBot }: { state: State; save: (p: Partial<Settings>) => Promise<void>; onError: (m: string) => void; openBot: (id: string) => void }) {
  const [about, setAbout] = useState(state.settings.about_you);
  const [imported, setImported] = useState("");
  const prompt = "List everything you know or have saved about me that would help another assistant work with me: my name, role, time zone, preferences for how I like work done, standing instructions, recurring projects and people. Plain bullet points, no passwords or other secrets.";
  return (
    <>
      <section>
        <h3>Appearance</h3>
        <div className="setting"><span>Theme</span><Segmented value={state.settings.theme} options={[["system", "Follow system"], ["light", "Light"], ["dark", "Dark"]]} onChange={(theme) => save({ theme })} /></div>
        <div className="setting"><span>Accent</span><Segmented value={state.settings.accent} options={[["bot", "Bot color"], ["neutral", "Neutral"]]} onChange={(accent) => save({ accent })} /></div>
      </section>
      <section>
        <h3>About you</h3>
        <p className="muted small">A few facts every Bot should know: your name, role, time zone, how you like to be addressed. Bots read this when a conversation starts.</p>
        <textarea rows={4} value={about} onChange={(e) => setAbout(e.target.value)} placeholder="I'm Sam, a product manager in Berlin (CET). Keep reports short and lead with the decision." />
        <div className="row end"><button className="primary" disabled={about === state.settings.about_you} onClick={() => save({ about_you: about })}>Save</button></div>
      </section>
      <section>
        <h3>Import memory</h3>
        <p className="muted small">Bring over what another assistant knows about you. Copy this prompt into it, then paste its answer below. Your primary Bot reads it and saves the durable facts.</p>
        <pre className="copyable">{prompt}</pre>
        <div><button onClick={() => { void navigator.clipboard.writeText(prompt); }}>Copy prompt</button></div>
        <textarea rows={4} value={imported} onChange={(e) => setImported(e.target.value)} placeholder="Paste the other assistant's answer here" />
        <div className="row end"><button className="primary" disabled={!imported.trim()} onClick={() => api("POST", "/api/import-memory", { text: imported }).then((r) => openBot(r.botId)).catch((e) => onError(e.message))}>Add to memory</button></div>
      </section>
    </>
  );
}

function ReviewRules({ state, save }: { state: State; save: (p: Partial<Settings>) => Promise<void> }) {
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"ask" | "allow">("ask");
  const rules = state.settings.review_rules;
  const count = (m: string) => rules.filter((r) => r.mode === m).length;
  return (
    <section>
      <h3>Auto Review rules</h3>
      <p className="muted small">
        For Bots with Auto Review switched on (under each Bot's Details), a model checks every action before it runs. Low-risk actions go ahead; the rest show you a card.
        Your rules steer it in plain words. “Ask first” always wins. If the check fails or is unsure, you get the card. It lowers how often you are asked; it does not make risky actions safe.
      </p>
      {rules.length === 0 && <p className="muted small">No rules yet. The built-in checks still apply: anything destructive, outward-facing, paid or security-related asks.</p>}
      {rules.map((r, i) => (
        <div className="line" key={i}>
          <span><span className={"pill " + (r.mode === "ask" ? "warn" : "ok")}>{r.mode === "ask" ? "Ask first" : "Allow automatically"}</span> {r.text}</span>
          <button className="link" onClick={() => save({ review_rules: rules.filter((_, j) => j !== i) })}>Remove</button>
        </div>
      ))}
      <form className="form" onSubmit={(e) => { e.preventDefault(); void save({ review_rules: [...rules, { mode, text: text.trim() }] }).then(() => setText("")); }}>
        <Segmented value={mode} options={[["ask", "Ask first"], ["allow", "Allow automatically"]]} onChange={setMode} />
        <textarea rows={2} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} required
          placeholder={mode === "ask" ? "Anything that touches the invoices folder" : "Reading and listing files in the workspace"} />
        <div className="row end"><span className="muted small">Up to 20 of each kind.</span><button className="primary" disabled={!text.trim() || count(mode) >= 20}>Add rule</button></div>
      </form>
    </section>
  );
}

function Computer({ onError, refresh }: { onError: (m: string) => void; refresh: () => Promise<void> }) {
  const run = (url: string, question: string) => { if (confirm(question)) void api("POST", url, {}).then(refresh).catch((e) => onError(e.message)); };
  return (
    <>
      <section>
        <h3>Bots' computer</h3>
        <p className="muted small">Your Bots share one workspace folder on this Mac and one browser with its own profile. Shell commands are sandboxed to the workspace and cannot read the rest of your Mac.</p>
        <div className="setting"><span>Reset the workspace<br /><span className="muted small">Deletes every file your Bots made or you attached. Conversations, memory and Pages stay.</span></span>
          <button className="danger" onClick={() => run("/api/computer/reset", "Delete every file in the Bots' workspace? This can't be undone.")}>Reset</button></div>
        <div className="setting"><span>Sign the Bots' browser out everywhere<br /><span className="muted small">Removes its cookies and saved sessions. Your own Chrome is not affected.</span></span>
          <button className="danger" onClick={() => run("/api/browser/signout", "Sign the Bots' browser out of every site?")}>Sign out</button></div>
      </section>
    </>
  );
}

function Keys({ state, refresh }: { state: State; refresh: () => Promise<void> }) {
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [custom, setCustom] = useState({ name: "", base_url: "" });
  const [err, setErr] = useState("");
  const guard = (p: Promise<unknown>) => p.then(refresh).catch((e) => setErr(e.message));
  return (
    <section>
      <h3>Models &amp; keys</h3>
      <p className="muted small">Each Bot picks its own provider and model. Keys are stored encrypted on this Mac, with the encryption key in your macOS Keychain. They are never shown again, never sent to a model, and Bots cannot read them.</p>
      {state.providers.filter((p) => p.kind !== "mock").map((p) => (
        <div className="provider" key={p.id}>
          <div><strong>{p.name}</strong><div className="muted small clamp1">{p.base_url ?? "Official Claude API"}</div></div>
          <span className={"pill" + (p.hasKey ? " ok" : "")}>{p.hasKey ? "Key saved" : "No key"}</span>
          <input type="password" autoComplete="off" placeholder={p.hasKey ? "Replace key" : "Paste API key"} value={keys[p.id] ?? ""} onChange={(e) => setKeys({ ...keys, [p.id]: e.target.value })} aria-label={`API key for ${p.name}`} />
          <button disabled={!keys[p.id]} onClick={() => guard(api("PUT", `/api/providers/${p.id}/key`, { key: keys[p.id] })).then(() => setKeys({ ...keys, [p.id]: "" }))}>Save</button>
          {p.hasKey ? <button onClick={() => guard(api("PUT", `/api/providers/${p.id}/key`, { key: "" }))}>Remove</button> : <span />}
        </div>
      ))}
      <h3>Add another provider</h3>
      <p className="muted small">Any service with an OpenAI-compatible chat API works: paste its base URL.</p>
      <form className="row" onSubmit={(e) => { e.preventDefault(); void guard(api("POST", "/api/providers", custom)).then(() => setCustom({ name: "", base_url: "" })); }}>
        <input placeholder="Name" value={custom.name} onChange={(e) => setCustom({ ...custom, name: e.target.value })} required />
        <input placeholder="https://…/v1" value={custom.base_url} onChange={(e) => setCustom({ ...custom, base_url: e.target.value })} required />
        <button>Add</button>
      </form>
      {err && <p className="error">{err}</p>}
    </section>
  );
}

const n = (x: number) => (x >= 1_000_000 ? (x / 1_000_000).toFixed(1) + "M" : x >= 1000 ? Math.round(x / 1000) + "k" : String(x));

function Usage({ state, save }: { state: State; save: (p: Partial<Settings>) => Promise<void> }) {
  const [data, setData] = useState<any>(null);
  const [cap, setCap] = useState(String(state.settings.daily_cap));
  useEffect(() => { void api("GET", "/api/usage").then(setData); }, [state.settings.daily_cap]);
  const byBot = useMemo(() => {
    const m = new Map<string, { name: string; tokens: number; calls: number }>();
    for (const r of data?.rows ?? []) {
      const e = m.get(r.bot_id) ?? { name: r.name ?? "Deleted Bot", tokens: 0, calls: 0 };
      e.tokens += r.input + r.output; e.calls += r.calls;
      m.set(r.bot_id, e);
    }
    return [...m.values()].sort((a, b) => b.tokens - a.tokens);
  }, [data]);
  const max = Math.max(1, ...byBot.map((b) => b.tokens));
  return (
    <section>
      <h3>Usage</h3>
      <p className="muted small">Tokens your Bots sent to and received from models. Your provider bills you for these; BotClaw adds nothing. Cached input is not counted here.</p>
      {data && <div className="setting"><span>Today</span><strong>{n(data.today)} tokens</strong></div>}
      <div className="setting">
        <span>Daily cap for unattended work<br /><span className="muted small">Routines, webhooks and Bot-to-Bot work stop for the day at this many tokens. Messages you send yourself are never blocked.</span></span>
        <span className="row"><input type="number" min={0} step={100000} value={cap} onChange={(e) => setCap(e.target.value)} aria-label="Daily token cap" style={{ width: 130, flex: "none" }} />
          <button disabled={Number(cap) === state.settings.daily_cap} onClick={() => save({ daily_cap: Number(cap) })}>Save</button></span>
      </div>
      <h3>Last 7 days by Bot</h3>
      {byBot.length === 0 && <p className="muted small">No usage yet.</p>}
      {byBot.map((b) => (
        <div className="usage-row" key={b.name}>
          <span className="clamp1">{b.name}</span>
          <span className="bar"><span style={{ width: `${(b.tokens / max) * 100}%` }} /></span>
          <span className="muted">{n(b.tokens)} · {b.calls} call{b.calls === 1 ? "" : "s"}</span>
        </div>
      ))}
    </section>
  );
}
