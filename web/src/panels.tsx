import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { api, door, upload, type Bot, type Detail, type PageVersion, type Routine, type State } from "./api.ts";
import { ask } from "./chat.tsx";
import { askText, sure } from "./ask-box.tsx";
import { KeptFiles } from "./kept.tsx";
import { OnlyReads } from "./connectors.tsx";
import { addComment, describePart, useComments } from "./comments.ts";
import { DAYS } from "./schedule-words.ts";
import { buttonsIn, isCall, liveFingerprint, livesIn, type PageButton } from "./page-button.ts";
import { Avatar, COLORS, FilePreview, Icon, LiveContext, Loading, Menu, Md, Modal, liveKey, type LiveShown, SHAPES, ShowInFinder, Toggle, Viewer, dollars, fileSize, imageUrl, timeLabel, useAutoGrow } from "./ui.tsx";

export type PanelTab = "computer" | "pages" | "library" | "details";
type Common = { bot: Bot; detail: Detail; state: State; refresh: () => Promise<void>; onError: (m: string) => void };

const TAB_NAMES: Record<PanelTab, string> = { computer: "Computer", pages: "Pages", library: "Library", details: "Details" };
export function RightPanel({ tab, setTab, tick, pageId, onPageOpened, ...p }: Common & { tab: PanelTab; setTab: (t: PanelTab | null) => void; tick: number; pageId?: string | null; onPageOpened?: () => void }) {
  // A Page picked in the Library opens in the Pages tab.
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <aside className="panel" aria-label="This Bot">
      <h2 className="heard-only">{TAB_NAMES[tab]}</h2>
      <div className="tabs">
        {(["computer", "pages", "library", "details"] as const).map((t) => (
          <button key={t} aria-pressed={tab === t} className={tab === t ? "active" : ""} onClick={() => setTab(t)}>{TAB_NAMES[t]}</button>
        ))}
        <button className="round quiet close" onClick={() => setTab(null)} aria-label="Close panel"><Icon name="x" /></button>
      </div>
      {tab === "computer" ? <ComputerTab {...p} tick={tick} />
        : tab === "pages" ? <PagesTab key={p.bot.id} {...p} openId={pageId ?? picked} onOpened={() => { setPicked(null); onPageOpened?.(); }} />
        : tab === "library" ? <LibraryTab key={p.bot.id} {...p} openPage={(id) => { setPicked(id); setTab("pages"); }} />
        : <DetailsTab key={p.bot.id} {...p} />}
    </aside>
  );
}

// ---------------------------------------------------------------- Library

type LibraryEntry = { key: string; kind: "page" | "image" | "file" | "link"; title: string; ts: number; pinned: boolean; pageId?: string; shared?: boolean; path?: string; url?: string; size?: number };
const LIB_FILTERS = [["all", "All"], ["page", "Pages"], ["image", "Media"], ["link", "Links"], ["file", "Files"], ["pinned", "Pinned"]] as const;
const LIB_ICON = { page: "file", image: "image", file: "file", link: "link" } as const;
const SHOWN = 5;

/** Everything this Bot has made, in one list by when: Pages, pictures, files and the links in its answers. */
function LibraryTab({ bot, detail, onError, openPage }: Common & { openPage: (id: string) => void }) {
  const [entries, setEntries] = useState<LibraryEntry[] | null>(null);
  const [filter, setFilter] = useState<(typeof LIB_FILTERS)[number][0]>("all");
  const [more, setMore] = useState<Record<string, boolean>>({});
  const [picture, setPicture] = useState<string | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const load = () => api("GET", `/api/bots/${bot.id}/library`).then((r) => setEntries(r.entries)).catch((e) => onError(e.message));
  // Read again when the Bot has finished something: a new message, a Page written or changed.
  const stamp = `${detail.items.length}.${detail.items[detail.items.length - 1]?.id ?? ""}.${detail.pages.map((p) => p.updated).join()}`;
  useEffect(() => { const t = setTimeout(load, entries ? 600 : 0); return () => clearTimeout(t); }, [stamp]); // eslint-disable-line

  const shown = useMemo(() => (entries ?? []).filter((e) => filter === "all" || (filter === "pinned" ? e.pinned : e.kind === filter)), [entries, filter]);
  const groups = useMemo(() => {
    const day = new Date(); day.setHours(0, 0, 0, 0);
    const today = day.getTime(), week = today - 6 * 86_400_000;
    const out: [string, LibraryEntry[]][] = [["Pinned", []], ["Today", []], ["This week", []], ["Older", []]];
    for (const e of shown) out[e.pinned && filter !== "pinned" ? 0 : e.ts >= today ? 1 : e.ts >= week ? 2 : 3][1].push(e);
    return out.filter(([, list]) => list.length);
  }, [shown, filter]);
  const pictures = useMemo(() => shown.filter((e) => e.kind === "image").map((e) => e.path!), [shown]);

  const pin = (e: LibraryEntry) => {
    setEntries((cur) => cur?.map((x) => (x.key === e.key ? { ...x, pinned: !e.pinned } : x)) ?? cur);
    api("PUT", `/api/bots/${bot.id}/library/pin`, { key: e.key, pinned: !e.pinned }).catch((err) => { onError(err.message); void load(); });
  };
  const open = (e: LibraryEntry) => {
    if (e.kind === "page") openPage(e.pageId!);
    else if (e.kind === "image") setPicture(e.path!);
    else if (e.kind === "file") setFile(e.path!);
    else window.open(e.url, "_blank", "noopener");
  };
  const about = (e: LibraryEntry) => [
    e.kind === "page" ? (e.shared ? "Page · shared" : "Page") : e.kind === "image" ? "Image" : e.kind === "link" ? (() => { try { return new URL(e.url!).host.replace(/^www\./, ""); } catch { return "Link"; } })() : e.size != null ? fileSize(e.size) : "File",
    new Date(e.ts).toLocaleDateString([], { month: "short", day: "numeric" }),
  ].join(" · ");

  return (
    <div className="panel-body library">
      <div className="chips pick lib-filter" role="tablist" aria-label="Show">
        {LIB_FILTERS.map(([id, name]) => <button key={id} role="tab" aria-selected={filter === id} className={"chip" + (filter === id ? " on" : "")} onClick={() => setFilter(id)}>{name}</button>)}
      </div>
      {entries === null && <Loading rows={3} />}
      {entries !== null && shown.length === 0 && (
        <p className="muted small">{entries.length === 0
          ? `Nothing yet. What ${bot.name.trim()} makes for you is kept here: Pages, pictures, files and the links in its answers.`
          : filter === "pinned" ? "Nothing pinned. Point at something in the Library and press the pin to keep it at the top." : "Nothing of this kind yet."}</p>
      )}
      {groups.map(([name, list]) => (
        <div className="lib-group" key={name}>
          <h4>{name}</h4>
          {(more[name] ? list : list.slice(0, SHOWN)).map((e) => (
            <div className="lib-row" key={e.key} onClick={() => open(e)}>
              <span className="lib-thumb">{e.kind === "image" ? <img src={imageUrl(e.path!)} alt="" loading="lazy" /> : <Icon name={LIB_ICON[e.kind]} size={16} />}</span>
              <button className="lib-text" title={e.kind === "link" ? e.url : e.path ?? e.title}><span className="lib-title">{e.title}</span><span className="muted small">{about(e)}</span></button>
              <button className={"round quiet lib-pin" + (e.pinned ? " on" : "")} onClick={(ev) => { ev.stopPropagation(); pin(e); }} aria-label={e.pinned ? `Unpin ${e.title}` : `Pin ${e.title}`} title={e.pinned ? "Unpin" : "Pin"} aria-pressed={e.pinned}><Icon name="pin" size={15} /></button>
            </div>
          ))}
          {list.length > SHOWN && <button className="link lib-more" onClick={() => setMore({ ...more, [name]: !more[name] })}>{more[name] ? "Show less" : `Show ${list.length - SHOWN} more`}</button>}
        </div>
      ))}
      {picture && <Viewer paths={pictures} start={Math.max(0, pictures.indexOf(picture))} onClose={() => setPicture(null)} />}
      {file && <FilePreview path={file} onClose={() => setFile(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------- Computer

type Step = { type: string; label?: string; what?: string; value?: string | null; url?: string; key?: string };
const describe = (s: Step) =>
  s.type === "goto" ? `Opened ${s.url}`
    : s.type === "click" ? `Clicked the ${s.what ?? "element"} “${s.label}”`
      : s.type === "type" ? (s.value === null ? `Filled in “${s.label}” (a sign-in or payment field; the value was not recorded)` : `Typed “${s.value}” into “${s.label}”`)
        : `Pressed ${s.key}`;

// What was recorded, shown to the user before anything is sent to a Bot. Steps can be removed.
function TeachReview({ bot, steps, onClose, onError, refresh }: { bot: Bot; steps: Step[]; onClose: () => void; onError: (m: string) => void; refresh: () => Promise<void> }) {
  const [kept, setKept] = useState(steps);
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const send = () => {
    const text = `I just showed you a task in the browser. These are the steps the app recorded while I did it (values of sign-in and payment fields were left out):\n\n${kept.map((s, i) => `${i + 1}. ${describe(s)}`).join("\n")}\n\n` +
      `Task: ${name.trim()}${notes.trim() ? `\nNotes: ${notes.trim()}` : ""}\n\n` +
      `Write this up as a draft skill: when to use it, what it needs from me, the steps in order, how to check it worked, and what needs my approval. Show me the draft here first and ask what to change. Save it with save_skill only after I say it is right.`;
    api("POST", `/api/bots/${bot.id}/messages`, { text }).then(refresh).then(onClose).catch((e) => onError(e.message));
  };
  return (
    <Modal title="Review what was recorded" wide onClose={onClose}>
      <p className="muted small">Nothing has been sent to {bot.name.trim()} yet. Remove any step you do not want it to see. It will write a draft skill from these, and you approve the skill before it is saved.</p>
      {kept.length === 0 && <p className="note">No steps were recorded.</p>}
      <ol className="steps">
        {kept.map((s, i) => <li key={i}><span>{describe(s)}</span><button className="link" onClick={() => setKept(kept.filter((_, j) => j !== i))}>Remove</button></li>)}
      </ol>
      <label className="field">What is this task?<input dir="auto" value={name} onChange={(e) => setName(e.target.value)} placeholder="Export last month's signups as a CSV" /></label>
      <label className="field">Anything the steps do not show<textarea dir="auto" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Always pick the last full month. Ask me before exporting more than one." /></label>
      <div className="row end">
        <button onClick={onClose}>Discard</button>
        <button className="primary" disabled={!kept.length || !name.trim()} onClick={send}>Send to {bot.name.trim()}</button>
      </div>
    </Modal>
  );
}

function ComputerTab({ bot, detail, state, refresh, onError, tick }: Common & { tick: number }) {
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<Step[] | null>(null);
  const teach = (start: boolean) => {
    setBusy(true);
    (start ? api("POST", `/api/bots/${bot.id}/teach/start`, {}) : api("POST", "/api/teach/stop", {}).then((r) => setReview(r.steps)))
      .then(refresh).catch((e) => onError(e.message)).finally(() => setBusy(false));
  };
  const [path, setPath] = useState(".");
  const [kept, setKept] = useState(false); // looking at what files held before
  const [data, setData] = useState<any>(null);
  const status = detail.browser;
  const anyRunning = state.bots.some((b) => b.running);
  useEffect(() => {
    api("GET", `/api/files?path=${encodeURIComponent(path)}`).then(setData).catch(() => { if (path !== ".") setPath("."); });
  }, [path, tick, kept]);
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
        ) : door.limited && (status.recording || status.headed) ? (
          <p className="muted small">{status.recording ? "Someone is teaching a task" : "Someone is in control of the browser"} on the Mac that runs KodeBots. It is finished there.</p>
        ) : status.recording ? (
          <>
            <p className="small"><strong>Recording.</strong> Do the task in the Chrome window that opened. Your clicks and what you type are noted ({status.recording.steps} step{status.recording.steps === 1 ? "" : "s"} so far); passwords and codes are not. Up to 10 minutes.</p>
            <div><button className="primary" disabled={busy} onClick={() => teach(false)}>Finish</button></div>
          </>
        ) : status.headed ? (
          <>
            <p className="small">The Bots' browser is open as a Chrome window on your Mac. Sign in or do the step only you can do, then hand it back.</p>
            <div><button className="primary" disabled={busy || anyRunning} onClick={() => mode(false)}>I'm done</button></div>
          </>
        ) : (
          <>
            <p className="muted small clamp">{status.open && status.url !== "about:blank" ? status.url : "No page open yet."}</p>
            {status.hasShot && <img className="shot" alt={`What ${bot.name.trim()}'s browser shows`} src={`/api/bots/${bot.id}/browser/shot?t=${tick}`} />}
            {door.limited ? (
              <p className="muted small">Taking control of the browser and teaching a task are done on the Mac that runs KodeBots: the browser opens as a window there.</p>
            ) : (
              <div className="row">
                <button disabled={busy || anyRunning} onClick={() => mode(true)}>Take control</button>
                <button disabled={busy || anyRunning} onClick={() => teach(true)} title="Show the Bot a browser task once; it writes a skill from it">Teach a task</button>
                <span className="muted small">{anyRunning ? "Available when no Bot is working." : "Opens the browser as a window so you can sign in."}</span>
              </div>
            )}
          </>
        )}
      </section>
      <section>
        <h3>Files</h3>
        <p className="muted small">The workspace all your Bots share. Shell commands are sandboxed to it; network is {bot.network ? "on" : "off"} for {bot.name.trim()}.</p>
        {kept && <KeptFiles path={path === "." || !data || data.dir ? undefined : path} bots={state.bots} onBack={() => setKept(false)} onError={onError} />}
        {!kept && <><div className="crumbs">
          <button className="link" onClick={() => setPath(".")}>workspace</button>
          {parts.map((p, i) => <span key={i}> / <button className="link" onClick={() => setPath(parts.slice(0, i + 1).join("/"))}>{p}</button></span>)}
        </div>
        {!door.limited && data && (path === "." || !data.dir) && <button className="link small kept-link" onClick={() => setKept(true)}>{data.dir ? "Changed and deleted files" : "Earlier versions"}</button>}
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
        {review && <TeachReview bot={bot} steps={review} onClose={() => setReview(null)} onError={onError} refresh={refresh} />}
        {data && !data.dir && !door.limited && <div><ShowInFinder path={path} onError={onError} /></div>}
        {data && !data.dir && (data.image ? <img className="file-picture" src={`/api/files/image?path=${encodeURIComponent(path)}`} alt={path} />
          : data.binary ? <p className="muted small">This file is not text, so it cannot be shown here. {fileSize(data.size)}.</p>
          : <><pre className="filebody">{data.content}</pre>{data.truncated && <p className="muted small">Showing the first 100 KB.</p>}</>)}</>}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- Pages

/** Print the open Page alone, which is also how it is saved as a PDF. */
function printPage(title: string) {
  const was = document.title;
  document.title = title;
  document.documentElement.classList.add("print-page");
  const done = () => { document.documentElement.classList.remove("print-page"); document.title = was; removeEventListener("afterprint", done); };
  addEventListener("afterprint", done);
  window.print();
  setTimeout(done, 60_000);
}

/** A Page's text as it is drawn: a first heading that only repeats the title is left out. */
const pageBody = (content: string, title: string) => content.replace(/^\s*# (.*)\n?/, (line: string, t: string) => (t.trim() === title.trim() ? "" : line));

/** The earlier versions of a Page: the list, and one of them to read or restore. Its buttons and live values are
 *  drawn but do nothing: they belong to a text the Page no longer holds. */
function PageVersions({ page, bot, onBack, onRestored, onError }: { page: any; bot: Bot; onBack: () => void; onRestored: (v: PageVersion) => void; onError: (m: string) => void }) {
  const [list, setList] = useState<PageVersion[] | null>(null);
  const [err, setErr] = useState("");
  const [shown, setShown] = useState<(PageVersion & { content: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const url = `/api/pages/${page.id}/versions`;
  // Read again when the Page changes: what it held until then has just become a version.
  useEffect(() => {
    let live = true;
    api("GET", url).then((r) => { if (live) { setList(r.versions); setErr(""); } }).catch((e) => { if (live) setErr(e.message); });
    return () => { live = false; };
  }, [url, page.updated]);
  const about = (v: { ts: number; by: PageVersion["by"] }) => [timeLabel(v.ts), v.by === "you" ? "You" : v.by === "bot" ? bot.name.trim() : ""].filter(Boolean).join(" · ");
  const open = (v: PageVersion) => {
    if (busy) return;
    setBusy(true);
    api("GET", `${url}/${v.id}`).then((r) => setShown({ ...v, ...r })).catch((e) => onError(e.message)).finally(() => setBusy(false));
  };
  const restore = (v: PageVersion) => {
    setBusy(true);
    api("POST", `${url}/${v.id}/restore`, {}).then(() => onRestored(v), (e) => { onError(e.message); setBusy(false); });
  };

  if (shown) {
    return (
      <div className="panel-body">
        <div className="row between">
          <button key="versions" className="link" autoFocus onClick={() => setShown(null)}>← Earlier versions</button>
          <button className="primary" disabled={busy} onClick={() => restore(shown)}>Restore this version</button>
        </div>
        <p className="muted small">{about(shown)}{livesIn(shown.content).length || buttonsIn(shown.content).length ? ". Buttons and live values work only on the Page as it is now." : ""}</p>
        <article className="page-view"><h1 dir="auto">{shown.title}</h1><LiveContext.Provider value={null}><Md filters>{pageBody(shown.content, shown.title)}</Md></LiveContext.Provider></article>
      </div>
    );
  }
  return (
    <div className="panel-body">
      <div className="row between"><button key="page" className="link" autoFocus onClick={onBack}>← Back to the Page</button></div>
      <section>
        <h3>Earlier versions</h3>
        {err ? <p className="error">{err}</p> : !list ? <Loading />
          : list.length === 0 ? <p className="muted small">No earlier versions yet. One is kept each time this Page changes.</p>
          : <p className="muted small">One is kept each time this Page changes, up to 30.</p>}
        <div className="files">
          {(list ?? []).map((v) => (
            <button key={v.id} className="file page" onClick={() => open(v)}>
              <span><Icon name="clock" size={14} /> {about(v)}</span>{v.title.trim() !== page.title.trim() && <span dir="auto" className="muted clamp1">{v.title}</span>}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

function PagesTab({ bot, detail, refresh, onError, openId, onOpened }: Common & { openId?: string | null; onOpened?: () => void }) {
  const [open, setOpen] = useState<any>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ title: "", content: "" });
  const [sharing, setSharing] = useState(false);
  // The id of the Page whose earlier versions are on screen, so opening another Page leaves them.
  const [history, setHistory] = useState<string | null>(null);
  // Commenting: click a part of the Page (or select a few words), say what should change, and it waits above the
  // message box to go with the next message.
  const [commenting, setCommenting] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const [remark, setRemark] = useState("");
  const [started, setStarted] = useState("");
  const article = useRef<HTMLElement>(null);
  const waiting = useComments(bot.id);
  const pickedWords = () => {
    const sel = window.getSelection(), text = sel?.toString().replace(/\s+/g, " ").trim() ?? "";
    return text && sel?.anchorNode && article.current?.contains(sel.anchorNode) ? `the words "${text.length > 90 ? text.slice(0, 90).trimEnd() + "…" : text}"` : null;
  };
  const toggleCommenting = () => {
    const words = pickedWords();
    if (words) { setCommenting(true); setTarget(words); setRemark(""); return; }
    setCommenting((on) => !on); setTarget(null);
  };
  const toggleRef = useRef(toggleCommenting); toggleRef.current = toggleCommenting;
  const pageOpen = !!open && !editing && history !== open.id;
  useEffect(() => {
    if (!pageOpen) { setCommenting(false); setTarget(null); return; }
    const key = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "c") { e.preventDefault(); toggleRef.current(); } };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [pageOpen]);
  const pickPart = (e: React.MouseEvent) => {
    if (!commenting || !article.current) return;
    e.preventDefault(); e.stopPropagation();
    const words = pickedWords();
    const el = (e.target as Element).closest("figure, .md-table, h1, h2, h3, h4, h5, h6, li, pre, blockquote, p");
    if (!words && (!el || !article.current.contains(el))) return;
    setTarget(words ?? describePart(el!, article.current)); setRemark("");
  };
  const saveRemark = () => {
    if (!target || !remark.trim() || !open) return;
    addComment(bot.id, { pageTitle: open.title, part: target, text: remark.trim().slice(0, 500) });
    setTarget(null); setRemark("");
  };
  // A button asks first, in the app's own dialog. For a call in a connected app the dialog shows the app, the tool
  // and every argument, taken from the block itself: the label is the Bot's wording and may say something else.
  const [asking, setAsking] = useState<PageButton | null>(null);
  const [pressing, setPressing] = useState(false);
  const noteTimer = useRef<number | undefined>(undefined);
  // A newer note is not cleared by an older one's timer.
  const done = (text: string) => { clearTimeout(noteTimer.current); setStarted(text); noteTimer.current = window.setTimeout(() => setStarted(""), 8000); };
  const pressButton = (b: PageButton) => { if (open) setAsking(b); };
  const runButton = () => {
    const b = asking;
    if (!open || !b || pressing) return;
    setPressing(true);
    (isCall(b)
      ? api("POST", `/api/pages/${open.id}/call`, { connector: b.connector, tool: b.tool, arguments: b.arguments })
        // The call may have changed what the Page's live values read: read them again, past the minute's cache.
        .then((r) => { done(`Done: ${r.app} · ${r.tool}.${r.result ? ` It answered: ${String(r.result).slice(0, 300)}` : ""}`); if (liveChoice === "on") readLive(true); })
      : api("POST", `/api/pages/${open.id}/button`, { routine: b.routine })
        .then(() => { done(`Started "${b.routine}". What it finds will show in ${bot.name.trim()}'s chat.`); return refresh(); }))
      // A refusal may mean the Bot rewrote the Page meanwhile: show what it holds now.
      .catch((e) => { onError(e.message); void load(open.id); })
      .finally(() => { setPressing(false); setAsking(null); });
  };
  const load = (id: string) => api("GET", `/api/pages/${id}`).then((p) => { setOpen(p); setEditing(false); }).catch((e) => onError(e.message));
  // Live values (server/live.ts). The Page is drawn at once with its saved values; its reader chooses once per Page
  // whether to read them live, and is asked again when a rewritten Page reads something else. The choice is only
  // about what to look at: the server reads a value only through a tool this Bot is always allowed to use.
  const [more, setMore] = useState<{ x: number; y: number } | null>(null);
  const lives = useMemo(() => (open ? livesIn(open.content) : []), [open?.content]); // eslint-disable-line
  const livePrint = useMemo(() => liveFingerprint(lives), [lives]);
  const [liveChoice, setLiveChoice] = useState<"ask" | "on" | "off">("off");
  const [liveShown, setLiveShown] = useState<Map<string, LiveShown> | null>(null);
  const liveSeq = useRef(0);
  const readLive = (fresh = false, tries = 0) => {
    if (!open || !lives.length) return;
    const mine = ++liveSeq.current, page = open;
    setLiveShown((had) => had ?? new Map(lives.map((v) => [liveKey(v), { reading: true }])));
    api("POST", `/api/pages/${page.id}/live`, { fresh })
      .then((r) => {
        if (mine !== liveSeq.current) return;
        // Read from a newer Page than the one on screen: show that Page first; its values are read after.
        if (r.updated !== page.updated) return void load(page.id);
        // An app that has not answered yet: its tile keeps reading and is asked for again; the others show now.
        const waiting = tries < 10 && r.values.some((x: { wait?: boolean }) => x?.wait);
        setLiveShown(new Map(lives.map((v, n) => [liveKey(v), r.values[n]?.wait ? (waiting ? { reading: true } : { why: "failed" }) : r.values[n] ?? {}])));
        if (waiting) setTimeout(() => { if (mine === liveSeq.current) readLive(false, tries + 1); }, 600);
      })
      .catch(() => { if (mine === liveSeq.current) setLiveShown(new Map(lives.map((v) => [liveKey(v), { why: "failed" }]))); });
  };
  useEffect(() => {
    liveSeq.current++; setLiveShown(null);
    if (!open || !lives.length) return setLiveChoice("off");
    let saved: { print?: string; choice?: string } = {};
    try { saved = JSON.parse(localStorage.getItem(`kb-live:${open.id}`) ?? "{}"); } catch {}
    const choice = saved.print === livePrint && (saved.choice === "on" || saved.choice === "off") ? saved.choice : "ask";
    setLiveChoice(choice);
    if (choice === "on") readLive();
  }, [open?.id, open?.updated, livePrint]); // eslint-disable-line
  const chooseLive = (choice: "on" | "off") => {
    if (!open) return;
    try { localStorage.setItem(`kb-live:${open.id}`, JSON.stringify({ print: livePrint, choice })); } catch {}
    setLiveChoice(choice);
    if (choice === "on") readLive(); else { liveSeq.current++; setLiveShown(null); }
  };
  const liveNames = useMemo(() => [...new Map(lives.map((v) => [`${v.connector.toLowerCase()}\n${v.tool}`, `${v.connector} · ${v.tool}`])).values()], [lives]);
  // A Page found by a search, or picked on Today, opens straight away.
  useEffect(() => { if (openId) { setHistory(null); void load(openId); onOpened?.(); } }, [openId]); // eslint-disable-line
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
              <span><Icon name="file" size={14} /> {p.title}{p.shared ? <span className="pill small-pill" title="Anyone with its link can read it">Shared</span> : null}</span><span className="muted">{new Date(p.updated).toLocaleDateString([], { month: "short", day: "numeric" })}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }
  const rename = () => void askText("Rename this Page", { value: open.title, yes: "Rename" }).then((title) => { if (title?.trim() && title.trim() !== open.title) api("PUT", `/api/pages/${open.id}`, { title: title.trim().slice(0, 120), content: open.content }).then(() => load(open.id)).then(refresh).catch((e) => onError(e.message)); });
  const remove = () => void sure(`Delete “${open.title}”?`, { text: "Its earlier versions go with it.", yes: "Delete", danger: true }).then((ok) => { if (ok) void api("DELETE", `/api/pages/${open.id}`).then(() => setOpen(null)).then(refresh).catch((e) => onError(e.message)); });
  if (history === open.id) {
    return <PageVersions page={open} bot={bot} onError={onError} onBack={() => setHistory(null)}
      onRestored={(v) => { setHistory(null); done(`Restored (${timeLabel(v.ts)}). What it replaced is under Versions, in the “…” menu.`); void load(open.id).then(refresh).catch((e) => onError(e.message)); }} />;
  }
  return (
    <div className="panel-body">
      {more && <Menu {...more} onClose={() => setMore(null)} items={[
        { label: "Rename…", onClick: rename },
        { label: "Versions…", onClick: () => { setSharing(false); setHistory(open.id); } },
        { label: "Print or save as PDF…", onClick: () => printPage(open.title) },
        { label: "Delete Page…", danger: true, onClick: remove },
      ]} />}
      <div className="row between">
        <button className="link" onClick={() => setOpen(null)}>← Pages</button>
        <span className="row">
          {editing ? (
            <>
              <button onClick={() => setEditing(false)}>Cancel</button>
              <button className="primary" onClick={() => api("PUT", `/api/pages/${open.id}`, draft).then(() => load(open.id)).then(refresh).catch((e) => onError(e.message))}>Save</button>
            </>
          ) : (
            <>
              <button onClick={() => { if (open.shared) setSharing(true); else void sure(`Share “${open.title}” by link?`, { text: "Anyone with the link can read this Page, including later edits, until you stop sharing it. It goes through your Cloudflare tunnel.", yes: "Share by link" }).then((ok) => { if (ok) return api("POST", `/api/pages/${open.id}/share`, {}).then(() => load(open.id)).then(() => setSharing(true)).then(refresh).catch((e) => onError(e.message)); }); }}>{open.shared ? "Shared" : "Share"}</button>
              <button className={commenting ? "active" : ""} onClick={toggleCommenting} title="Click a part of the Page, or select a few words, and say what should change (Cmd+Shift+C)">{commenting ? "Done commenting" : "Comment"}</button>
              <button onClick={() => { setDraft({ title: open.title, content: open.content }); setEditing(true); }}>Edit</button>
              {lives.length > 0 && liveChoice !== "ask" && (
                <button className={liveChoice === "on" ? "active" : ""} aria-pressed={liveChoice === "on"} onClick={() => chooseLive(liveChoice === "on" ? "off" : "on")}
                  title={liveChoice === "on" ? "This Page shows values read from your apps just now. Click to show the saved ones." : "This Page shows the values saved with it. Click to read them from your apps."}>
                  {liveChoice === "on" ? "Live data: on" : "Live data: off"}
                </button>
              )}
              <button className="round" aria-label="More for this Page" aria-haspopup="menu" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMore({ x: r.left, y: r.bottom + 4 }); }}><Icon name="dots" /></button>
            </>
          )}
        </span>
      </div>
      {sharing && open.shared && !editing && (
        <div className="note">
          {open.shareUrl ? <>Anyone with this link can read the Page, as it is now and after edits: <code>{open.shareUrl}</code></> : <>This Page is shared, but away access is off, so its link does not work right now.</>}
          <div className="row">
            {open.shareUrl && <button onClick={() => { void navigator.clipboard.writeText(open.shareUrl); }}>Copy link</button>}
            <button className="danger" onClick={() => api("DELETE", `/api/pages/${open.id}/share`).then(() => load(open.id)).then(() => setSharing(false)).then(refresh).catch((e) => onError(e.message))}>Stop sharing</button>
            <button onClick={() => setSharing(false)}>Done</button>
          </div>
        </div>
      )}
      {editing ? (
        <div className="form">
          <input dir="auto" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} aria-label="Page title" />
          <textarea dir="auto" className="page-edit" value={draft.content} onChange={(e) => setDraft({ ...draft, content: e.target.value })} aria-label="Page content (Markdown)" />
        </div>
      ) : (
        <>
          <button className="page-title" title="Rename this Page" onClick={rename}>{open.title}</button>
          {asking && (
            <Modal title={isCall(asking) ? `Call ${asking.connector}?` : "Run this routine?"} onClose={() => { if (!pressing) setAsking(null); }}>
              {isCall(asking) ? (
                <>
                  <p>This button makes one call in a connected app, as {bot.name.trim()}. Nothing else runs.</p>
                  <div className="call-facts"><span className="muted small">App</span><span>{asking.connector}</span><span className="muted small">Does</span><code>{asking.tool}</code></div>
                  <div className="muted small">With</div>
                  <pre className="card-detail call-args">{JSON.stringify(asking.arguments, null, 2)}</pre>
                </>
              ) : <p>Run routine "{asking.routine}" on {bot.name.trim()}?</p>}
              <div className="row end">
                <button disabled={pressing} onClick={() => setAsking(null)}>Cancel</button>
                <button className="primary" disabled={pressing} onClick={runButton}>{pressing ? "Running…" : "Run"}</button>
              </div>
            </Modal>
          )}
          {commenting && (
            <div className="comment-box">
              {target ? (
                <>
                  <span className="comment-on">On {target}</span>
                  <input dir="auto" key={target} autoFocus value={remark} placeholder="What should change?" aria-label="Your comment" maxLength={500}
                    onChange={(e) => setRemark(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); saveRemark(); } else if (e.key === "Escape") { e.stopPropagation(); setTarget(null); } }} />
                </>
              ) : <span className="comment-on">Click the heading, table, chart or paragraph you want changed{waiting.length ? `. ${waiting.length} comment${waiting.length === 1 ? "" : "s"} will go with your next message.` : "."}</span>}
            </div>
          )}
          <article ref={article} className={"page-view" + (commenting ? " commenting" : "")} onClickCapture={pickPart}><LiveContext.Provider value={liveShown}><Md filters onButton={pressButton}>{pageBody(open.content, open.title)}</Md></LiveContext.Provider></article>
          {liveChoice === "ask" && lives.length > 0 && (
            <div className="note page-result live-ask" role="group" aria-label="Live data">
              <span>This Page can show values read from your apps just now: {liveNames.slice(0, 4).join(", ")}{liveNames.length > 4 ? ` and ${liveNames.length - 4} more` : ""}. Until then it shows the values saved with it.</span>
              <span className="row"><button className="primary" onClick={() => chooseLive("on")}>Allow live data</button><button onClick={() => chooseLive("off")}>Keep snapshot</button></span>
            </div>
          )}
          {started && <div className="note page-result" role="status" onClick={() => setStarted("")}>{started}</div>}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Details

export type BotValues = { name: string; job: string; provider_id: string; model: string; effort: string; network: boolean; browser: boolean };

// `initial` is an existing Bot being edited (Save stays off until something changes).
// `start` only pre-fills a new Bot, for example from a template.
export function BotForm({ id, state, initial, start, submitLabel, onSubmit, onCancel, onName, name, more }: {
  /** So that a field outside it can belong to it. */ id?: string;
  state: State; initial?: BotValues; start?: BotValues; submitLabel: string; onSubmit: (v: BotValues) => Promise<void>; onCancel?: () => void; onName?: (name: string) => void;
  /** When the name is typed elsewhere (the Create dialog's own field), it is passed in and this form shows none. */
  name?: string;
  /** Extra content for the "More options" part of the Create dialog. Giving it folds the form's fields away under that heading. */
  more?: ReactNode;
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
    <form className="form" id={id} onSubmit={async (e) => {
      e.preventDefault();
      if (busy) return;
      setBusy(true); setErr("");
      try { await onSubmit(name === undefined ? v : { ...v, name: name.trim() }); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
    }}>
      {name === undefined && <label>Name<input dir="auto" value={v.name} onChange={(e) => { set({ name: e.target.value }); onName?.(e.target.value); }} placeholder="New Bot" required /></label>}
      <Fold title="More options" on={more !== undefined} open={!v.model}>
      <label>Job
        <textarea dir="auto" rows={4} value={v.job} onChange={(e) => set({ job: e.target.value })} placeholder="One job: what this Bot is responsible for, where it should look, and what it must ask before doing." />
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
      {more}
      </Fold>
      {err && <p className="error">{err}</p>}
      <div className="row end">
        {onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
        <button className="primary" disabled={busy || !dirty || (name !== undefined && !name.trim())}>{submitLabel}</button>
      </div>
    </form>
  );
}

/** The Create dialog keeps to a face, a name and a look; everything else sits under "More options". Elsewhere the fields are simply shown. */
function Fold({ title, on, open, children }: { title: string; on: boolean; open?: boolean; children: ReactNode }) {
  if (!on) return <>{children}</>;
  return <details className="fold" open={open}><summary>{title}</summary><div className="form">{children}</div></details>;
}

const RULE_KIND: Record<string, string> = { connector: "Use", command: "Run", "site-read": "Read", "site-act": "Click and type on", phone: "On your iPhone:", image: "Create", search: "Search" };
/** A saved answer for one of the phone's apps is stored as "<app>:read" or "<app>:change". */
const phoneRule = (pattern: string) => { const [app, what] = pattern.split(":"); return `${what === "change" ? "change" : "read"} ${app === "location" ? "where it is" : app === "timer" ? "timers and alarms" : app === "home" ? "Apple Home accessories" : app === "health" ? "Apple Health data" : app}`; };
/** What one "Always allow" covers, in words: "Run npm test", "Read example.com". */
export function RuleWords({ rule: r, state }: { rule: { kind: string; pattern: string }; state: State }) {
  return <><span className="muted">{RULE_KIND[r.kind] ?? r.kind}</span> <code>{r.kind === "connector"
    ? `${state.connectors.find((c) => r.pattern.startsWith(c.id + ":"))?.name ?? "?"} · ${r.pattern.slice(r.pattern.indexOf(":") + 1)}`
    : r.kind === "phone" ? phoneRule(r.pattern) : r.kind === "image" ? "pictures, without asking" : r.kind === "search" ? "the web, without asking" : r.pattern}</code></>;
}
const fmt = (ts: number) => new Date(ts).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

type Day = (typeof DAYS)[number];
/** The kinds that run by the clock; the others wait for something from outside. */
const BY_CLOCK: string[] = ["daily", "days", "once", "interval"];
const DAY_LABEL: Record<Day, [string, string]> = { sun: ["Sun", "Sunday"], mon: ["Mon", "Monday"], tue: ["Tue", "Tuesday"], wed: ["Wed", "Wednesday"], thu: ["Thu", "Thursday"], fri: ["Fri", "Friday"], sat: ["Sat", "Saturday"] };
/** A date as a date field wants it, on this Mac's calendar. */
const dateField = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
type Draft = {
  name: string; prompt: string; kind: "daily" | "days" | "once" | "interval" | "webhook" | "email" | "slack" | "watch"; time: string; minutes: number;
  days: Day[]; date: string; fresh: boolean;
  source: "generic" | "github" | "linear"; secret: string; from: string; subject: string; channel: string; contains: string;
  target: "page" | "app"; url: string; connector: string; tool: string; args: string; every: number;
};
/** The connected apps a Bot may watch: for each, the things it is always allowed to do there. */
type Watchable = { id: string; name: string; tools: string[] };
const draftOf = (r?: Routine): Draft => ({
  name: r?.name ?? "", prompt: r?.prompt ?? "",
  kind: !r ? "daily" : r.kind === "schedule" ? (r.schedule?.type === "daily" ? (r.schedule.days ? "days" : "daily") : r.schedule?.type === "once" ? "once" : "interval") : r.kind,
  days: r?.schedule?.days ?? [DAYS[new Date().getDay()]], date: r?.schedule?.date ?? dateField(new Date(Date.now() + 86_400_000)), fresh: !!r?.fresh,
  time: r?.schedule?.time ?? "08:00", minutes: r?.schedule?.minutes ?? 60,
  source: r?.trigger?.source ?? "generic", secret: "", from: r?.trigger?.from ?? "", subject: r?.trigger?.subject ?? "",
  channel: r?.trigger?.channel ?? "", contains: r?.trigger?.contains ?? "",
  target: r?.trigger?.target ?? "page", url: r?.trigger?.url ?? "", connector: r?.trigger?.connector ?? "", tool: r?.trigger?.tool ?? "",
  args: r?.trigger?.args && Object.keys(r.trigger.args).length ? JSON.stringify(r.trigger.args) : "", every: r?.trigger?.minutes ?? 15,
});
const jsonObject = (text: string): Record<string, unknown> | null => {
  if (!text.trim()) return {};
  try { const v = JSON.parse(text); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
};
const scheduleOf = (d: Draft) => d.kind === "interval" ? { type: "interval", minutes: Number(d.minutes) } : d.kind === "once" ? { type: "once", date: d.date, time: d.time }
  : { type: "daily", time: d.time, ...(d.kind === "days" ? { days: DAYS.filter((x) => d.days.includes(x)) } : {}) };
const SOURCE_NAMES = { generic: "a script or app, with its key", github: "GitHub", linear: "Linear" };

// One routine, laid out like the reference: Active switch, Delete, Test run, then name, instruction,
// when it runs (a schedule, or something from outside: a webhook, GitHub, Linear, an email or a Slack message).
function RoutineView({ r, bot, apps, call, onBack }: { r: Routine | null; bot: Bot; apps: Watchable[]; call: (m: string, u: string, b?: unknown) => Promise<any>; onBack: () => void }) {
  const [d, setD] = useState<Draft>(draftOf(r ?? undefined));
  const [made, setMade] = useState<{ key?: string; url: string; public: boolean } | null>(null);
  const set = (patch: Partial<Draft>) => setD((cur) => ({ ...cur, ...patch }));
  const schedule = scheduleOf(d);
  const args = jsonObject(d.args);
  const trigger = d.kind === "webhook" ? { source: d.source } : d.kind === "email" ? { from: d.from, subject: d.subject } : d.kind === "slack" ? { channel: d.channel, contains: d.contains }
    : d.kind === "watch" ? { target: d.target, url: d.url, connector: d.connector, tool: d.tool, args: args ?? {}, minutes: Number(d.every), contains: d.contains } : undefined;
  // Compared by what would be saved: a field of a kind you tried and left does not count.
  const saved = (x: Draft) => JSON.stringify(BY_CLOCK.includes(x.kind) ? [x.name, x.prompt, x.fresh, scheduleOf(x)] : { ...x, days: 0, date: 0 });
  const dirty = saved(d) !== saved(draftOf(r ?? undefined));
  const save = async () => {
    if (r) await call("PATCH", `/api/routines/${r.id}`, { name: d.name, prompt: d.prompt, fresh: d.fresh, ...(r.kind === "schedule" ? { schedule } : {}), ...(r.kind === "email" || r.kind === "slack" || r.kind === "watch" ? { trigger } : {}) });
    else {
      const kind = BY_CLOCK.includes(d.kind) ? "schedule" : d.kind;
      const res = await call("POST", `/api/bots/${bot.id}/routines`, { name: d.name, prompt: d.prompt, fresh: d.fresh, kind, ...(kind === "schedule" ? { schedule } : { trigger }), ...(d.kind === "webhook" && d.source === "linear" ? { secret: d.secret } : {}) });
      if (d.kind === "webhook") setMade({ key: res.hookKey, url: res.hookUrl, public: !!res.hookPublic }); else onBack();
    }
  };
  const outside = r ? r.kind !== "schedule" : !BY_CLOCK.includes(d.kind);
  const filters = (d.kind === "email" || d.kind === "slack") && (
    <div className="form compact">
      {d.kind === "email" ? <>
        <label>From contains<input value={d.from} onChange={(e) => set({ from: e.target.value })} placeholder="billing@vendor.com, or leave empty for anyone" /></label>
        <label>Subject contains<input dir="auto" value={d.subject} onChange={(e) => set({ subject: e.target.value })} placeholder="invoice" /></label>
        <p className="muted small">For mail sent to the Bots' mailbox (Settings → Channels → Email) by anyone other than you, whose sender the mail server verified. Your own mail still goes to chat.</p>
      </> : <>
        <label>Channel<input value={d.channel} onChange={(e) => set({ channel: e.target.value })} placeholder="#support, or leave empty for any" /></label>
        <label>Message contains<input dir="auto" value={d.contains} onChange={(e) => set({ contains: e.target.value })} placeholder="urgent" /></label>
        <p className="muted small">For messages in Slack channels your KodeBots app was invited to (Settings → Channels → Slack). The Slack app needs the channels:history scope and the message.channels event.</p>
      </>}
    </div>
  );
  // A routine that watches a web page, or one thing in a connected app, and runs when something new shows up there.
  const app = apps.find((a) => a.id === d.connector);
  const watching = d.kind === "watch" && (
    <div className="form compact">
      <div className="row">
        <select value={d.target} disabled={door.limited} onChange={(e) => set({ target: e.target.value as Draft["target"], every: e.target.value === "page" ? Math.max(15, d.every) : d.every })} aria-label="What to watch">
          <option value="page">A web page</option>{(!door.limited || d.target === "app") && <option value="app">A connected app</option>}
        </select>
      </div>
      <div className="row">
        <span className="small">Checked every</span>
        <input type="number" min={d.target === "page" ? 15 : 10} max={10080} value={d.every} onChange={(e) => set({ every: Number(e.target.value) })} required aria-label="Minutes between checks" />
        <span className="small">minutes</span>
      </div>
      {d.target === "page" ? (
        <label>Address<input type="url" value={d.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://example.com/prices" required /></label>
      ) : <>
        <label>App<select value={d.connector} disabled={door.limited} onChange={(e) => set({ connector: e.target.value, tool: "" })} required>
          <option value="">Choose an app</option>{apps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select></label>
        <label>What to check<select value={d.tool} disabled={door.limited || !app} onChange={(e) => set({ tool: e.target.value })} required>
          <option value="">{app && !app.tools.length ? "Nothing is always allowed yet" : "Choose"}</option>
          {[...new Set([...(app?.tools ?? []), ...(d.tool ? [d.tool] : [])])].map((t) => <option key={t} value={t}>{t}</option>)}
        </select></label>
        <label>Details it needs, if any<input value={d.args} disabled={door.limited} onChange={(e) => set({ args: e.target.value })} placeholder={'{"folder": "Inbox"}'} /></label>
        {!args && <p className="warn small">Write the details as JSON, like {'{"folder": "Inbox"}'}, or leave them empty.</p>}
        <p className="muted small">Choose something that only reads, like a list or a search: it is called at every check, with no card. That is why only what this Bot is always allowed to do in the app is offered. In chat, let the Bot use it once and choose Always allow.{door.limited ? " Which app is watched is changed on the Mac." : ""}</p>
      </>}
      <label>Only when the new text mentions<input dir="auto" value={d.contains} onChange={(e) => set({ contains: e.target.value })} placeholder="in stock — or leave empty for anything new" /></label>
      <p className="muted small">
        {d.target === "page" ? "This Mac reads the page itself: not signed in, and without running the page's scripts, so a page that needs a login or fills in after loading cannot be watched. Up to 5 pages in all. " : ""}
        What is there when you save counts as seen. What is new reaches the Bot as data, never as your instruction, and each run counts toward your daily cap.
      </p>
      {r?.watch?.error ? <p className="warn small">{r.watch.error.startsWith("Paused") ? "" : "The last check failed: "}{r.watch.error}</p> : r?.watch?.checked ? <p className="muted small">Last checked {fmt(r.watch.checked)}{r.watch.changed ? `; last found something new ${fmt(r.watch.changed)}` : ""}</p> : null}
    </div>
  );
  return (
    <div className="panel-body">
      <div className="subhead">
        <button className="round quiet" onClick={onBack} aria-label="Back to details"><Icon name="back" /></button>
        <strong>{r ? "Routine" : "New routine"}</strong><span />
      </div>
      {r && (
        <div className="row between routine-top">
          <label className="row"><input type="checkbox" role="switch" checked={!!r.enabled} disabled={r.finished} onChange={() => void call("PATCH", `/api/routines/${r.id}`, { enabled: !r.enabled }).catch(() => {})} /><span>{r.enabled ? "Active" : r.finished ? "Finished" : "Paused"}</span></label>
          <span className="row">
            <button onClick={() => void sure(`Delete “${r.name}”?`, { text: "The routine stops for good. What it wrote stays.", yes: "Delete", danger: true }).then((ok) => { if (ok) void call("DELETE", `/api/routines/${r.id}`).then(onBack).catch(() => {}); })}>Delete</button>
            <button onClick={() => ask.prefill(`Edit your routine: ${r.name}\n`, { chat: bot.id })} title="Tell the Bot what to change, in the chat">Edit in chat</button>
            <button className="primary" onClick={() => void call("POST", `/api/routines/${r.id}/run`, {}).catch(() => {})}>Test run</button>
          </span>
        </div>
      )}
      <form className="form" onSubmit={(e) => { e.preventDefault(); void save().catch(() => {}); }}>
        <label>Name<input dir="auto" value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder="Daily review" required /></label>
        <label>Instruction<textarea dir="auto" rows={6} value={d.prompt} onChange={(e) => set({ prompt: e.target.value })} placeholder="What the Bot should do each time. Write it to stand alone." required /></label>
        <div className="field-label">When to run</div>
        <div className="box">
          {r?.kind === "webhook" ? (
            <p className="small">{r.scheduleText}. Its address: <code>{r.hookUrl}</code>{!r.hookPublic && r.trigger?.source !== "generic" ? <><br /><span className="warn">GitHub and Linear can reach it only through away access (Settings → Phone → Away from home).</span></> : null}</p>
          ) : r && outside ? (
            <><p className="small">{r.scheduleText.charAt(0).toUpperCase() + r.scheduleText.slice(1)}.</p>{filters}{watching}</>
          ) : (
            <>
              <div className="row when">
                <select className={d.kind === "once" ? "whole" : ""} value={d.kind} onChange={(e) => set({ kind: e.target.value as Draft["kind"] })} aria-label="When it runs">
                  <option value="daily">Every day at</option><option value="days">On chosen days at</option><option value="once">Once, on a date</option><option value="interval">Every N minutes</option>
                  {!r && <><option value="webhook">When a webhook, GitHub or Linear calls</option><option value="email">When an email arrives</option><option value="slack">When a Slack message arrives</option><option value="watch">When a web page or an app shows something new</option></>}
                </select>
                {d.kind === "once" && <input type="date" value={d.date} min={dateField(new Date())} onChange={(e) => set({ date: e.target.value })} required aria-label="Date" />}
                {(d.kind === "daily" || d.kind === "days" || d.kind === "once") && <input type="time" value={d.time} onChange={(e) => set({ time: e.target.value })} required aria-label="Time" />}
                {d.kind === "interval" && <input type="number" min={5} value={d.minutes} onChange={(e) => set({ minutes: Number(e.target.value) })} required aria-label="Minutes" />}
                {d.kind === "webhook" && (
                  <select value={d.source} onChange={(e) => set({ source: e.target.value as Draft["source"] })} aria-label="Who calls it">
                    {Object.entries(SOURCE_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                )}
              </div>
              {d.kind === "days" && (
                <div className="daypick" role="group" aria-label="Days it runs">
                  {DAYS.map((x) => <button key={x} type="button" className={d.days.includes(x) ? "on" : ""} aria-pressed={d.days.includes(x)} aria-label={DAY_LABEL[x][1]}
                    onClick={() => set({ days: d.days.includes(x) ? d.days.filter((y) => y !== x) : [...d.days, x] })}>{DAY_LABEL[x][0]}</button>)}
                </div>
              )}
              {d.kind === "days" && !d.days.length && <p className="warn small">Choose at least one day.</p>}
              {d.kind === "webhook" && d.source === "linear" && <label className="field">Linear's signing secret<input value={d.secret} onChange={(e) => set({ secret: e.target.value })} placeholder="From Linear → Settings → API → your webhook" required minLength={16} /></label>}
              {d.kind === "webhook" && <p className="muted small">What it sends reaches the Bot as data, never as your instruction, and counts toward your daily cap. At most 30 runs an hour.</p>}
              {filters}
              {watching}
            </>
          )}
          {r?.finished && <p className="muted small">Its time has passed, so it is off. Choose a later date and save to use it again.</p>}
          {r?.enabled && r.next_run ? <p className="muted small">Next run {fmt(r.next_run)}</p> : null}
        </div>
        <Toggle checked={d.fresh} onChange={(fresh) => set({ fresh })} label="Start fresh each run" hint={d.fresh
          ? "Each run starts a new conversation, without what was said in this chat, so it costs less as the chat grows. The Bot's memory and Pages are still there, and the chat is told what the last run reported."
          : "Each run continues this chat and reads all of it again. Turn this on when a run does not need what was said here."} />
        {made && (
          <div className="note">
            {made.key && <>Key for this webhook, shown only once: <code>{made.key}</code><br /></>}
            Address: <code>{made.url}</code>
            {d.source === "github" && <p className="small">In GitHub: the repository's Settings → Webhooks → Add webhook. Payload URL: the address above; Content type: application/json; Secret: the key above.</p>}
            {d.source === "linear" && <p className="small">In Linear: Settings → API → Webhooks. URL: the address above. The signing secret is the one you pasted.</p>}
            {d.source === "generic" && <p className="small">POST to the address with the key as a Bearer token.</p>}
            {!made.public && d.source !== "generic" && <p className="small warn">GitHub and Linear can reach it only through away access (Settings → Phone → Away from home).</p>}
            <div className="row">{made.key && <button type="button" onClick={() => { void navigator.clipboard.writeText(made.key!); }}>Copy key</button>}<button type="button" onClick={() => { void navigator.clipboard.writeText(made.url); }}>Copy address</button><button type="button" onClick={onBack}>Done</button></div>
          </div>
        )}
        {!made && <div className="row end"><button className="primary" disabled={!dirty || (d.kind === "days" && !d.days.length) || (d.kind === "watch" && d.target === "app" && !args)}>{r ? "Save" : "Create routine"}</button></div>}
      </form>
      {r && (
        <section>
          <div className="field-label">Run history</div>
          {r.runs.length === 0 && <p className="muted small">No runs yet</p>}
          {r.runs.map((x) => <div key={x.ts} className="run"><span className={"run-status " + x.status}>{x.status}</span><span className="muted">{fmt(x.ts)}</span><span className="clamp1">{x.summary}</span><span className="muted run-cost">{x.cost == null ? "" : dollars(x.cost)}</span></div>)}
        </section>
      )}
    </div>
  );
}

// Big preview, colour row, shape row: the same picker when creating a Bot and when editing one.
// Laid out as in the reference's "Create New Bot": the face, the name, the shapes, then the colours in two rows.
export function AvatarPicker({ bot, onChange, onUpload, name, onName, form }: {
  bot: Pick<Bot, "id" | "name" | "color" | "shape" | "avatar">; onChange: (patch: { color?: string; shape?: string }) => void; onUpload?: (f: File) => void;
  name?: string; onName?: (name: string) => void; /** The form the name belongs to: Return in the name sends it. */ form?: string;
}) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <div className="identity">
      <Avatar bot={bot} size={112} />
      {onName && <input dir="auto" className="identity-name" form={form} value={name ?? ""} onChange={(e) => onName(e.target.value)} placeholder="Name your Bot" aria-label="Name" maxLength={60} autoFocus />}
      <div className="shape-row shapes">
        {Object.keys(SHAPES).map((s) => (
          <button type="button" key={s} className={"shape" + (bot.shape === s && !bot.avatar ? " active" : "")} onClick={() => onChange({ shape: s })} aria-label={`Shape: ${s}`}>
            <Avatar bot={{ ...bot, id: `pick-${s}`, shape: s, avatar: 0 }} size={30} still />
          </button>
        ))}
      </div>
      <div className="shape-row swatches">
        {COLORS.map((c) => <button type="button" key={c} className={"swatch" + (bot.color.toLowerCase() === c ? " active" : "")} data-c={c} style={{ background: c }} onClick={() => onChange({ color: c })} aria-label={`Colour ${c}`} />)}
        {onUpload && <>
          <button type="button" className="pill" onClick={() => picker.current?.click()}>Upload</button>
          <input ref={picker} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) onUpload(f); e.target.value = ""; }} />
        </>}
      </div>
    </div>
  );
}

// Every time zone this browser knows, for a Bot's daily routines.
const ZONES: string[] = (() => { try { return (Intl as any).supportedValuesOf("timeZone"); } catch { return []; } })();

/** One note being written or changed. What is typed is held by the list, which may be drawn again meanwhile. */
function NoteForm({ text, set, gone, onSave, onCancel, onError }: { text: string; set: (t: string) => void; /** The note was replaced or forgotten while it was being changed. */ gone?: boolean; onSave: (text: string) => Promise<void>; onCancel: () => void; onError: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(box, text);
  useEffect(() => { const el = box.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, []);
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); if (busy || !text.trim()) return; setBusy(true); void onSave(text.trim()).catch((err) => onError(err.message)).finally(() => setBusy(false)); }}>
      <textarea ref={box} dir="auto" rows={2} maxLength={1000} value={text} readOnly={busy} onChange={(e) => set(e.target.value)} aria-label="Note" placeholder="One fact or preference to remember" />
      {gone && <p className="muted small">This note was changed or forgotten meanwhile. Saving adds yours as a new one.</p>}
      <div className="row end"><button type="button" disabled={busy} onClick={onCancel}>Cancel</button><button className="primary" disabled={busy || !text.trim()}>Save</button></div>
    </form>
  );
}

const NEW_NOTE = "new";
/** What the Bot remembers. `drafts` holds the notes being changed, by id (a new one under NEW_NOTE). */
function MemoryNotes({ bot, notes, drafts, setDrafts, refresh, onError }: {
  bot: Bot; notes: Detail["memory"]; drafts: Record<string, string>; setDrafts: React.Dispatch<React.SetStateAction<Record<string, string>>>; refresh: () => Promise<void>; onError: (m: string) => void;
}) {
  const set = (id: string, text: string) => setDrafts((cur) => ({ ...cur, [id]: text }));
  const drop = (id: string) => setDrafts(({ [id]: _, ...rest }) => rest);
  // The list is read again after a failure too: the note may be gone. Failing to read it is not a failed save.
  const save = (id: string, isNew: boolean) => async (text: string) => {
    try { await (isNew ? api("POST", `/api/bots/${bot.id}/memory`, { text }) : api("PATCH", `/api/memory/${id}`, { text })); }
    catch (e) { await refresh().catch(() => {}); throw e; }
    await refresh().catch(() => {});
    drop(id);
  };
  // One list for both: a note that goes away while it is being changed keeps its box, and does not take the focus again.
  const gone = Object.keys(drafts).filter((id) => id !== NEW_NOTE && !notes.some((m) => m.id === id));
  const rows = [...notes.map((m) => ({ ...m, gone: false })), ...gone.map((id) => ({ id, text: "", gone: true }))];
  const form = (id: string, isNew: boolean) => <NoteForm key={id} text={drafts[id]} set={(t) => set(id, t)} gone={isNew && id !== NEW_NOTE} onSave={save(id, isNew)} onCancel={() => drop(id)} onError={onError} />;
  return (
    <section>
      <div className="row between"><h3>Memory</h3><button className="pill" disabled={NEW_NOTE in drafts} onClick={() => set(NEW_NOTE, "")}>Add a note</button></div>
      {NEW_NOTE in drafts && form(NEW_NOTE, true)}
      {notes.length === 0 && !(NEW_NOTE in drafts) && <p className="muted small">Nothing saved yet. Ask the Bot to remember something, or add a note.</p>}
      {rows.map((m) => m.id in drafts ? form(m.id, m.gone) : (
        <div className="line" key={m.id}>
          <span dir="auto" className="grow">{m.text}</span>
          <button className="link" onClick={() => set(m.id, m.text)}>Edit</button>
          <button className="link" onClick={() => void api("DELETE", `/api/memory/${m.id}`).then(refresh).catch((e) => onError(e.message))}>Forget</button>
        </div>
      ))}
      <p className="muted small">Changes apply from the next “New chat”.</p>
    </section>
  );
}

function DetailsTab({ bot, detail, state, refresh, onError }: Common) {
  const call = (method: string, url: string, body?: unknown) => api(method, url, body).then((r) => refresh().then(() => r)).catch((e) => { onError(e.message); throw e; });
  const quiet = (p: Promise<unknown>) => { p.catch(() => {}); };
  const [openRoutine, setOpenRoutine] = useState<string | null>(null); // routine id, or "new"
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({}); // kept here, so that looking at a routine loses none
  const [copied, setCopied] = useState(false);
  const [template, setTemplate] = useState<string | null>(null);
  const patch = (body: Record<string, unknown>) => quiet(call("PATCH", `/api/bots/${bot.id}`, body));

  if (openRoutine) {
    const r = detail.routines.find((x) => x.id === openRoutine) ?? null;
    const watchable: Watchable[] = state.connectors.filter((c) => detail.connectorIds.includes(c.id)).map((c) => ({
      id: c.id, name: c.name, tools: detail.rules.filter((x) => x.kind === "connector" && x.pattern.startsWith(c.id + ":")).map((x) => x.pattern.slice(c.id.length + 1)),
    }));
    if (r || openRoutine === "new") return <RoutineView key={openRoutine} r={r} bot={bot} apps={watchable} call={call} onBack={() => setOpenRoutine(null)} />;
  }
  return (
    <div className="panel-body">
      <section>
        <AvatarPicker bot={bot} onChange={patch} onUpload={(f) => void upload(`/api/bots/${bot.id}/avatar`, f, "PUT").then(refresh).catch((er) => onError(er.message))} />
        <label className="field">Label<input dir="auto" defaultValue={bot.label} key={bot.label} maxLength={24} placeholder="A short tag shown next to the name, e.g. Daily" onBlur={(e) => { if (e.target.value.trim() !== bot.label) patch({ label: e.target.value.trim() }); }} /></label>
      </section>

      <section>
        <Toggle checked={!!bot.is_primary} onChange={(on) => { if (on) quiet(call("POST", `/api/bots/${bot.id}/primary`, {})); }} label="Primary Bot" hint="Your main point of contact. It offers to take things on and passes work to other Bots. One Bot at a time." />
        {!!bot.is_primary && (() => {
          const ci = detail.routines.find((r) => r.builtin === "checkin");
          const time = ci?.schedule?.time ?? "09:00";
          const set = (enabled: boolean, t = time, wishes?: string) => quiet(call("PUT", `/api/bots/${bot.id}/checkin`, { enabled, time: t, wishes }));
          const wishes = ci?.prompt.split("which goes before the above where they differ:\n")[1] ?? "";
          return <>
            <Toggle checked={!!ci?.enabled} onChange={(on) => set(on)} label="Daily check-in" hint={`${bot.name.trim()} looks over what your other Bots did and what waits for you, and sends you a short note. It runs as a routine, so it counts toward your daily cap.`} />
            {!!ci?.enabled && <label className="field inline">Check in at<input type="time" value={time} onChange={(e) => { if (e.target.value) set(true, e.target.value); }} /></label>}
            {!!ci?.enabled && <label className="field">What to mention, skip, and how to sound
              <textarea dir="auto" rows={3} maxLength={1000} key={wishes} defaultValue={wishes} placeholder="Start with what needs me. Skip the newsletters. Three lines at most." onBlur={(e) => { if (e.target.value.trim() !== wishes) set(true, time, e.target.value.trim()); }} /></label>}
          </>;
        })()}
        <Toggle checked={!!bot.notifications} onChange={(notifications) => { if (notifications && typeof Notification !== "undefined") void Notification.requestPermission(); patch({ notifications }); }} label="Notifications" hint="Tell me when this Bot finishes or needs my OK: here while I'm in another window, and on phones with Notifications on." />
        <Toggle checked={!!bot.auto_review} onChange={(auto_review) => patch({ auto_review })} label="Auto Review" hint="A model checks each action first: low-risk ones run without a card, the rest still ask. Your rules are under Settings → Auto Review. On by default for new Bots. Off: every action asks." />
      </section>

      <section>
        <h3>Setup</h3>
        <BotForm state={state} submitLabel="Save"
          initial={{ name: bot.name, job: bot.job, provider_id: bot.provider_id, model: bot.model, effort: bot.effort, network: !!bot.network, browser: !!bot.browser }}
          onSubmit={async (v) => { await api("PATCH", `/api/bots/${bot.id}`, v); await refresh(); }} />
        <p className="muted small">A Bot reads its job, memory and skills when a conversation starts. Changes apply from the next “New chat”.</p>
      </section>

      <section>
        <h3>Share as a template</h3>
        <p className="muted small">A copy of this Bot for someone else, or for later: its name, job, look and scheduled routines, and the skills they name. Never its memory, chats, logins, connected apps or files.</p>
        {template === null ? (
          <div><button onClick={() => api("GET", `/api/bots/${bot.id}/template`).then((t) => setTemplate(JSON.stringify(t, null, 2))).catch((e) => onError(e.message))}>Show template</button></div>
        ) : (
          <>
            <pre className="copyable template-text">{template}</pre>
            {/* Copied straight from the click, with the text already here: the Mac app's web view refuses a copy that waits for the network. */}
            <div className="row"><button onClick={() => { void navigator.clipboard.writeText(template).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2500); }).catch(() => onError("Could not copy. Select the text and copy it instead.")); }}>{copied ? "Copied" : "Copy template"}</button><button onClick={() => setTemplate(null)}>Hide</button></div>
          </>
        )}
      </section>

      <section>
        <h3>Connected apps</h3>
        {state.connectors.length === 0 && <p className="muted small">None added yet. Use “Connect apps” in the sidebar.</p>}
        {state.connectors.map((c) => {
          const on = detail.connectorIds.includes(c.id);
          return <div key={c.id}><Toggle checked={on} label={c.name} hint={c.description || (c.kind === "remote" ? c.url ?? "" : c.command ?? "")}
            onChange={() => quiet(call("PUT", `/api/bots/${bot.id}/connectors`, { ids: on ? detail.connectorIds.filter((x) => x !== c.id) : [...detail.connectorIds, c.id] }))} />
            {on && <OnlyReads bot={bot} c={c} call={call} />}</div>;
        })}
      </section>

      <section>
        <div className="row between"><h3>Routines</h3><button className="pill" onClick={() => setOpenRoutine("new")}>New routine</button></div>
        {detail.routines.length === 0 && <p className="muted small">None yet. Add one here, or ask in chat to set a routine.</p>}
        <label className="field">Time zone for routines
          <select value={bot.timezone} onChange={(e) => patch({ timezone: e.target.value })}>
            <option value="">This Mac's ({Intl.DateTimeFormat().resolvedOptions().timeZone.replace(/_/g, " ")})</option>
            {ZONES.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
          </select>
        </label>
        <div className="files">
          {detail.routines.map((r) => (
            <button key={r.id} className="file page" onClick={() => setOpenRoutine(r.id)}>
              <span><Icon name="clock" size={14} /> {r.name}</span><span className="muted small">{r.enabled ? r.scheduleText : r.finished ? "finished" : "paused"}</span>
            </button>
          ))}
        </div>
      </section>

      <MemoryNotes bot={bot} notes={detail.memory} drafts={noteDrafts} setDrafts={setNoteDrafts} refresh={refresh} onError={onError} />

      <section>
        <h3>Always allowed</h3>
        {detail.rules.length === 0 && <p className="muted small">Nothing. Every command, site and app tool asks first{bot.auto_review ? " unless Auto Review lets it through" : ""}.</p>}
        {detail.rules.map((r) => (
          <div className="line" key={r.id}>
            <span><RuleWords rule={r} state={state} /></span>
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
        <button className="danger" onClick={() => void sure(`Delete ${bot.name.trim()}?`, { text: "Its conversation, memory, routines and Pages go with it. Files in the workspace stay.", yes: "Delete Bot", danger: true }).then((ok) => { if (ok) quiet(call("DELETE", `/api/bots/${bot.id}`)); })}>Delete Bot</button>
      </section>
    </div>
  );
}
