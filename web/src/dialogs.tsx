import { useEffect, useMemo, useRef, useState } from "react";
import { ask } from "./chat.tsx";
import { api, door, saveLocalLook, type Bot, type Settings, type State, type Template } from "./api.ts";
import { Avatar, COLORS, Icon, Loading, Modal, SHAPES, dollars } from "./ui.tsx";
import { useOverlay } from "./overlay.ts";
import { sure } from "./ask-box.tsx";
import { describeSchedule, type ScheduleShape } from "./schedule-words.ts";
import { AvatarPicker, BotForm, type BotValues } from "./panels.tsx";

// ---------------------------------------------------------------- New Bot

export function NewBot({ state, onClose, onCreated, onTeam, makePrimary, startTemplate }: {
  state: State; onClose: () => void; onCreated: (id: string) => Promise<void>; onTeam?: (groupId: string) => Promise<void>; makePrimary?: boolean; startTemplate?: string;
}) {
  const [making, setMaking] = useState("");
  const [teamError, setTeamError] = useState("");
  const [importing, setImporting] = useState(false);
  const [template, setTemplate] = useState<Template | null>(state.templates.find((t) => t.name === startTemplate) ?? null);
  const [addRoutine, setAddRoutine] = useState(true);
  const [look, setLook] = useState({ color: COLORS[(state.bots.length + 7) % COLORS.length], shape: Object.keys(SHAPES)[state.bots.length % 8] });
  const [name, setName] = useState(template?.name ?? "");
  const hasKey = state.providers.find((p) => p.id === "anthropic")?.hasKey;
  const first = state.providers.find((p) => p.hasKey) ?? state.providers.find((p) => p.kind === "mock")!;
  const base: BotValues = {
    name: "", job: "", provider_id: hasKey ? "anthropic" : first.id,
    model: hasKey || first.kind === "anthropic" ? state.claudeModels[0] : first.kind === "mock" ? "mock" : "", effort: "medium", network: false, browser: false,
  };
  const start = useMemo(() => (template ? { ...base, name: template.name, job: template.job } : base), [template]); // eslint-disable-line
  if (importing) return <ImportTemplate provider={base} onBack={() => setImporting(false)} onClose={onClose} onCreated={onCreated} />;
  return (
    <Modal title={makePrimary ? "Create your primary Bot" : "Create New Bot"} onClose={onClose}>
      {!makePrimary && <div className="row end"><button type="button" className="link" onClick={() => setImporting(true)}>Import a template…</button></div>}
      <AvatarPicker bot={{ id: "new", name, avatar: 0, ...look }} onChange={(p) => setLook((l) => ({ ...l, ...p }))} name={name} onName={setName} form="new-bot" />
      {first.kind === "mock" && <p className="note">There is no model key yet. Until you add one, this Bot plays a scripted example.{!door.limited && <> <button type="button" className="link" onClick={ask.keys}>Add a key first</button></>}</p>}
      <BotForm id="new-bot" state={state} key={template?.name ?? "blank"} start={start} submitLabel="Create" onCancel={onClose} name={name}
        onSubmit={async (v) => {
          const { id } = await api("POST", "/api/bots", { ...v, ...look });
          if (template?.routine && addRoutine) await api("POST", `/api/bots/${id}/routines`, { ...template.routine, kind: "schedule" });
          if (makePrimary) await api("POST", `/api/bots/${id}/primary`, {});
          await onCreated(id);
        }}
        more={<>
          {template?.routine && (
            <label className="check"><input type="checkbox" checked={addRoutine} onChange={(e) => setAddRoutine(e.target.checked)} />
              <span>Also add the routine “{template.routine.name}”<br /><span className="muted small">You can change or remove it under Details.</span></span></label>
          )}
          <div className="field-label">Suggestions</div>
          <div className="suggestions">
            {state.templates.map((t, i) => (
              <button type="button" key={t.name} className={"suggestion" + (template?.name === t.name ? " on" : "")} onClick={() => { setTemplate(template?.name === t.name ? null : t); setName(template?.name === t.name ? "" : t.name); }}>
                <Avatar bot={{ id: `tpl-${i}`, name: t.name, color: COLORS[(i * 3 + 3) % COLORS.length], shape: Object.keys(SHAPES)[(i * 5 + 5) % 8], avatar: 0 }} size={38} />
                <span><strong>{t.name}</strong><span className="muted small clamp">{t.job}</span></span>
              </button>
            ))}
          </div>
          {!makePrimary && onTeam && state.teams?.length > 0 && <>
            <div className="field-label">Ready-made teams</div>
            <p className="muted small">A few Bots that work together, with a group chat of their own. They use {base.model || "the model above"}; change each one under Details.</p>
            <div className="suggestions">
              {state.teams.map((t) => (
                <div key={t.name} className="suggestion team">
                  <span className="team-faces">{t.bots.map((b, i) => <Avatar key={b.name} bot={{ id: `team-${t.name}-${i}`, name: b.name, color: b.color, shape: b.shape, avatar: 0 }} size={26} />)}</span>
                  <span><strong>{t.name}</strong><span className="muted small clamp">{t.about} {t.bots.map((b) => b.name).join(", ")}.</span></span>
                  <button type="button" className="pill" disabled={!!making || !base.model} onClick={() => {
                    setMaking(t.name); setTeamError("");
                    api("POST", "/api/teams", { team: t.name, provider_id: base.provider_id, model: base.model })
                      .then((r) => onTeam(r.groupId)).catch((e) => setTeamError(e.message)).finally(() => setMaking(""));
                  }}>{making === t.name ? "Creating…" : "Create team"}</button>
                </div>
              ))}
            </div>
            {teamError && <p className="error small">{teamError}</p>}
          </>}
        </>} />
    </Modal>
  );
}

type BotTemplate = {
  kodebots: "bot-template"; version: 1; name: string; job: string; color?: string; shape?: string; effort?: string; label?: string;
  routines?: { name: string; prompt: string; schedule: ScheduleShape; fresh?: boolean }[];
  skills?: { name: string; description: string; body: string }[];
};

/** A Bot from a shared template. Everything it would bring is shown first, since its routines and skills
 *  become instructions to a Bot; it starts with network and browser off and its routines paused. */
function ImportTemplate({ provider, onBack, onClose, onCreated }: {
  provider: { provider_id: string; model: string }; onBack: () => void; onClose: () => void; onCreated: (id: string) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  let t: BotTemplate | null = null, problem = "";
  if (text.trim()) {
    try { t = JSON.parse(text); if (t?.kodebots !== "bot-template") { t = null; problem = "That isn't a KodeBots Bot template."; } }
    catch { problem = "That isn't a KodeBots Bot template."; }
  }
  return (
    <Modal title="Import a Bot template" onClose={onClose}>
      <p className="muted small">Paste a template someone shared, or choose its file. Check what it brings before you create it: its job and routines become instructions to the new Bot, and its skills are shared by all your Bots.</p>
      <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste the template here" />
      <div className="row"><label className="button-like">Choose file…<input type="file" accept=".json,application/json" hidden onChange={(e) => { void e.target.files?.[0]?.text().then(setText); e.target.value = ""; }} /></label></div>
      {problem && <p className="error small">{problem}</p>}
      {t && (
        <div className="template-preview">
          <h3>{t.name}</h3>
          <p className="small pre">{t.job || "No job."}</p>
          {!!t.routines?.length && <><div className="field-label">Routines (start paused)</div>{t.routines.map((r) => <p key={r.name} className="small"><strong>{r.name}</strong> · {describeSchedule(r.schedule)}{r.fresh ? " · each run starts fresh" : ""}<br /><span className="muted pre">{r.prompt}</span></p>)}</>}
          {!!t.skills?.length && <><div className="field-label">Skills (shared by all your Bots; one with the same name as yours is skipped)</div>{t.skills.map((k) => <details key={k.name}><summary className="small"><strong>{k.name}</strong> · {k.description}</summary><pre className="copyable">{k.body}</pre></details>)}</>}
          <p className="muted small">It starts with network and browser off, Auto Review on, and its routines paused. It uses {provider.model || "the default model"}.</p>
        </div>
      )}
      {error && <p className="error small">{error}</p>}
      <div className="row end">
        <button type="button" onClick={onBack}>Back</button>
        <button type="button" className="primary" disabled={!t || busy || !provider.model} onClick={() => {
          setBusy(true); setError("");
          api("POST", "/api/bots/import", { template: t, ...provider }).then((r) => onCreated(r.id)).catch((e) => setError(e.message)).finally(() => setBusy(false));
        }}>{busy ? "Creating…" : "Create Bot"}</button>
      </div>
    </Modal>
  );
}

// Shown once when there are Bots but none is the primary one.
export function PrimaryIntro({ state, onClose, onPick, onCreate }: { state: State; onClose: () => void; onPick: (id: string) => void; onCreate: () => void }) {
  const [choosing, setChoosing] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useOverlay(box, onClose);
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal intro" role="dialog" aria-modal="true" aria-label="Introducing Primary Bot" ref={box}>
        <span className="intro-avatar"><Avatar bot={{ id: "intro", name: "P", color: "var(--intro-face)", shape: "circle", avatar: 0 }} size={64} /><span className="intro-star"><Icon name="star" size={12} /></span></span>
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

export type Found = { kind: "message"; botId: string; groupId: string; itemId: string } | { kind: "page"; botId: string; pageId: string } | { kind: "routine"; botId: string };
type Hit = { id: string; bot_id: string; group_id?: string; ts?: number; updated?: number; kind?: string; origin?: string; title?: string; name?: string; path?: string; snippet?: string };
type FoundSet = { q: string; messages: Hit[]; pages: Hit[]; routines: Hit[]; files: Hit[] };
const NOTHING = { messages: [], pages: [], routines: [], files: [] };

const SHORTCUTS: [string, [string, string][]][] = [
  ["Find your way", [["⌘K", "Search everything"], ["⌘⇧F", "Search Bots"], ["⌘F", "Find in this chat"], ["⌘1 – ⌘9", "Open a chat by its place in the sidebar"], ["⌥↑  ⌥↓", "Previous or next chat"], ["⌘[  ⌘]", "Back, forward"], ["⌃Tab", "The chat you were in before"], ["⌘B", "Show or hide the sidebar"]]],
  ["Write", [["⌘I", "Go to the message box"], ["Enter", "Send"], ["⇧Enter", "New line"], ["⌘L", "Add the selected text to the message"], ["⌘D", "Start or stop dictation"], ["↑", "Your last message again, in an empty box"], ["@", "Mention a Bot, skill, app or routine"]]],
  ["Make and manage", [["⌘N", "New Bot"], ["⌘⇧N", "New group chat"], ["⌘⇧M", "Connect apps"], ["⌘⇧,", "This Bot's settings"], ["⌘⇧I", "Show or hide the side panel"], ["⌘,", "Settings"], ["⌘/", "This list"]]],
];
/** Every keyboard shortcut, in one place (⌘/). */
export function Shortcuts({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Keyboard shortcuts" wide onClose={onClose}>
      <div className="shortcuts">
        {SHORTCUTS.map(([name, keys]) => (
          <section key={name}>
            <h3>{name}</h3>
            {keys.map(([key, what]) => <div className="shortcut" key={key}><span>{what}</span><kbd>{key}</kbd></div>)}
          </section>
        ))}
      </div>
      <p className="muted small">In a browser tab, ⌘N, ⌘L and ⌘1 – ⌘9 belong to the browser. The Mac app has them all.</p>
    </Modal>
  );
}

/** The words found, marked inside a snippet. */
function Marked({ text, q }: { text: string; q: string }) {
  const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (at < 0) return <>{text}</>;
  return <>{text.slice(0, at)}<mark>{text.slice(at, at + q.length)}</mark>{text.slice(at + q.length)}</>;
}
const shortDay = (ts: number) => new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" });

export function Palette({ state, onClose, onPick, onAction, onFound }: {
  state: State; onClose: () => void; onPick: (botId: string) => void; onAction: (m: "new" | "new-group" | "shortcuts" | "settings" | "connectors" | "today") => void; onFound: (f: Found) => void;
}) {
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  // What the chats and Pages hold is asked of the Mac a moment after typing stops; an answer to an older
  // query that arrives late is dropped.
  const [found, setFound] = useState<FoundSet>({ q: "", ...NOTHING });
  const asked = useRef("");
  useEffect(() => {
    const needle = q.trim();
    asked.current = needle;
    if (needle.length < 2) { setFound({ q: needle, ...NOTHING }); return; }
    const t = setTimeout(() => {
      api("GET", `/api/search?q=${encodeURIComponent(needle)}`).then((r) => { if (asked.current === needle) setFound({ q: needle, messages: r.messages, pages: r.pages, routines: r.routines ?? [], files: r.files ?? [] }); }).catch(() => {});
    }, 180);
    return () => clearTimeout(t);
  }, [q]);
  const botName = (id: string) => state.bots.find((b) => b.id === id)?.name.trim() ?? "Deleted Bot";
  const groupName = (id: string) => state.groups.find((g) => g.id === id)?.name ?? "Group chat";
  type Row = { key: string; label: string; hint: string; bot?: Bot; section?: string; snippet?: string; run: () => void };
  const results = useMemo<Row[]>(() => {
    const needle = q.trim().toLowerCase();
    const bots: Row[] = state.bots.filter((b) => !needle || b.name.toLowerCase().includes(needle) || b.job.toLowerCase().includes(needle))
      .map((b) => ({ key: b.id, label: b.name.trim(), hint: b.preview || b.job.split("\n")[0], bot: b, run: () => onPick(b.id) }));
    const actions: Row[] = [
      { key: "today", label: "Today", hint: "What waits for you, what runs next, and the record", run: () => onAction("today") },
      { key: "new", label: "New Bot", hint: "Create a Bot", run: () => onAction("new") },
      { key: "new-group", label: "New group chat", hint: "Two to six Bots in one conversation", run: () => onAction("new-group") },
      { key: "shortcuts", label: "Keyboard shortcuts", hint: "Every shortcut in one list", run: () => onAction("shortcuts") },
      ...(state.limited ? [] : [{ key: "apps", label: "Connect apps", hint: "Add or manage connectors", run: () => onAction("connectors") }]),
      state.held ? { key: "hold", label: "Resume everything", hint: "Routines may start again", run: () => { void api("POST", "/api/hold", { on: false }); onAction("today"); } }
        : { key: "hold", label: "Stop everything", hint: "Stops every Bot now and holds all routines", run: () => { void api("POST", "/api/hold", { on: true }); onAction("today"); } },
      { key: "settings", label: "Settings", hint: "Appearance, Auto Review, keys, usage", run: () => onAction("settings") },
    ].filter((a) => !needle || a.label.toLowerCase().includes(needle));
    const live = found.q.toLowerCase() === needle;
    const messages: Row[] = (live ? found.messages : []).filter((m) => state.bots.some((b) => b.id === m.bot_id) || m.group_id).map((m, i) => {
      const where = m.group_id ? groupName(m.group_id) : botName(m.bot_id);
      const who = m.kind === "user" ? "You" : m.kind === "handoff" ? "Between Bots" : botName(m.bot_id);
      return {
        key: "m" + m.id, label: where, hint: who === where ? shortDay(m.ts!) : `${who} · ${shortDay(m.ts!)}`, snippet: m.snippet, section: i === 0 ? "In chats" : undefined,
        bot: m.group_id ? undefined : state.bots.find((b) => b.id === m.bot_id),
        run: () => onFound({ kind: "message", botId: m.bot_id, groupId: m.group_id ?? "", itemId: m.id }),
      };
    });
    const pages: Row[] = (live ? found.pages : []).filter((p) => state.bots.some((b) => b.id === p.bot_id)).map((p, i) => ({
      key: "p" + p.id, label: p.title ?? "Page", hint: `${botName(p.bot_id)} · ${shortDay(p.updated!)}`, snippet: p.snippet, section: i === 0 ? "In Pages" : undefined,
      bot: state.bots.find((b) => b.id === p.bot_id), run: () => onFound({ kind: "page", botId: p.bot_id, pageId: p.id }),
    }));
    const known = (h: Hit) => state.bots.some((b) => b.id === h.bot_id);
    const routines: Row[] = (live ? found.routines : []).filter(known).map((r, i) => ({
      key: "r" + r.id, label: r.name ?? "Routine", hint: botName(r.bot_id), snippet: r.snippet ?? "", section: i === 0 ? "Routines" : undefined,
      bot: state.bots.find((b) => b.id === r.bot_id), run: () => onFound({ kind: "routine", botId: r.bot_id }),
    }));
    const files: Row[] = (live ? found.files : []).filter(known).map((f, i) => ({
      key: "f" + f.id, label: (f.path ?? "").split("/").pop() || "File", hint: `${botName(f.bot_id)} · ${shortDay(f.ts!)}`, snippet: f.path ?? "", section: i === 0 ? "Files" : undefined,
      bot: state.bots.find((b) => b.id === f.bot_id), run: () => onFound({ kind: "message", botId: f.bot_id, groupId: "", itemId: f.id }),
    }));
    return [...bots, ...actions, ...messages, ...pages, ...routines, ...files];
  }, [q, state.bots, state.groups, found]); // eslint-disable-line
  useEffect(() => setIndex(0), [q]);
  useEffect(() => { document.querySelector(".palette-list .active")?.scrollIntoView({ block: "nearest" }); }, [index]);
  const needle = q.trim();
  const searching = needle.length >= 2 && found.q !== needle;
  const box = useRef<HTMLDivElement>(null);
  useOverlay(box, onClose);
  return (
    <div className="overlay top" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search" ref={box}>
        <input dir="auto" autoFocus value={q} placeholder="Search Bots, chats, Pages, routines and files" onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setIndex((i) => Math.min(i + 1, results.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setIndex((i) => Math.max(i - 1, 0)); }
            else if (e.key === "Enter") results[index]?.run();
          }} />
        <div className="palette-list">
          {results.map((r, i) => [
            r.section ? <div className="palette-section" key={"s" + r.key}>{r.section}</div> : null,
            <button key={r.key} className={(i === index ? "active" : "") + (r.snippet !== undefined ? " found-row" : "")} onMouseEnter={() => setIndex(i)} onClick={r.run}>
              {r.bot ? <Avatar bot={r.bot} size={24} /> : <span className="palette-dot" />}
              <span>{r.label}</span><span className="muted clamp1">{r.hint}</span>
              {r.snippet !== undefined && <span className="palette-snippet"><Marked text={r.snippet} q={needle} /></span>}
            </button>,
          ])}
          {searching && <p className="muted small pad">Searching chats, Pages, routines and files…</p>}
          {results.length === 0 && !searching && <p className="muted small pad">Nothing found.</p>}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Settings

const PANES = ["General", "Auto Review", "Computer", "Vault", "Channels", "Phone", "Models & keys", "Usage", "Backups"] as const;
type Pane = typeof PANES[number];
// What another Mac can change through the phone door. The rest is set up on the Mac that runs KodeBots.
const DOOR_PANES: Pane[] = ["General", "Auto Review", "Usage"];

export function SettingsDialog({ state, refresh, onClose, onError, openBot, at = "General" }: {
  at?: Pane;
  state: State; refresh: () => Promise<void>; onClose: () => void; onError: (m: string) => void; openBot: (id: string) => void;
}) {
  const [pane, setPane] = useState<Pane>(at);
  const save = (patch: Partial<Settings>) => {
    // Through the door the theme and accent are this window's own; everything else is the Mac's.
    if (state.limited && (patch.theme !== undefined || patch.accent !== undefined)) {
      const { theme, accent, ...rest } = patch;
      saveLocalLook({ ...(theme !== undefined ? { theme } : {}), ...(accent !== undefined ? { accent } : {}) });
      if (!Object.keys(rest).length) return refresh().catch((e) => onError(e.message));
      patch = rest;
    }
    return api("PUT", "/api/settings", patch).then(refresh).catch((e) => onError(e.message));
  };
  const panes = state.limited ? DOOR_PANES : PANES;
  return (
    <Modal title="Settings" wide tall onClose={onClose}>
      <div className="settings">
        <nav aria-label="Settings">
          {panes.map((p) => <button key={p} aria-current={pane === p ? "page" : undefined} className={pane === p ? "active" : ""} onClick={() => setPane(p)}>{p}</button>)}
          {state.limited && <p className="muted small door-note">These are the Bots on another Mac. Keys, saved logins, channels, phones, backups and the Bots' computer are set up on that Mac.</p>}
        </nav>
        <div className="settings-body">
          {pane === "General" && <General state={state} save={save} onError={onError} openBot={openBot} />}
          {pane === "Auto Review" && <ReviewRules state={state} save={save} />}
          {pane === "Computer" && <Computer onError={onError} refresh={refresh} />}
          {pane === "Vault" && <Vault onError={onError} />}
          {pane === "Channels" && <Channels state={state} onError={onError} />}
          {pane === "Phone" && <Phone onError={onError} />}
          {pane === "Models & keys" && <Keys state={state} refresh={refresh} />}
          {pane === "Usage" && <Usage state={state} save={save} />}
          {pane === "Backups" && <Backups onError={onError} />}
        </div>
      </div>
    </Modal>
  );
}

const ZONES: string[] = (() => { try { return (Intl as any).supportedValuesOf("timeZone"); } catch { return []; } })();
/** Spell checking in the message boxes follows the setting. It is this window's own, like the theme through the door. */
export function applySpellcheck() { document.documentElement.dataset.spell = localStorage.getItem("botclaw.spellcheck") === "off" ? "off" : "on"; }

/** What a settings page is for, in a line or two; the rest of it opens. */
function About({ children, more }: { children: React.ReactNode; more: React.ReactNode }) {
  return <><p className="muted small">{children}</p><details className="how"><summary>How it works</summary><div className="muted small">{more}</div></details></>;
}

function Segmented<T extends string>({ value, options, onChange, name }: { value: T; options: [T, string][]; onChange: (v: T) => void; name: string }) {
  return <div className="seg" role="group" aria-label={name}>{options.map(([v, label]) => <button key={v} type="button" aria-pressed={value === v} className={value === v ? "active" : ""} onClick={() => onChange(v)}>{label}</button>)}</div>;
}

function General({ state, save, onError, openBot }: { state: State; save: (p: Partial<Settings>) => Promise<void>; onError: (m: string) => void; openBot: (id: string) => void }) {
  const [about, setAbout] = useState(state.settings.about_you);
  const [imported, setImported] = useState("");
  const [spell, setSpell] = useState(() => localStorage.getItem("botclaw.spellcheck") !== "off");
  const prompt = "List everything you know or have saved about me that would help another assistant work with me: my name, role, time zone, preferences for how I like work done, standing instructions, recurring projects and people. Plain bullet points, no passwords or other secrets.";
  return (
    <>
      <section>
        <h3>Appearance{state.limited ? <span className="muted small"> · this Mac only</span> : null}</h3>
        <div className="setting"><span>Theme</span><Segmented name="Theme" value={state.settings.theme} options={[["system", "Follow system"], ["light", "Light"], ["dark", "Dark"]]} onChange={(theme) => save({ theme })} /></div>
        <div className="setting"><span>Accent</span><Segmented name="Accent" value={state.settings.accent} options={[["bot", "Bot color"], ["neutral", "Neutral"]]} onChange={(accent) => save({ accent })} /></div>
      </section>
      <section>
        <h3>Time zone</h3>
        <p className="muted small">Daily and weekly routines keep this clock. A Bot can have its own, in its details.</p>
        <div className="setting"><span>Routines run by</span>
          <select value={state.settings.timezone ?? ""} onChange={(e) => save({ timezone: e.target.value })} aria-label="Time zone">
            <option value="">Auto-detect ({state.settings.mac_timezone || "this Mac's clock"})</option>
            {ZONES.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
          </select>
        </div>
      </section>
      <section>
        <h3>Writing</h3>
        <div className="setting"><span>Check spelling as you type</span><Segmented name="Check spelling as you type" value={spell ? "on" : "off"} options={[["on", "On"], ["off", "Off"]]} onChange={(v) => { localStorage.setItem("botclaw.spellcheck", v); setSpell(v === "on"); applySpellcheck(); }} /></div>
      </section>
      <section>
        <h3>About you</h3>
        <p className="muted small">A few facts every Bot should know: your name, role, time zone, how you like to be addressed. Bots read this when a conversation starts.</p>
        <textarea dir="auto" rows={4} value={about} onChange={(e) => setAbout(e.target.value)} placeholder="I'm Sam, a product manager in Berlin (CET). Keep reports short and lead with the decision." />
        <div className="row end"><button className="primary" disabled={about === state.settings.about_you} onClick={() => save({ about_you: about })}>Save</button></div>
      </section>
      {!state.limited && <section>
        <h3>Import memory</h3>
        <p className="muted small">Bring over what another assistant knows about you. Copy this prompt into it, then paste its answer below. Your primary Bot reads it and saves the durable facts.</p>
        <pre className="copyable">{prompt}</pre>
        <div><button onClick={() => { void navigator.clipboard.writeText(prompt); }}>Copy prompt</button></div>
        <textarea dir="auto" rows={4} value={imported} onChange={(e) => setImported(e.target.value)} placeholder="Paste the other assistant's answer here" />
        <div className="row end"><button className="primary" disabled={!imported.trim()} onClick={() => api("POST", "/api/import-memory", { text: imported }).then((r) => openBot(r.botId)).catch((e) => onError(e.message))}>Add to memory</button></div>
      </section>}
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
      <About more={<>
        <p>Low-risk actions go ahead; the rest show you a card. Your rules steer the check in plain words, and “Ask first” always wins. If the check fails or is unsure, you get the card.</p>
        <p>It lowers how often you are asked; it does not make risky actions safe.</p>
      </>}>For Bots with Auto Review switched on (under each Bot's Details), a model checks every action before it runs.</About>
      {rules.length === 0 && <p className="muted small">No rules yet. The built-in checks still apply: anything destructive, outward-facing, paid or security-related asks.</p>}
      {rules.map((r, i) => (
        <div className="line" key={i}>
          <span><span className={"pill " + (r.mode === "ask" ? "warn" : "ok")}>{r.mode === "ask" ? "Ask first" : "Allow automatically"}</span> {r.text}</span>
          <button className="link" onClick={() => save({ review_rules: rules.filter((_, j) => j !== i) })}>Remove</button>
        </div>
      ))}
      <form className="form" onSubmit={(e) => { e.preventDefault(); void save({ review_rules: [...rules, { mode, text: text.trim() }] }).then(() => setText("")); }}>
        <Segmented name="What the rule does" value={mode} options={[["ask", "Ask first"], ["allow", "Allow automatically"]]} onChange={setMode} />
        <textarea dir="auto" rows={2} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} required
          placeholder={mode === "ask" ? "Anything that touches the invoices folder" : "Reading and listing files in the workspace"} />
        <div className="row end"><span className="muted small">Up to 20 of each kind.</span><button className="primary" disabled={!text.trim() || count(mode) >= 20}>Add rule</button></div>
      </form>
    </section>
  );
}

function Computer({ onError, refresh }: { onError: (m: string) => void; refresh: () => Promise<void> }) {
  const run = (url: string, title: string, text: string, yes: string) => void sure(title, { text, yes, danger: true }).then((ok) => { if (ok) void api("POST", url, {}).then(refresh).catch((e) => onError(e.message)); });
  return (
    <>
      <section>
        <h3>Bots' computer</h3>
        <p className="muted small">Your Bots share one workspace folder on this Mac and one browser with its own profile. Shell commands are sandboxed to the workspace and cannot read the rest of your Mac.</p>
        <div className="setting"><span>Reset the workspace<br /><span className="muted small">Deletes every file your Bots made or you attached. Conversations, memory and Pages stay.</span></span>
          <button className="danger" onClick={() => run("/api/computer/reset", "Reset the workspace?", "Every file your Bots made and every file you attached is deleted. This can't be undone.", "Delete every file")}>Reset</button></div>
        <div className="setting"><span>Sign the Bots' browser out everywhere<br /><span className="muted small">Removes its cookies and saved sessions. Your own Chrome is not affected.</span></span>
          <button className="danger" onClick={() => run("/api/browser/signout", "Sign out everywhere?", "Your Bots' browser forgets every site it is signed in to. They ask you again when they need one.", "Sign out")}>Sign out</button></div>
      </section>
    </>
  );
}

function Channels({ state, onError }: { state: State; onError: (m: string) => void }) {
  const [st, setSt] = useState<any>(null);
  const [tg, setTg] = useState({ token: "" });
  const [sl, setSl] = useState({ appToken: "", botToken: "" });
  const [em, setEm] = useState<any>(null);
  const load = () => api("GET", "/api/channels").then((r) => { setSt(r); setEm((cur: any) => cur ?? { imapHost: r.email.imapHost, imapPort: r.email.imapPort, smtpHost: r.email.smtpHost, smtpPort: r.email.smtpPort, user: r.email.user, password: "", allowFrom: r.email.allowFrom, authServer: r.email.authServer }); }).catch((e) => onError(e.message));
  useEffect(() => { void load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, []); // eslint-disable-line
  if (!st || !em) return <Loading rows={4} />;
  const put = (kind: string, body: unknown) => api("PUT", `/api/channels/${kind}`, body).then(setSt).catch((e) => onError(e.message));
  const botPick = (kind: string, value: string) => (
    <label className="field">Bot that answers
      <select value={value} onChange={(e) => put(kind, { botId: e.target.value })}>
        <option value="">Primary Bot</option>{state.bots.map((b) => <option key={b.id} value={b.id}>{b.name.trim()}</option>)}
      </select>
    </label>
  );
  const head = (title: string, c: any) => (<>
    <div className="row between">
      <strong>{title}</strong>
      <span className="row">
        {!(c.configured && c.enabled) ? <span className="pill">Off</span> : c.error ? <span className="pill bad">Not working</span> : !c.works ? <span className="pill">Checking…</span>
          : <span className={"pill " + (c.paired ? "ok" : "warn")}>{c.paired ? "Connected" : "Not paired yet"}</span>}
      </span>
    </div>
    {c.configured && c.enabled && c.error && <p className="error small" role="status">{c.error}</p>}
  </>);
  const pairing = (kind: "telegram" | "slack", c: any, where: string) => c.configured && !c.paired && (
    c.pairCode
      ? <div className="note">Send this code to your bot {where} within 10 minutes: <code className="code-big">{c.pairCode}</code></div>
      : <div><button className="primary" onClick={() => api("POST", `/api/channels/${kind}/pair`, {}).then(load).catch((e) => onError(e.message))}>Start pairing</button></div>
  );
  const controls = (kind: string, c: any) => c.configured && (
    <div className="row">
      <button onClick={() => put(kind, { enabled: !c.enabled })}>{c.enabled ? "Turn off" : "Turn on"}</button>
      <button className="danger" onClick={() => void sure("Remove this channel?", { text: "Its saved tokens or password are deleted too.", yes: "Remove", danger: true }).then((ok) => { if (ok) void api("DELETE", `/api/channels/${kind}`).then(setSt).catch((e) => onError(e.message)); })}>Remove</button>
    </div>
  );
  return (
    <>
      <section>
        <h3>Channels</h3>
        <About more={<>
          <p>A message from a paired chat or an approved address counts as coming from you, so each channel only listens to one sender. Start a message with @Name to pick a Bot.</p>
          <p>Approvals and sign-ins are never done over a channel: the Bot tells you it is waiting and you answer in the app. Channels work only while KodeBots is running.</p>
        </>}>Talk to your Bots from outside this app. None of these has been tried against the real service yet.</About>
      </section>
      <section className="card">
        {head("Telegram", st.telegram)}
        <p className="muted small">Create a bot with Telegram's @BotFather and paste its token. KodeBots then pairs with your private chat using a one-time code.</p>
        <form className="row" onSubmit={(e) => { e.preventDefault(); void put("telegram", { token: tg.token, enabled: true }).then(() => setTg({ token: "" })); }}>
          <input type="password" autoComplete="off" placeholder={st.telegram.configured ? "Replace bot token" : "Bot token"} value={tg.token} onChange={(e) => setTg({ token: e.target.value })} required aria-label="Telegram bot token" />
          <button className="primary">Save</button>
        </form>
        {pairing("telegram", st.telegram, "in Telegram")}
        {st.telegram.configured && botPick("telegram", st.telegram.botId)}
        {controls("telegram", st.telegram)}
      </section>
      <section className="card">
        {head("Slack", st.slack)}
        <p className="muted small">Create a Slack app with Socket Mode on, the <code>im:history</code>, <code>chat:write</code> and <code>files:read</code> bot scopes (the last one lets your Bots take the photos and files you send), and the <code>message.im</code> event. Paste its app-level token (xapp-…) and bot token (xoxb-…), then pair by sending the code in a direct message to the app.</p>
        <form className="form" onSubmit={(e) => { e.preventDefault(); void put("slack", { ...sl, enabled: true }).then(() => setSl({ appToken: "", botToken: "" })); }}>
          <div className="two">
            <input type="password" autoComplete="off" placeholder={st.slack.configured ? "Replace app-level token" : "App-level token"} value={sl.appToken} onChange={(e) => setSl({ ...sl, appToken: e.target.value })} required={!st.slack.configured} aria-label="Slack app-level token" />
            <input type="password" autoComplete="off" placeholder={st.slack.configured ? "Replace bot token" : "Bot token"} value={sl.botToken} onChange={(e) => setSl({ ...sl, botToken: e.target.value })} required={!st.slack.configured} aria-label="Slack bot token" />
          </div>
          <div className="row end"><button className="primary">Save</button></div>
        </form>
        {pairing("slack", st.slack, "as a direct message in Slack")}
        {st.slack.configured && botPick("slack", st.slack.botId)}
        {controls("slack", st.slack)}
      </section>
      <section className="card">
        {head("Email", st.email)}
        <p className="muted small">
          Give your Bots a mailbox of their own (not your personal one: KodeBots marks everything in it as read). Mail is accepted only from the addresses you list,
          and only when the mail provider confirms it really came from that address's domain. Replies go back to the same address. Checked once a minute.
        </p>
        <form className="form" onSubmit={(e) => { e.preventDefault(); void put("email", { ...em, imapPort: Number(em.imapPort), smtpPort: Number(em.smtpPort), enabled: true }).then(() => setEm({ ...em, password: "" })); }}>
          <div className="two">
            <label>IMAP server<input value={em.imapHost} onChange={(e) => setEm({ ...em, imapHost: e.target.value })} placeholder="imap.example.com" required /></label>
            <label>IMAP port<input type="number" value={em.imapPort} onChange={(e) => setEm({ ...em, imapPort: e.target.value })} required /></label>
          </div>
          <div className="two">
            <label>SMTP server<input value={em.smtpHost} onChange={(e) => setEm({ ...em, smtpHost: e.target.value })} placeholder="smtp.example.com" required /></label>
            <label>SMTP port<input type="number" value={em.smtpPort} onChange={(e) => setEm({ ...em, smtpPort: e.target.value })} required /></label>
          </div>
          <div className="two">
            <label>Mailbox address<input value={em.user} autoComplete="off" onChange={(e) => setEm({ ...em, user: e.target.value })} placeholder="bots@example.com" required /></label>
            <label>Password or app password<input type="password" autoComplete="new-password" value={em.password} onChange={(e) => setEm({ ...em, password: e.target.value })} placeholder={st.email.configured ? "Leave blank to keep" : ""} required={!st.email.configured} /></label>
          </div>
          <label>Accept mail only from (your own addresses, comma-separated)<input value={em.allowFrom} onChange={(e) => setEm({ ...em, allowFrom: e.target.value })} placeholder="you@example.com" required /></label>
          <details>
            <summary className="muted small">Advanced</summary>
            <label className="field">Name your mail provider signs its sender checks with
              <input value={em.authServer ?? ""} onChange={(e) => setEm({ ...em, authServer: e.target.value })} placeholder="Only if mail from you is being ignored, e.g. mx.example.com" /></label>
          </details>
          <div className="row end"><button className="primary">Save</button></div>
        </form>
        {st.email.configured && botPick("email", st.email.botId)}
        {controls("email", st.email)}
      </section>
      <section className="card">
        <div className="row between"><strong>WhatsApp</strong><span className="pill">Not built</span></div>
        <p className="muted small">Skipped for now. WhatsApp's official route needs a business number and a public web address for this Mac; the unofficial route links your personal account and can get it banned.</p>
      </section>
    </>
  );
}

const groups4 = (hex: string) => hex.toUpperCase().match(/.{1,4}/g)?.join(" ") ?? "";

function Phone({ onError }: { onError: (m: string) => void }) {
  const [st, setSt] = useState<any>(null);
  const [pair, setPair] = useState<any>(null);
  const load = () => api("GET", "/api/phone").then(setSt).catch((e) => onError(e.message));
  useEffect(() => { void load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, []); // eslint-disable-line
  // Once a new phone shows up in the list, the pairing code has been used.
  const count = st?.devices.length ?? 0;
  useEffect(() => { setPair(null); }, [count]);
  if (!st) return <Loading rows={4} />;
  return (
    <>
      <section>
        <h3>Phone</h3>
        <About more={<>
          <p>It is a separate, encrypted door that only paired phones can use, at home over your own network, and from away if you set that up below.</p>
          <p>A phone can chat with your Bots and groups, send them photos and files, answer approval cards (allow once or deny) and sign-in forms, look at a Bot's browser and the workspace, and create, set up or delete Bots, routines and Pages. It can also read usage and change what Bots are told about you, the daily cap and your Auto Review rules.</p>
          <p>The phone app asks for Face ID before it deletes a Bot, lets one reach more, or sends a login. Your keys, the vault, adding connectors or channels, pairing and this Mac's appearance stay on the Mac.</p>
          <p>Another Mac can pair through the same door, and its KodeBots app then shows these Bots with the same limits.</p>
        </>}>Use your Bots from the KodeBots iPhone app, or from another Mac. They keep working here.</About>
        <div className="setting">
          <span>Phone access<br /><span className="muted small">{st.listening ? `On. Listening at ${st.address || "this Mac"}, port ${st.port}.` : "Off. Nothing outside this Mac can reach KodeBots."}</span></span>
          <input type="checkbox" role="switch" checked={st.enabled} aria-label="Phone access" onChange={(e) => api("PUT", "/api/phone", { enabled: e.target.checked }).then(setSt).catch((er) => onError(er.message))} />
        </div>
      </section>
      {st.listening && (
        <section>
          <h3>Away from home</h3>
          {st.remote.host ? (
            <>
              <p className="muted small">
                A phone that was paired at home can also reach this Mac from anywhere, through your Cloudflare tunnel at <code>{st.remote.host}</code>. It needs that phone's own key, exactly as at home, and a phone can never be paired this way.
                Unlike at home, Cloudflare carries the traffic and could read it.
              </p>
              <div className="setting">
                <span>Reachable from away<br /><span className="muted small">{!st.remote.enabled ? "Off. Phones reach this Mac at home only."
                  : !st.remote.listening ? "On, but this Mac's side could not start. Look in the log." : st.remote.connected ? "On. The tunnel is connected."
                  : "On, but the tunnel is not running. In Terminal: scripts/tunnel.sh on"}</span></span>
                <input type="checkbox" role="switch" checked={st.remote.enabled} aria-label="Reachable from away" onChange={(e) => api("PUT", "/api/phone", { remote: e.target.checked }).then(setSt).catch((er) => onError(er.message))} />
              </div>
            </>
          ) : (
            <p className="muted small">Not set up: phones reach this Mac on your own network only. To open it through a Cloudflare tunnel on a domain of yours, run <code>scripts/tunnel.sh setup bots.your-domain.com</code> in Terminal.</p>
          )}
        </section>
      )}
      {st.listening && (
        <section>
          <h3>Notifications</h3>
          {st.push ? (
            <p className="muted small">
              Set up. A phone with Notifications switched on in its own settings is told when a Bot finishes or is waiting for you, even while the app is closed, unless you are here in this window.
              Each Bot has its own Notifications switch too. A notification goes through Apple, so it carries only the Bot's name and a few fixed words, never what the Bot wrote.
            </p>
          ) : (
            <p className="muted small">Not set up: a phone hears from this Mac only while the app is open. To notify phones with the app closed, make a push key in your Apple Developer account and run <code>scripts/push.sh setup ~/Downloads/AuthKey_XXXXXXXXXX.p8</code> in Terminal.</p>
          )}
        </section>
      )}
      {st.listening && (
        <section>
          <h3>Paired phones and Macs</h3>
          {st.devices.length === 0 && <p className="muted small">None yet.</p>}
          {st.devices.map((d: any) => (
            <div className="line" key={d.id}>
              <span>{d.name} <span className="muted small">{d.kind === "mac" ? "· Mac " : ""}· last seen {new Date(d.last_seen).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}{d.notified ? " · notifications on" : ""}</span></span>
              <button className="link" onClick={() => void sure(`Remove ${d.name}?`, { text: "It stops working right away and would have to be paired again.", yes: "Remove", danger: true }).then((ok) => { if (ok) void api("DELETE", `/api/phone/devices/${d.id}`).then(setSt).catch((e) => onError(e.message)); })}>Remove</button>
            </div>
          ))}
          {pair ? (
            <div className="pairing">
              <div className="qr" dangerouslySetInnerHTML={{ __html: pair.qr }} />
              <div className="form">
                <p className="small">In the iPhone app, scan this code, or type these in (on another Mac too). The code works once, for 10 minutes, and only with the phone on the same Wi-Fi as this Mac.</p>
                <div className="kv"><span className="muted">Mac address</span><code>{pair.host}</code></div>
                <div className="kv"><span className="muted">Port</span><code>{pair.port}</code></div>
                <div className="kv"><span className="muted">Pairing code</span><code className="code-big">{pair.code}</code></div>
                <div className="kv"><span className="muted">Check code</span><code>{groups4(pair.fp.slice(0, 16))}</code></div>
                <p className="muted small">When you type the details in, the phone or Mac shows a short check code. Only continue if it matches the one above: that proves it reached this Mac and not something pretending to be it.</p>
                <p className="small"><strong>For another Mac:</strong> in the KodeBots app on that Mac, choose KodeBots menu → Connect to Another Mac… and type in the address, port and pairing code, then compare the check code. Or copy this pairing text and paste it there instead. That Mac then shows these Bots, with the same limits as a phone.</p>
                <pre className="copyable">{pairingText(pair)}</pre>
                <div className="row"><button onClick={() => { void navigator.clipboard.writeText(pairingText(pair)); }}>Copy pairing text</button><button onClick={() => setPair(null)}>Done</button></div>
              </div>
            </div>
          ) : (
            <div><button className="primary" onClick={() => api("POST", "/api/phone/pair", {}).then(setPair).catch((e) => onError(e.message))}>Pair a phone or Mac</button></div>
          )}
        </section>
      )}
    </>
  );
}

/** What another Mac's KodeBots app pastes to pair: the same details the QR code holds, and the certificate's full fingerprint. */
const pairingText = (p: { host: string; port: number; fp: string; code: string }) => JSON.stringify({ host: p.host, port: p.port, fp: p.fp, code: p.code });

type LoginRow = { id: string; site: string; username: string; hint: string };

function Vault({ onError }: { onError: (m: string) => void }) {
  const [logins, setLogins] = useState<LoginRow[]>([]);
  const blank = { site: "", username: "", password: "", hint: "" };
  const [f, setF] = useState(blank);
  const [replacing, setReplacing] = useState<{ id: string; password: string } | null>(null);
  const load = () => api("GET", "/api/vault").then((r) => setLogins(r.logins)).catch((e) => onError(e.message));
  useEffect(() => { void load(); }, []); // eslint-disable-line
  const act = (p: Promise<unknown>) => p.then(load).catch((e) => onError(e.message));
  return (
    <section>
      <h3>Vault</h3>
      <About more={<>
        <p>When a Bot reaches a sign-in page it asks to sign in, you approve the site and account on a card, and the app types the login into the page. A login is only ever filled on the exact site it was saved for, over https.</p>
        <p>Passwords are stored encrypted and cannot be shown again, only replaced.</p>
      </>}>Logins your Bots can use in their browser. A Bot never sees a saved password, but every Bot with the browser switched on can ask to use every login.</About>
      {logins.length === 0 && <p className="muted small">No logins saved yet.</p>}
      {logins.map((l) => (
        <div className="card" key={l.id}>
          <div className="row between">
            <span className="catalog-text"><strong>{l.site}</strong><span className="muted small">{l.username}{l.hint ? ` · ${l.hint}` : ""}</span></span>
            <span className="row">
              <button onClick={() => setReplacing(replacing?.id === l.id ? null : { id: l.id, password: "" })}>Replace password</button>
              <button className="danger" onClick={() => void sure(`Remove the login for ${l.site}?`, { text: "Your Bots can no longer sign in there with it.", yes: "Remove", danger: true }).then((ok) => { if (ok) void act(api("DELETE", `/api/vault/${l.id}`)); })}>Remove</button>
            </span>
          </div>
          {replacing?.id === l.id && (
            <form className="row" onSubmit={(e) => { e.preventDefault(); void act(api("PATCH", `/api/vault/${l.id}`, { password: replacing.password })).then(() => setReplacing(null)); }}>
              <input type="password" autoComplete="off" placeholder="New password" value={replacing.password} onChange={(e) => setReplacing({ ...replacing, password: e.target.value })} required aria-label="New password" />
              <button className="primary">Replace value</button>
            </form>
          )}
        </div>
      ))}
      <h3>New login</h3>
      <form className="form" onSubmit={(e) => { e.preventDefault(); void act(api("POST", "/api/vault", f)).then(() => setF(blank)); }}>
        <div className="two">
          <label>Website<input value={f.site} onChange={(e) => setF({ ...f, site: e.target.value })} placeholder="example.com" required /></label>
          <label>Username or email<input value={f.username} autoComplete="off" onChange={(e) => setF({ ...f, username: e.target.value })} required /></label>
        </div>
        <div className="two">
          <label>Password<input type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required /></label>
          <label>Hints<input value={f.hint} onChange={(e) => setF({ ...f, hint: e.target.value })} placeholder="For work purchases" /></label>
        </div>
        <div className="row end"><button className="primary">Save login</button></div>
      </form>
    </section>
  );
}

/** Which image model makes pictures when a Bot is asked for one. They are made at OpenRouter, with its key. */
function PictureModel({ hasKey }: { hasKey: boolean }) {
  const [info, setInfo] = useState<{ model: string; fallback: string; models: { id: string; name: string }[] } | null>(null);
  const [err, setErr] = useState("");
  const load = () => api("GET", "/api/images").then(setInfo).catch((e) => setErr(e.message));
  useEffect(() => { void load(); }, [hasKey]);
  const choose = (model: string) => api("PUT", "/api/images", { model }).then(load).catch((e) => setErr(e.message));
  const listed = info?.models.some((m) => m.id === info.model);
  return (
    <>
      <h3>Pictures</h3>
      <p className="muted small">A Bot can create a picture when you ask for one. It is made by an image model at OpenRouter, with the OpenRouter key above, and each picture is charged to your OpenRouter account. The Bot asks for your OK before each one.</p>
      <div className="provider">
        <div><strong>Image model</strong><div className="muted small clamp1">{!hasKey ? "Needs an OpenRouter key" : info?.model === "off" ? "Bots cannot create pictures" : "OpenRouter"}</div></div>
        <span className={"pill" + (hasKey && info && info.model !== "off" ? " ok" : "")}>{!hasKey ? "No key" : info?.model === "off" ? "Off" : "On"}</span>
        <select value={info?.model ?? ""} disabled={!info} onChange={(e) => void choose(e.target.value)} aria-label="Image model">
          <option value="off">Off</option>
          {info && !listed && info.model !== "off" && <option value={info.model}>{info.model}</option>}
          {info?.models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        <span /><span />
      </div>
      {err && <p className="error">{err}</p>}
    </>
  );
}

function Keys({ state, refresh }: { state: State; refresh: () => Promise<void> }) {
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [custom, setCustom] = useState({ name: "", base_url: "" });
  const [err, setErr] = useState("");
  const guard = (p: Promise<unknown>) => p.then(refresh).catch((e) => setErr(e.message));
  // The provider is asked about a key before it is saved: what it says stands under the box the key was pasted in.
  const [asking, setAsking] = useState("");
  const [said, setSaid] = useState<{ id: string; text: string; bad?: boolean } | null>(null);
  const save = async (p: State["providers"][number]) => {
    const key = keys[p.id]?.trim();
    if (!key || asking) return;
    setAsking(p.id); setSaid(null);
    try {
      const { checked } = await api("PUT", `/api/providers/${p.id}/key`, { key });
      setKeys((k) => ({ ...k, [p.id]: "" }));
      setSaid({ id: p.id, text: checked ? `Saved. ${p.name} accepts this key.` : "Saved, but not checked: the first message will show whether it works." });
      await refresh();
    } catch (e: any) { setSaid({ id: p.id, text: e.message, bad: true }); }
    setAsking("");
  };
  const removeProvider = async (p: State["providers"][number]) => {
    setSaid(null);
    if (!await sure(`Remove “${p.name}”?`, { text: p.hasKey ? "Its address and its key go." : "Its address goes.", yes: "Remove", danger: true })) return;
    await api("DELETE", `/api/providers/${p.id}`).then(refresh).catch((e) => setSaid({ id: p.id, text: e.message, bad: true }));
  };
  return (
    <section>
      <h3>Models &amp; keys</h3>
      <p className="muted small">Each Bot picks its own provider and model. Keys are stored encrypted on this Mac, with the encryption key in your macOS Keychain. They are never shown again, never sent to a model, and Bots cannot read them.</p>
      {state.providers.filter((p) => p.kind !== "mock").map((p) => (
        <div className="provider" key={p.id}>
          <div><strong>{p.name}</strong><div className="muted small clamp1">{p.base_url ?? "Official Claude API"}</div></div>
          <span className={"pill" + (p.hasKey ? " ok" : "")}>{p.hasKey ? "Key saved" : p.id === "ollama" ? "No key needed" : "No key"}</span>
          <input type="password" autoComplete="off" placeholder={p.hasKey ? "Replace key" : p.id === "ollama" ? "Only if yours has one" : "Paste API key"} value={keys[p.id] ?? ""} onChange={(e) => setKeys({ ...keys, [p.id]: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") void save(p); }} aria-label={`API key for ${p.name}`} />
          <button disabled={!keys[p.id]?.trim() || !!asking} onClick={() => void save(p)}>{asking === p.id ? "Checking…" : "Save"}</button>
          {p.added ? <button aria-label={`Remove ${p.name}`} onClick={() => void removeProvider(p)}>Remove</button>
            : p.hasKey ? <button aria-label={`Remove the key for ${p.name}`} onClick={() => { setSaid(null); void guard(api("PUT", `/api/providers/${p.id}/key`, { key: "" })); }}>Remove</button> : <span />}
          {said?.id === p.id && <p className={"small provider-said " + (said.bad ? "error" : "muted")} role="status">{said.text}</p>}
        </div>
      ))}
      <PictureModel hasKey={!!state.providers.find((p) => p.id === "openrouter")?.hasKey} />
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

type UsageRow = { bot_id: string; name: string | null; day: string; input: number; output: number; cached: number; calls: number; cost: number; unpriced: number };
type UsageData = { cap: number; today: number; todayTokens: number; rows: UsageRow[]; prices: { model: string; provider: string; price: { input: number; output: number } | null }[] };

function Usage({ state, save }: { state: State; save: (p: Partial<Settings>) => Promise<void> }) {
  const [data, setData] = useState<UsageData | null>(null);
  const [cap, setCap] = useState(String(state.settings.daily_cap_usd));
  const [roll, setRoll] = useState(String(state.settings.rollover_tokens));
  const [prices, setPrices] = useState<Record<string, { input: string; output: string }>>({});
  useEffect(() => {
    void api("GET", "/api/usage").then((d: UsageData) => {
      setData(d);
      setPrices(Object.fromEntries(d.prices.map((p) => [p.model, { input: p.price ? String(p.price.input) : "", output: p.price ? String(p.price.output) : "" }])));
    });
  }, [state.settings.daily_cap_usd, state.settings.model_prices]);
  const byBot = useMemo(() => {
    const m = new Map<string, { id: string; name: string; cost: number; tokens: number; calls: number; unpriced: number }>();
    for (const r of data?.rows ?? []) {
      const e = m.get(r.bot_id) ?? { id: r.bot_id, name: r.name ?? "Deleted Bot", cost: 0, tokens: 0, calls: 0, unpriced: 0 };
      e.cost += r.cost; e.tokens += r.input + r.output + r.cached; e.calls += r.calls; e.unpriced += r.unpriced;
      m.set(r.bot_id, e);
    }
    return [...m.values()].sort((a, b) => b.cost - a.cost || b.tokens - a.tokens);
  }, [data]);
  const byDay = useMemo(() => {
    if (!data?.rows.length) return [];
    // All seven days, so that a day without work is seen as one.
    const m = new Map<string, number>();
    for (let i = 6; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); m.set(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`, 0); }
    for (const r of data.rows) m.set(r.day, (m.get(r.day) ?? 0) + r.cost);
    return [...m].sort((a, b) => a[0].localeCompare(b[0]));
  }, [data]);
  const week = byDay.reduce((sum, [, c]) => sum + c, 0);
  const max = Math.max(0.0001, ...byBot.map((b) => b.cost));
  const maxDay = Math.max(0.0001, ...byDay.map(([, c]) => c));
  const unpriced = byBot.reduce((sum, b) => sum + b.unpriced, 0);
  const share = data && data.cap > 0 ? data.today / data.cap : 0;
  const dayName = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString([], { weekday: "short" });
  const priceDraft = () => Object.fromEntries(Object.entries(prices).filter(([, p]) => p.input !== "" && p.output !== "").map(([m, p]) => [m, { input: Number(p.input), output: Number(p.output) }]));
  return (
    <section>
      <h3>Usage</h3>
      <p className="muted small">What your Bots' model calls cost at the providers' list prices, worked out by KodeBots from the tokens each call used. Your provider bills you; KodeBots adds nothing. The provider's own bill is the final word.</p>
      {data && (
        <div className="spend">
          <div><span className="muted small">Today</span><strong>{dollars(data.today)}</strong>
            {data.cap > 0 && <span className={"small " + (share >= 0.8 ? "warn" : "muted")}>{Math.round(share * 100)}% of the {dollars(data.cap)} cap</span>}</div>
          <div><span className="muted small">Last 7 days</span><strong>{dollars(week)}</strong><span className="muted small">{n(data.todayTokens)} tokens today</span></div>
        </div>
      )}
      {byDay.length > 0 && (
        <div className="day-bars" role="group" aria-label="Spending by day">
          {byDay.map(([d, c]) => (
            <div key={d} className="day-bar" title={`${d}: ${dollars(c)}`}>
              <span className="muted small">{dollars(c)}</span>
              <span className="bar-v"><span style={{ height: `${c ? Math.max(2, (c / maxDay) * 100) : 0}%` }} /></span>
              <span className="muted small">{dayName(d)}</span>
            </div>
          ))}
        </div>
      )}
      <h3>Last 7 days by Bot</h3>
      {byBot.length === 0 && <p className="muted small">No usage yet.</p>}
      {byBot.map((b) => (
        <div className="usage-row" key={b.id}>
          <span className="clamp1">{b.name}</span>
          <span className="bar"><span style={{ width: `${(b.cost / max) * 100}%` }} /></span>
          <span className="muted">{dollars(b.cost)} · {n(b.tokens)} tokens · {b.calls} call{b.calls === 1 ? "" : "s"}</span>
        </div>
      ))}
      {unpriced > 0 && <p className="muted small">{n(unpriced)} tokens were used by models without a price, so they are not in these totals or the cap. Give their prices below. Until then they have a cap of their own: unattended work stops for the day after 2,000,000 such tokens.</p>}
      <h3>Limits</h3>
      <div className="setting">
        <span>Daily spending cap for unattended work, in dollars<br /><span className="muted small">For all Bots together. Once today's spending reaches it, routines, webhooks and Bot-to-Bot work stop until tomorrow. Messages you send yourself are never blocked. At 80% your phone is told. 0 means no cap.</span></span>
        <span className="row"><input type="number" min={0} step={0.5} value={cap} onChange={(e) => setCap(e.target.value)} aria-label="Daily spending cap in dollars" style={{ width: 100, flex: "none" }} />
          <button disabled={cap === "" || Number(cap) === state.settings.daily_cap_usd} onClick={() => save({ daily_cap_usd: Number(cap) })}>Save</button></span>
      </div>
      <div className="setting">
        <span>Start a fresh conversation after<br /><span className="muted small">Every message re-sends the conversation so far. Past this size the Bot writes itself a summary and continues in a new conversation, so cost per message stops growing. 0 turns this off.</span></span>
        <span className="row"><input type="number" min={0} step={10000} value={roll} onChange={(e) => setRoll(e.target.value)} aria-label="Rollover size in tokens" style={{ width: 130, flex: "none" }} />
          <button disabled={Number(roll) === state.settings.rollover_tokens} onClick={() => save({ rollover_tokens: Number(roll) })}>Save</button></span>
      </div>
      {data && data.prices.length > 0 && (
        <>
          <h3>Prices of other models</h3>
          <p className="muted small">Claude prices are built in, and local models cost nothing. For these, give the provider's price in dollars per million tokens, for input and for output.</p>
          {data.prices.map((p) => (
            <div className="setting" key={p.model}>
              <span><code>{p.model}</code> <span className="muted small">· {state.providers.find((x) => x.id === p.provider)?.name ?? p.provider}</span></span>
              <span className="row">
                <input type="number" min={0} step={0.01} placeholder="Input" disabled={door.limited} value={prices[p.model]?.input ?? ""} onChange={(e) => setPrices({ ...prices, [p.model]: { ...prices[p.model], input: e.target.value } })} aria-label={`Input price for ${p.model}`} style={{ width: 90, flex: "none" }} />
                <input type="number" min={0} step={0.01} placeholder="Output" disabled={door.limited} value={prices[p.model]?.output ?? ""} onChange={(e) => setPrices({ ...prices, [p.model]: { ...prices[p.model], output: e.target.value } })} aria-label={`Output price for ${p.model}`} style={{ width: 90, flex: "none" }} />
              </span>
            </div>
          ))}
          {door.limited
            ? <p className="muted small">Prices are set on the Mac that runs KodeBots.</p>
            : <div className="row end"><button onClick={() => save({ model_prices: priceDraft() })}>Save prices</button></div>}
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- Backups

type BackupRow = { name: string; ts: number; bytes: number; reason: string };
type BackupState = { dir: string; busy: boolean; error: { ts: number; message: string } | null; keepDays: number; backups: BackupRow[] };
const mb = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const when = (ts: number) => new Date(ts).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function Backups({ onError }: { onError: (m: string) => void }) {
  const [st, setSt] = useState<BackupState | null>(null);
  const [working, setWorking] = useState(false);
  const load = () => api("GET", "/api/backups").then(setSt).catch((e) => onError(e.message));
  useEffect(() => { void load(); }, []); // eslint-disable-line
  const now = () => { setWorking(true); void api("POST", "/api/backups", {}).then(setSt).catch((e) => { onError(e.message); void load(); }).finally(() => setWorking(false)); };
  const reveal = (name?: string) => void api("POST", "/api/backups/reveal", name ? { name } : {}).catch((e) => onError(e.message));
  const last = st?.backups[0];
  return (
    <section>
      <h3>Backups</h3>
      <About more={<>
        <p>A backup holds your Bots, chats, memory, routines, Pages and settings, the saved keys (still encrypted), the Apple push key, the tunnel sign-in, the phone certificate and the Bots' workspace. The browser's cookies are kept, but not the rest of its profile.</p>
        <p>Backups older than {st?.keepDays ?? 7} days are removed, but the newest three are always kept.</p>
      </>}>Every night KodeBots copies your Bots, chats, files and settings into a dated folder on this Mac, outside the app's own folder.</About>
      <div className="setting">
        <span>Last backup<br /><span className="muted small">{last ? `${when(last.ts)} · ${mb(last.bytes)}${last.reason === "manual" ? " · made by you" : ""}` : "None yet. The first one is made about a minute after KodeBots starts."}</span></span>
        <span className="row">
          <button onClick={() => reveal()}>Show in Finder</button>
          <button className="primary" disabled={working || st?.busy} onClick={now}>{working || st?.busy ? "Backing up…" : "Back up now"}</button>
        </span>
      </div>
      {st?.error && (!last || st.error.ts > last.ts) && <p className="error">The last backup failed ({when(st.error.ts)}): {st.error.message}</p>}
      {st && st.backups.length > 0 && <h3>Kept</h3>}
      {st?.backups.map((b) => (
        <div className="line" key={b.name}>
          <span>{when(b.ts)} <span className="muted small">· {mb(b.bytes)}{b.reason === "manual" ? " · made by you" : ""}</span></span>
          <button className="link" onClick={() => reveal(b.name)}>Show</button>
        </div>
      ))}
      {st && <p className="muted small">Kept in <code>{st.dir}</code>. To restore one, see the “HOW TO RESTORE” note inside it. Saved keys in a backup open only on this Mac, because their key is in this Mac's Keychain.</p>}
    </section>
  );
}
