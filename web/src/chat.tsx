import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api, door, upload, type Bot, type Detail, type Item, type State } from "./api.ts";
import { AppTile, FilePreview, Pictures, fileSize, isImageName, Avatar, Icon, Md, onColor, timeLabel, useAutoGrow } from "./ui.tsx";
import type { PanelTab } from "./panels.tsx";
import { MicListener, ReplyReader, Speaker, VOICES, languageOf, saveVoicePrefs, transcribe, voiceAudio, voicePrefs } from "./voice.ts";
import { useStream } from "./stream.ts";
import { clearComments, commentsAsText, editComment, removeComment, restoreComments, useComments } from "./comments.ts";

const TOOL_LABEL: Record<string, string> = {
  phone_calendar: "Used the iPhone's calendar", phone_reminders: "Used the iPhone's reminders", phone_contacts: "Looked in the iPhone's contacts",
  phone_location: "Read where the iPhone is", phone_timer: "Used a timer on the iPhone", phone_home: "Used Apple Home", phone_health: "Read Apple Health",
  shell: "Ran a command", read_file: "Read a file", write_file: "Wrote a file", list_dir: "Looked in a folder",
  remember: "Saved to memory", save_skill: "Saved a skill", list_skills: "Listed skills", read_skill: "Loaded a skill",
  create_routine: "Created a routine", browser_open: "Opened a page", browser_read: "Read the page", browser_click: "Clicked",
  browser_type: "Typed", browser_sign_in: "Signed in", browser_key: "Pressed a key", browser_back: "Went back", connector_list_tools: "Checked a connector", connector_card: "Showed an app's card",
  connector_call: "Used a connector", message_bot: "Messaged a Bot", page_save: "Wrote a Page", page_read: "Read a Page",
  ask_user: "Asked you", suggest_routine: "Suggested a routine", send_file: "Sent a file", list_routines: "Looked at its routines",
  update_routine: "Changed a routine", set_notifications: "Changed its notifications",
};
/** How an answered approval reads; a draft of an outgoing message was sent or discarded rather than allowed or denied. */
const decidedLabel = (d: any): string =>
  Array.isArray(d.draft) && (d.status === "once" || d.status === "always") ? (d.edited ? "Sent with your edits" : "Sent")
    : Array.isArray(d.draft) && d.status === "deny" ? "Discarded" : d.status === "saved" ? "Saved to Pages, not sent" : DECIDED[d.status] ?? d.status;
const DECIDED: Record<string, string> = { once: "Allowed", always: "Always allowed", deny: "Denied", expired: "Expired", stopped: "Stopped", auto: "Auto-approved" };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// A Bot's working steps (thinking, tool calls, approvals already decided) come in runs between messages. A run
// of two or more shows as one "N steps" line that opens to the detail. What still needs you, or should not be
// missed, stays out of the fold: a pending card is never a step, and a step still running or one that did not
// finish shows under the line, as do pictures a step made and the "Open" link of a Page it wrote.
const isStep = (i: Item) => i.kind === "thinking" || i.kind === "tool" || (i.kind === "approval" && i.data.status !== "pending");
export type Entry = { item: Item } | { steps: Item[] };
export function withSteps(items: Item[]): Entry[] {
  const out: Entry[] = [];
  for (const item of items) {
    const last = out[out.length - 1];
    if (isStep(item) && last && "steps" in last && last.steps[0].bot_id === item.bot_id) last.steps.push(item);
    else out.push(isStep(item) ? { steps: [item] } : { item });
  }
  return out.map((e) => ("steps" in e && e.steps.length === 1 ? { item: e.steps[0] } : e));
}
const stepLabel = (i: Item) =>
  i.kind === "thinking" ? "Thought" : i.kind === "approval" ? decidedLabel(i.data)
    : i.data.status === "running" ? "Working" : i.data.status === "error" ? "Did not finish" : TOOL_LABEL[i.data.tool] ?? i.data.tool;

type StepProps = { steps: Item[]; bot: Bot; onError: (m: string) => void; openPages: () => void };
/** Drawn again only when one of its steps changed: the list of steps is rebuilt whenever any message arrives. */
export const StepGroup = memo(StepGroupView, (a, b) => a.bot.id === b.bot.id && a.onError === b.onError && a.openPages === b.openPages
  && a.steps.length === b.steps.length && a.steps.every((st, i) => st === b.steps[i]));
function StepGroupView({ steps, bot, onError, openPages }: StepProps) {
  const [open, setOpen] = useState(false);
  const counts = new Map<string, number>();
  for (const st of steps) { const l = stepLabel(st); counts.set(l, (counts.get(l) ?? 0) + 1); }
  const outline = [...counts].map(([l, n]) => (n > 1 ? `${l} ×${n}` : l)).join(" · ");
  const loose = open ? [] : steps.filter((st) => st.kind === "tool" && (st.data.status === "running" || st.data.status === "error"));
  const pages = open ? [] : steps.filter((st, i) => st.kind === "tool" && st.data.tool === "page_save" && st.data.status === "done"
    && !steps.slice(i + 1).some((later) => later.kind === "tool" && later.data.tool === "page_save" && later.data.summary === st.data.summary)); // a Page written twice: one link
  const pics: string[] = open ? [] : steps.flatMap((st) => (st.kind === "tool" ? st.data.pics ?? [] : []));
  return (
    <>
      <div className={"stepfold" + (open ? " open" : "")}>
        <div className="stepfold-line">
          <button className="stepfold-head" onClick={() => setOpen(!open)} aria-expanded={open} title={open ? "Hide the steps" : "Show the steps"}>
            <span className="stepfold-count">{steps.length} steps</span><span className="stepfold-outline">{outline}</span>
          </button>
          {pages.map((pg) => <button key={pg.id} className="link" onClick={openPages}>Open {pg.data.summary || "the Page"}</button>)}
        </div>
        {open && <div className="stepfold-body">{steps.map((st) => <ItemView key={st.id} item={st} bot={bot} onError={onError} openPages={openPages} />)}</div>}
      </div>
      {loose.map((st) => <ItemView key={st.id} item={st} bot={bot} onError={onError} openPages={openPages} />)}
      {pics.length > 0 && <Pictures paths={pics} />}
    </>
  );
}

/** Things asked of the chat on screen from elsewhere in the app (a shortcut, a menu, a link). */
export const ask = {
  find: () => window.dispatchEvent(new CustomEvent("botclaw-find")),
  /** Put text in the message box of the open chat. `quote` adds it as a quotation to what is there; without it the
   *  text goes in only if the box is empty. */
  prefill: (text: string, o: { chat?: string; quote?: boolean } = {}) => window.dispatchEvent(new CustomEvent("botclaw-prefill", { detail: { text, ...o } })),
  members: () => window.dispatchEvent(new CustomEvent("botclaw-members")),
  /** Open Connect apps (a connected app's card in a chat). */
  apps: () => window.dispatchEvent(new CustomEvent("botclaw-apps")),
  /** Attach files to the message being written in the open chat (a file opened with the Mac app). */
  attach: (files: File[], chat?: string) => {
    waitingFiles = { files, chat, at: Date.now() };
    window.dispatchEvent(new CustomEvent("botclaw-attach", { detail: { chat } }));
  },
};
// Files on their way to a message box. They wait here for a moment when the chat is not on screen yet (the app
// was opened with a file and is still loading), and whichever message box they are for takes them once.
let waitingFiles: { files: File[]; chat?: string; at: number } | null = null;
export function takeFiles(chat: string): File[] {
  const w = waitingFiles;
  if (!w || (w.chat && w.chat !== chat)) return [];
  waitingFiles = null;
  return Date.now() - w.at < 20_000 ? w.files : [];
}
export function useAsked<T = undefined>(name: "find" | "prefill" | "members" | "attach", then: (detail: T) => void) {
  const ref = useRef(then); ref.current = then;
  useEffect(() => {
    const on = (e: Event) => ref.current((e as CustomEvent).detail);
    window.addEventListener("botclaw-" + name, on);
    return () => window.removeEventListener("botclaw-" + name, on);
  }, [name]);
}
export type Prefill = { text: string; chat?: string; quote?: boolean };
/** What the message box holds after a prefill, or null to leave it alone. */
export const prefilled = (draft: string, p: Prefill) =>
  p.quote ? (draft.trim() ? draft.replace(/\s+$/, "") + "\n\n" : "") + p.text.trim().split("\n").map((l) => "> " + l).join("\n") + "\n\n" : draft.trim() ? null : p.text;

/** Find in the chat on screen (⌘F). Matches are marked where they are; Enter and the arrows step through them,
 *  starting from the newest. It reads what is drawn, so it finds what you can see. */
export function FindBar({ scroller, stick, stamp, more, loadAll, onClose }: {
  scroller: React.RefObject<HTMLDivElement | null>; stick: React.MutableRefObject<boolean>; stamp: unknown;
  more?: boolean; loadAll?: () => Promise<void>; onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const [count, setCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const ranges = useRef<Range[]>([]);
  const lastQ = useRef("");
  const input = useRef<HTMLInputElement>(null);
  const marks = (CSS as any).highlights as Map<string, unknown> | undefined, Mark = (window as any).Highlight;
  useAsked("find", () => { input.current?.focus(); input.current?.select(); });
  useEffect(() => {
    const needle = q.trim().toLowerCase(), root = scroller.current, found: Range[] = [];
    if (root && needle) {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n && found.length < 3000; n = walk.nextNode()) {
        const text = n.nodeValue!.toLowerCase();
        let i = text.indexOf(needle);
        if (i < 0 || (n.parentElement as any)?.checkVisibility?.({ contentVisibilityAuto: true, visibilityProperty: true }) === false) continue;
        for (; i >= 0; i = text.indexOf(needle, i + needle.length)) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + needle.length); found.push(r); }
      }
    }
    ranges.current = found;
    setCount(found.length);
    const fresh = lastQ.current !== needle, last = Math.max(0, found.length - 1);
    lastQ.current = needle;
    setAt((cur) => (fresh ? last : Math.min(cur, last)));
    if (marks && Mark) { if (found.length) marks.set("find", new Mark(...found)); else marks.delete("find"); }
  }, [q, stamp]); // eslint-disable-line
  useEffect(() => {
    const r = ranges.current[at];
    if (marks && Mark) { if (r) marks.set("find-current", new Mark(r)); else marks.delete("find-current"); }
    if (!r) return;
    stick.current = false;
    (r.startContainer.parentElement as HTMLElement | null)?.scrollIntoView({ block: "center" });
  }, [at, count, q]); // eslint-disable-line
  useEffect(() => () => { marks?.delete("find"); marks?.delete("find-current"); }, []); // eslint-disable-line
  const step = (by: number) => { if (count) setAt((i) => (i + by + count) % count); };
  return (
    <div className="findbar" role="search">
      <Icon name="search" size={14} />
      <input ref={input} autoFocus value={q} placeholder="Find in this chat" aria-label="Find in this chat" onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } else if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? 1 : -1); } }} />
      <span className="muted small find-count" role="status">{q.trim() ? (count ? `${at + 1} of ${count}` : "No matches") : ""}</span>
      {more && loadAll && <button className="link small" disabled={loading} onClick={() => { setLoading(true); void loadAll().finally(() => setLoading(false)); }} title="Only the newest part of this chat is loaded">{loading ? "Loading…" : "Search earlier messages too"}</button>}
      <button className="round quiet" disabled={!count} onClick={() => step(-1)} aria-label="Previous match" title="Previous (Enter)"><Icon name="up" size={15} /></button>
      <button className="round quiet" disabled={!count} onClick={() => step(1)} aria-label="Next match" title="Next (⇧Enter)"><Icon name="down" size={15} /></button>
      <button className="round quiet" onClick={onClose} aria-label="Close find" title="Close (Esc)"><Icon name="x" size={15} /></button>
    </div>
  );
}

/** After a search: scroll the found message into the middle and mark it for a moment. */
export function useFocusItem(scroller: React.RefObject<HTMLDivElement | null>, stick: React.MutableRefObject<boolean>, focus: string | null | undefined, ready: unknown, done?: () => void) {
  useEffect(() => {
    if (!focus) return;
    const el = scroller.current?.querySelector<HTMLElement>(`[data-item="${CSS.escape(focus)}"]`);
    if (!el) return;
    stick.current = false;
    el.scrollIntoView({ block: "center" });
    el.classList.add("found");
    const t = setTimeout(() => el.classList.remove("found"), 2400);
    done?.();
    return () => clearTimeout(t);
  }, [focus, ready]); // eslint-disable-line
}

// Tint @mentions in plain message text.
function withMentions(text: string) {
  return text.split(/((?<![\w.])@[\w-]+)/g).map((part, i) => (/^@[\w-]+$/.test(part) ? <span key={i} className="mention">{part}</span> : part));
}

export const REACTIONS = ["👍", "❤️", "😂", "😮", "🙏", "👎"];

/** On hover: react to a message, and reply to it where replies are offered. The reaction shows under it. */
function Actions({ item, onReply, onError }: { item: Item; onReply?: (item: Item) => void; onError: (m: string) => void }) {
  const react = (emoji: string | null) => api("POST", `/api/items/${item.id}/react`, { emoji }).catch((e) => onError(e.message));
  return (
    <>
      <span className="msg-actions" role="toolbar" aria-label="Message actions">
        {REACTIONS.map((r) => <button key={r} className={item.data.reaction === r ? "on" : ""} onClick={() => react(item.data.reaction === r ? null : r)} aria-label={`React ${r}`}>{r}</button>)}
        {onReply && <button onClick={() => onReply(item)} aria-label="Reply" title="Reply"><Icon name="reply" size={14} /></button>}
        <CopyButton text={String(item.data.text ?? "")} />
      </span>
      {item.data.reaction && <button className="reaction" onClick={() => react(null)} title="Remove reaction">{item.data.reaction}</button>}
    </>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  if (!text) return null;
  return <button onClick={() => { void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }} aria-label="Copy message" title={done ? "Copied" : "Copy"}><Icon name={done ? "check" : "copy"} size={14} /></button>;
}

/** A voice memo from a Bot: its words, spoken in the Mac's natural voice when played (the speech route makes the
 *  audio on the Mac; nothing is stored). Without that voice, the browser's own voice reads it. */
let playing: { stop: () => void } | null = null;
// A tenth of a second of silence (WAV), to start a player during a click.
const SILENCE = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQQAAAAAAAAA";
let warmed = false;
function VoiceMemo({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "loading" | "playing">("idle");
  const stopRef = useRef<() => void>(() => {});
  useEffect(() => () => stopRef.current(), []);
  // The Mac's voice takes a while to load the first time, so it starts loading as soon as a memo is on screen.
  useEffect(() => { if (!warmed) { warmed = true; api("POST", "/api/speech/warm", {}).catch(() => {}); } }, []);
  const play = async () => {
    if (state !== "idle") { stopRef.current(); return; }
    playing?.stop();
    setState("loading");
    const done = () => { setState("idle"); if (playing?.stop === stopRef.current) playing = null; };
    // The player is made here, during the click: a web view lets a page play sound only from a click, and the
    // audio itself arrives later, from the Mac.
    const audio = new Audio(SILENCE);
    void audio.play().catch(() => {});   // starts the player inside the click; the voice replaces the silence
    stopRef.current = () => { audio.pause(); done(); };
    try {
      const res = await fetch("/api/speech", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
      if (!res.ok) throw new Error("no voice");
      const url = URL.createObjectURL(await res.blob());
      audio.src = url;
      stopRef.current = () => { audio.pause(); URL.revokeObjectURL(url); done(); };
      audio.onended = stopRef.current;
      playing = { stop: stopRef.current };
      await audio.play();
      setState("playing");
    } catch {
      if (!("speechSynthesis" in window)) return done();
      const u = new SpeechSynthesisUtterance(text);
      stopRef.current = () => { speechSynthesis.cancel(); done(); };
      u.onend = done;
      playing = { stop: stopRef.current };
      speechSynthesis.speak(u);
      setState("playing");
    }
  };
  const secs = Math.max(2, Math.round(text.split(/\s+/).length / 2.6));
  return (
    <button className="memo-play" onClick={play} aria-label={state === "idle" ? "Play voice memo" : "Stop voice memo"}>
      <span className="memo-icon"><Icon name={state === "idle" ? "play" : "stop"} size={13} /></span>
      <span className="memo-wave" aria-hidden="true">{Array.from({ length: 22 }, (_, i) => <i key={i} style={{ height: 4 + ((i * 7) % 11) }} className={state === "playing" ? "on" : ""} />)}</span>
      <span className="muted small">{state === "loading" ? "…" : `Voice memo · 0:${String(secs).padStart(2, "0")}`}</span>
    </button>
  );
}

/** The message a reply answers, quoted at its top. Clicking it shows the original if it is on screen. */
function Quote({ to }: { to: { id: string; who: string; text: string } }) {
  const show = () => {
    const el = document.querySelector<HTMLElement>(`[data-item="${CSS.escape(to.id)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.add("found"); setTimeout(() => el.classList.remove("found"), 2400);
  };
  return <button className="quote" onClick={show}><strong>{to.who}</strong><span>{to.text}</span></button>;
}

type ItemProps = {
  item: Item; bot: Bot; onError: (m: string) => void; openPages: () => void;
  /** Show the react bar (and Reply, with onReply) on chat messages. */
  actions?: boolean; onReply?: (item: Item) => void;
};
/** A message is drawn again only when it changed itself, not when another arrives or the Bot's status moves. */
export const ItemView = memo(ItemViewInner, (a, b) => a.item === b.item && a.bot.id === b.bot.id && a.actions === b.actions
  && a.onError === b.onError && a.openPages === b.openPages && a.onReply === b.onReply);
function ItemViewInner({ item, bot, onError, openPages, actions, onReply }: ItemProps) {
  const d = item.data;
  const bar = actions ? <Actions item={item} onReply={onReply} onError={onError} /> : null;
  switch (item.kind) {
    case "user":
      return (
        <div className={"msg user" + (d.origin !== "chat" ? " auto" : "") + (d.reaction ? " reacted" : "")} data-item={item.id}>
          {d.origin === "chat" && bar}
          {d.replyTo && <Quote to={d.replyTo} />}
          {d.origin === "routine" && <div className="tag">Routine · {d.routineName}</div>}
          {d.origin === "webhook" && <div className="tag">Webhook · {d.routineName}</div>}
          {d.origin === "bot" && <div className="tag">From {d.from}</div>}
          {d.via && <div className="tag via">via {d.via}</div>}
          {withMentions(d.text)}
          {d.files?.some(isImageName) && <Pictures paths={d.files.filter(isImageName)} />}
          {d.files?.some((f: string) => !isImageName(f)) && <div className="filecards">{d.files.filter((f: string) => !isImageName(f)).map((f: string) => <FileCard key={f} path={f} name={f.replace(/^uploads\/[a-z0-9]+-/, "")} />)}</div>}
        </div>
      );
    case "assistant":
      return <><div className={"msg bot" + (d.reaction ? " reacted" : "") + (d.voice ? " memo" : "")} data-item={item.id}>{bar}{d.voice && <VoiceMemo text={d.text} />}<Md>{d.text}</Md></div>{d.pics?.length > 0 && <Pictures paths={d.pics} />}{d.links?.length > 0 && <LinkCards links={d.links} bot={item.bot_id} />}</>;
    case "handoff":
      return (
        <div className={"msg bot handoff" + (d.reaction ? " reacted" : "")} data-item={item.id}>
          {bar}
          <div className="tag">{d.to ? `Sent to ${d.to}` : `Answer from ${d.from}`}</div>
          {d.text}
        </div>
      );
    case "thinking":
      return <details className="trace"><summary>Thought</summary><div className="trace-body">{d.text}</div></details>;
    case "tool":
      return (
        <>
        <details className={"trace " + d.status}>
          <summary>
            <span>{d.status === "running" ? "Working" : d.status === "error" ? "Did not finish" : TOOL_LABEL[d.tool] ?? d.tool}</span>
            {d.summary && <code>{d.summary}</code>}
            {d.tool === "page_save" && d.status === "done" && <button className="link" onClick={(e) => { e.preventDefault(); openPages(); }}>Open</button>}
          </summary>
          {d.output && <pre>{d.output}</pre>}
        </details>
        {d.pics?.length > 0 && <Pictures paths={d.pics} />}
        </>
      );
    case "approval": {
      if (d.status !== "pending") {
        return (
          <div className={"decided " + d.status}>
            <span>{decidedLabel(d)}</span> · {d.title}
            {d.status === "auto" && d.reason ? <span className="muted"> · {d.reason}</span> : null}
            <code>{String(d.summary).split("\n")[0].slice(0, 120)}</code>
          </div>
        );
      }
      if (Array.isArray(d.draft)) return <DraftCard item={item} onError={onError} />;
      const decide = (decision: string) => api("POST", `/api/approvals/${item.id}`, { decision }).catch((e) => onError(e.message));
      return (
        <div className="card approval">
          <div className="card-label">Needs your OK{d.origin !== "chat" ? " · started without you, expires in 30 minutes" : ""}</div>
          <div className="card-title">{cap(d.title)}</div>
          <pre className="card-detail">{d.summary}</pre>
          {d.reason && <div className="card-reason">{d.reason}</div>}
          {d.warning && <div className="card-warning">{d.warning}</div>}
          <div className="row">
            <button className="primary" onClick={() => decide("once")}>Allow once</button>
            {d.rule && !door.limited && <button onClick={() => decide("always")}>Always allow {d.rule.kind === "command" ? <code>{d.rule.pattern}</code> : d.rule.kind === "connector" ? "this tool" : d.rule.kind === "phone" ? "this on your iPhone" : "on this site"}</button>}
            <button onClick={() => decide("deny")}>Deny</button>
          </div>
        </div>
      );
    }
    case "secure_form":
      return <SecureForm item={item} onError={onError} />;
    case "question":
      return <Question item={item} onError={onError} />;
    case "suggestion":
      return <Suggested item={item} onError={onError} />;
    case "file":
      return isImageName(d.path)
        ? <div data-item={item.id}>{d.note && <div className="msg bot">{d.note}</div>}<Pictures paths={[d.path]} /></div>
        : <div className="filecards sent" data-item={item.id}><FileCard path={d.path} name={d.name} size={d.size} note={d.note} /></div>;
    case "connector":
      return <ConnectorCard item={item} bot={bot} />;
    case "call":
      return <CallCard item={item} bot={bot} />;
    case "divider":
      return <div className="divider">{d.text}</div>;
    case "error":
      return <div className="msg bot error-msg">{d.text}</div>;
    default:
      return null;
  }
}

// The connected apps as the app knows them now, for cards in a chat (App.tsx keeps this current).
let liveApps: { connectors: State["connectors"]; given: Record<string, string[]> } = { connectors: [], given: {} };
const appWatchers = new Set<() => void>();
export function setLiveApps(connectors: State["connectors"], bot?: { id: string; connectorIds: string[] }) {
  const given = bot ? { ...liveApps.given, [bot.id]: bot.connectorIds } : liveApps.given;
  if (connectors === liveApps.connectors && given[bot?.id ?? ""] === liveApps.given[bot?.id ?? ""]) return;
  liveApps = { connectors, given };
  appWatchers.forEach((f) => f());
}
const watchApps = (f: () => void) => { appWatchers.add(f); return () => { appWatchers.delete(f); }; };

/** A connected app in the chat: its name, whether it is connected and whether this Bot may use it, and Manage. */
function ConnectorCard({ item, bot }: { item: Item; bot: Bot }) {
  const apps = useSyncExternalStore(watchApps, () => liveApps);
  const d = item.data;
  const c = apps.connectors.find((x) => x.id === d.connector);
  const may = apps.given[bot.id];   // not known for every Bot of a group chat: then the card does not say
  const state = c?.status?.state;
  const [words, tone] = !c ? ["Not connected", ""] : state === "needs-sign-in" ? ["Needs sign-in", "warn"] : state === "error" ? ["Could not connect", "bad"]
    : may && !may.includes(c.id) ? [`Added · ${bot.name.trim()} may not use it yet`, ""]
    : state === "connected" ? ["Connected", may ? "ok" : ""] : ["Added · connects when it is used", ""];
  return (
    <div className="card appcard" data-item={item.id}>
      <AppTile name={c?.name ?? String(d.name ?? "App")} size={38} />
      <span className="appcard-text">
        <span className="appcard-name">{c?.name ?? String(d.name ?? "App")}{tone === "ok" && <span className="appcard-tick" aria-label="Connected"><Icon name="check" size={9} /></span>}</span>
        <span className={"appcard-state " + tone}>{words}</span>
        {d.note && <span className="muted small">{d.note}</span>}
      </span>
      {door.limited
        ? <span className="muted small">On the Mac</span>
        : <button className="primary appcard-go" onClick={() => ask.apps()}>{c ? "Manage" : "Connect"}</button>}
    </div>
  );
}

/** Links in an answer to pages the Bot itself opened, as a row of cards: the picture its browser took, the title,
 *  the page's own line about itself, and the site. Nothing is loaded from the link here. */
function LinkCards({ links, bot }: { links: { url: string; title: string; about: string; site: string; shot: string }[]; bot: string }) {
  return (
    <div className="linkcards">
      {links.map((l) => (
        <a className="linkcard" key={l.url} href={l.url} target="_blank" rel="noreferrer noopener" title={l.url}>
          {l.shot && <img className="linkcard-pic" src={`/api/bots/${bot}/seen/${l.shot}.jpg`} alt="" loading="lazy" decoding="async" onError={(e) => { e.currentTarget.style.display = "none"; }} />}
          <span className="linkcard-title">{l.title}</span>
          {l.about && <span className="linkcard-about">{l.about}</span>}
          <span className="linkcard-site"><Icon name="link" size={12} />{l.site}</span>
        </a>
      ))}
    </div>
  );
}

/** A file in the chat: its name and size, opened by a click. */
function FileCard({ path, name, size, note }: { path: string; name: string; size?: number; note?: string }) {
  const [open, setOpen] = useState(false);
  const kind = (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? "file").toUpperCase();
  return (
    <>
      <button type="button" className="filecard" onClick={() => setOpen(true)} title={`Open ${path}`}>
        <span className="filecard-icon"><Icon name="file" size={15} /></span>
        <span className="filecard-text"><span className="filecard-name">{name}</span><span className="muted small">{[kind, size != null ? fileSize(size) : "", note].filter(Boolean).join(" · ")}</span></span>
      </button>
      {open && <FilePreview path={path} onClose={() => setOpen(false)} />}
    </>
  );
}

/** A question from a Bot with its choices as lettered buttons. Typing an answer in the message box works too. */
function Question({ item, onError }: { item: Item; onError: (m: string) => void }) {
  const d = item.data;
  const [busy, setBusy] = useState(false);
  if (d.status !== "pending") {
    return <div className={"decided " + (d.status === "answered" ? "once" : "closed")} data-item={item.id}><span>{d.status === "answered" ? "Answered" : "Question closed"}</span> · {d.text}{d.status === "answered" ? <code>{d.answer}</code> : null}</div>;
  }
  const answer = (a: string) => { setBusy(true); api("POST", `/api/questions/${item.id}`, { answer: a }).catch((e) => onError(e.message)).finally(() => setBusy(false)); };
  return (
    <div className="card question" data-item={item.id}>
      <div className="card-label">Question</div>
      <div className="card-title">{d.text}</div>
      <div className="options">
        {(d.options as string[]).map((o, i) => (
          <button key={i} disabled={busy} onClick={() => answer(o)}><span className="option-letter">{String.fromCharCode(65 + i)}</span><span>{o}</span></button>
        ))}
      </div>
      <div className="muted small">Or type your own answer below.</div>
    </div>
  );
}

/** A routine the Bot suggests. It becomes a routine only when you choose Add. */
function Suggested({ item, onError }: { item: Item; onError: (m: string) => void }) {
  const d = item.data;
  const [busy, setBusy] = useState(false);
  if (d.status !== "pending") {
    return <div className={"decided " + (d.status === "added" ? "once" : "deny")} data-item={item.id}><span>{d.status === "added" ? "Routine added" : "Suggestion dismissed"}</span> · {d.name}<code>{d.scheduleText}</code></div>;
  }
  const decide = (add: boolean) => { setBusy(true); api("POST", `/api/suggestions/${item.id}`, { add }).catch((e) => onError(e.message)).finally(() => setBusy(false)); };
  return (
    <div className="card suggested" data-item={item.id}>
      <div className="card-label">Suggested routine</div>
      <div className="card-title">{d.name}</div>
      <div className="card-reason"><Icon name="clock" size={13} /> {cap(String(d.scheduleText ?? ""))}</div>
      {d.why && <div className="card-reason">{d.why}</div>}
      <details className="card-more"><summary>What it would do</summary><pre className="card-detail">{d.prompt}</pre></details>
      <div className="row">
        <button className="primary" disabled={busy} onClick={() => decide(true)}>Add</button>
        <button disabled={busy} onClick={() => decide(false)}>Dismiss</button>
      </div>
    </div>
  );
}

const callLength = (s: number) => (s < 60 ? `${s} sec` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} sec` : ""}`);
/** A voice chat that ended: how long it lasted, and what was said if you open it. */
function CallCard({ item, bot }: { item: Item; bot: Bot }) {
  const d = item.data;
  const [open, setOpen] = useState(false);
  return (
    <div className="card call" data-item={item.id}>
      <div className="call-head">
        <span className="call-icon"><Icon name="phone" size={15} /></span>
        <span className="call-text"><strong>Voice chat</strong><span className="muted small">{callLength(d.seconds)} · {timeLabel(item.ts)}</span></span>
        <button onClick={() => setOpen(!open)} aria-expanded={open}>{open ? "Hide transcript" : "Show transcript"}</button>
      </div>
      {open && <div className="call-lines">{(d.lines as { who: string; text: string }[]).map((l, i) => <p key={i}><strong>{l.who === "you" ? "You" : bot.name.trim()}</strong> {l.text}</p>)}</div>}
    </div>
  );
}

// Asks for a login without the Bot seeing it: what is typed here goes to the app and straight into the page.
/** An outgoing email or chat message a Bot prepared: read it, change it if needed, then Send, Discard, or Save Draft
 *  (kept as a Page with your changes, and not sent). */
type DraftField = { key: string; label: string; value: string; long: boolean; editable: boolean };
function DraftCard({ item, onError }: { item: Item; onError: (m: string) => void }) {
  const d = item.data, fields = d.draft as DraftField[];
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.key, f.value])));
  const [busy, setBusy] = useState(false);
  const edited = fields.some((f) => f.editable && values[f.key] !== f.value);
  const decide = (decision: string) => {
    setBusy(true);
    api("POST", `/api/approvals/${item.id}`, decision === "deny" ? { decision } : { decision, edits: Object.fromEntries(fields.filter((f) => f.editable).map((f) => [f.key, values[f.key]])) })
      .catch((e) => { onError(e.message); setBusy(false); });
  };
  const set = (key: string, v: string) => setValues((cur) => ({ ...cur, [key]: v }));
  // Laid out as Grok Bot's draft card: the app it goes out through, the subject in bold, one line per recipient
  // field with a rule under it, the message as plain text, and Send at the bottom right.
  const heading = fields.find((f) => !f.long && (f.key === "subject" || f.key === "title"));
  const app = String(d.app ?? "").trim() || cap(d.title);
  return (
    <div className="card approval draft">
      <div className="draft-head">
        <AppTile name={app} size={18} />
        <span className="draft-app-name">{app}</span>
        <span className="draft-state">Needs approval{d.origin !== "chat" ? " · started without you, expires in 30 minutes" : ""}</span>
      </div>
      {heading && (heading.editable
        ? <input className="draft-subject" value={values[heading.key]} disabled={busy} onChange={(e) => set(heading.key, e.target.value)} aria-label={heading.label} placeholder={heading.label} />
        : <div className="draft-subject">{heading.value}</div>)}
      <div className="draft-fields">
        {fields.filter((f) => !f.long && f !== heading).map((f) => (
          <label className="draft-line" key={f.key}>
            <span>{f.label}</span>
            {f.editable ? <input value={values[f.key]} disabled={busy} onChange={(e) => set(f.key, e.target.value)} aria-label={f.label} /> : <span className="draft-fixed">{f.value}</span>}
          </label>
        ))}
        {fields.filter((f) => f.long).map((f, _i, all) => (<Fragment key={f.key}>
          {all.length > 1 && <span className="muted small">{f.label}</span>}
          <textarea className="draft-body" value={values[f.key]} disabled={busy} aria-label={f.label}
            rows={Math.min(14, Math.max(2, values[f.key].split("\n").length))} onChange={(e) => set(f.key, e.target.value)} />
        </Fragment>))}
      </div>
      {d.reason && <div className="card-reason">{d.reason}</div>}
      {d.warning && <div className="card-warning">{d.warning}</div>}
      <div className="draft-foot">
        {d.rule && !door.limited && <button className="link" disabled={busy} title="Send this, and let this Bot use this tool without a draft from now on"
          onClick={() => { if (confirm("Send this, and from now on let this Bot use this tool without showing you a draft first?")) decide("always"); }}>Stop drafting</button>}
        <span className="grow" />
        <button className="link" disabled={busy} onClick={() => decide("deny")}>Discard</button>
        <button className="link" disabled={busy} title="Keep it as a Page, with your changes. Nothing is sent." onClick={() => decide("save")}>Save Draft</button>
        <button className="primary" disabled={busy} onClick={() => decide("once")}>{edited ? "Send with my edits" : "Send"}</button>
      </div>
    </div>
  );
}

function SecureForm({ item, onError }: { item: Item; onError: (m: string) => void }) {
  const d = item.data;
  // From another Mac a login can be typed for this one sign-in, but saving it to the vault stays on that Mac.
  const [v, setV] = useState({ username: "", password: "", save: !door.limited });
  const [busy, setBusy] = useState(false);
  if (d.status !== "pending") {
    return <div className={"decided " + (d.status === "filled" ? "auto" : "deny")}><span>{d.status === "filled" ? "Filled into the page" : "Sign-in form closed"}</span> · {d.site}{d.status === "filled" ? <span className="muted"> · secret values were never shown to your Bot</span> : null}</div>;
  }
  const answer = (body: Record<string, unknown>) => { setBusy(true); api("POST", `/api/secure-forms/${item.id}`, body).catch((e) => onError(e.message)).finally(() => setBusy(false)); };
  return (
    <form className="card approval" onSubmit={(e) => { e.preventDefault(); answer(v); }}>
      <div className="card-label">Secure Form{d.origin !== "chat" ? " · started without you, expires in 30 minutes" : ""}</div>
      <div className="card-title">Sign in to {d.site}</div>
      <div className="card-reason">Never shown to your Bot. Filled directly to {d.site}.</div>
      <input placeholder="Username or email" autoComplete="off" value={v.username} onChange={(e) => setV({ ...v, username: e.target.value })} required aria-label="Username or email" />
      <input type="password" placeholder="Password" autoComplete="off" value={v.password} onChange={(e) => setV({ ...v, password: e.target.value })} required aria-label="Password" />
      {!door.limited && <label className="check small"><input type="checkbox" checked={v.save} onChange={(e) => setV({ ...v, save: e.target.checked })} /><span>Securely save to the Bots' vault</span></label>}
      <div className="row">
        <button className="primary" disabled={busy}>Fill</button>
        <button type="button" disabled={busy} onClick={() => answer({ cancel: true })}>Cancel</button>
      </div>
    </form>
  );
}

// Voice chat: a spoken back-and-forth with one Bot. This Mac's own Hebrew and English models turn speech into text
// and read replies aloud (server/voice.ts); until they are ready, the browser does both. What is said is sent as an
// ordinary message marked as spoken, so everything stays in the transcript and the Bot answers briefly. The reply is
// read aloud a sentence at a time while it is still being written. Speech never answers an approval card: the Bot
// says it is waiting and the card is answered on screen.
function VoiceChat({ bot, detail, onClose, onError }: { bot: Bot; detail: Detail; onClose: () => void; onError: (m: string) => void }) {
  const written = useStream().text;
  const [phase, setPhase] = useState<"listening" | "thinking" | "speaking" | "waiting-ok">("listening");
  const [muted, setMuted] = useState(false);
  const [heard, setHeard] = useState("");
  /** Who hears you: the Mac's models, or the browser while they are not ready. Null while the Mac gets ready. */
  const [hearing, setHearing] = useState<"mac" | "browser" | null>(null);
  const [writing, setWriting] = useState(false);
  const [lines, setLines] = useState(false);
  const [settings, setSettings] = useState(false);
  const [prefs, setPrefs] = useState(voicePrefs);
  const change = (p: Partial<typeof prefs>) => { const next = { ...prefs, ...p }; setPrefs(next); saveVoicePrefs(next); };
  /** When this call began: what was said since then is its transcript, and its card when you hang up. */
  const started = useRef(Date.now());
  const said = useMemo(() => detail.items.filter((i) => i.ts >= started.current && ((i.kind === "user" && i.data.spoken) || i.kind === "assistant") && i.data.text), [detail.items]);
  const recog = useRef<any>(null);
  const mic = useRef<MicListener | null>(null);
  const alive = useRef(true);
  /** The turn being answered: the items it has taken note of, whether the Bot was seen working, whether anything of
   *  its answer was given to the voice, whether the card was announced, and when the Bot was first seen to be done. */
  const turn = useRef<{ seen: Set<string>; began: number; ran: boolean; said: boolean; card: boolean; endedAt: number } | null>(null);
  const reader = useRef(new ReplyReader());
  /** The language of the last thing said in this call, by you or the Bot: it decides words too short to tell. */
  const lastLanguage = useRef(/^he\b/.test(navigator.language) ? "he" : "");
  const phaseRef = useRef(phase); phaseRef.current = phase;
  const mutedRef = useRef(muted); mutedRef.current = muted;
  const hearingRef = useRef(hearing); hearingRef.current = hearing;
  const itemsRef = useRef(detail.items); itemsRef.current = detail.items;
  const runningRef = useRef(bot.running); runningRef.current = bot.running;
  const pendingCard = detail.items.some((i) => (i.kind === "approval" || i.kind === "secure_form") && i.data.status === "pending");
  const pendingRef = useRef(pendingCard); pendingRef.current = pendingCard;
  const Speech = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

  const sayInBrowser = (text: string) => new Promise<void>((then) => {
    if (!("speechSynthesis" in window)) { then(); return; }
    const u = new SpeechSynthesisUtterance(text);
    u.lang = /[\u0590-\u05FF]/.test(text) ? "he-IL" : navigator.language;
    u.onend = u.onerror = () => then();
    speechSynthesis.speak(u);
  });
  // Where the turn stands, worked out afresh whenever something changes or the voice falls silent. The turn is over,
  // and listening starts again, once the Bot has stopped and everything it wrote has been spoken.
  const settle = () => {
    const t = turn.current;
    if (!t || !alive.current) return;
    if (pendingRef.current) { setPhase("waiting-ok"); return; }
    if (speaker.current.busy) { setPhase("speaking"); return; }
    // A message that went out but was never seen to start is given twenty seconds before listening again.
    if (runningRef.current || (!t.ran && !t.said && Date.now() - t.began < 20_000)) { setPhase("thinking"); return; }
    if (!t.said) {
      // The Bot stopped with nothing read aloud. Its last message can be noticed a moment after it stops.
      if (!t.endedAt) { t.endedAt = Date.now(); setTimeout(settle, 1500); return; }
      if (Date.now() - t.endedAt < 1400) return;
    }
    turn.current = null;
    setPhase("listening");
  };
  const settleRef = useRef(settle); settleRef.current = settle;
  // The Mac's voices, a sentence at a time; whatever they cannot read, the browser reads.
  const speaker = useRef<Speaker>(null as unknown as Speaker);
  speaker.current ??= new Speaker(sayInBrowser, () => settleRef.current());

  const send = (text: string) => {
    if (!text.trim()) return;
    setHeard(text.trim());
    reader.current.reset();
    turn.current = { seen: new Set(itemsRef.current.map((i) => i.id)), began: Date.now(), ran: false, said: false, card: false, endedAt: 0 };
    setPhase("thinking");
    api("POST", `/api/bots/${bot.id}/messages`, { text: text.trim(), spoken: true }).then(() => setTimeout(() => settleRef.current(), 20_500)).catch((e) => { onError(e.message); turn.current = null; setPhase("listening"); });
  };
  const stopHearing = () => { mic.current?.listen(false); try { recog.current?.abort(); } catch {} };
  const listen = () => {
    if (!alive.current || mutedRef.current || phaseRef.current !== "listening") return;
    if (hearingRef.current === "mac") { mic.current?.listen(true); return; }
    if (hearingRef.current !== "browser" || !Speech) return;
    try { recog.current?.abort(); } catch {}
    const r = new Speech();
    const chosen = voicePrefs().language;
    r.continuous = false; r.interimResults = false; r.lang = chosen === "he" ? "he-IL" : chosen === "en" ? "en-US" : navigator.language;
    r.onresult = (e: any) => { if (phaseRef.current === "listening") send([...e.results].map((x: any) => x[0].transcript).join(" ")); };
    // "?voicetest" keeps the voice bar open without a microphone, so the loop can be checked with botclawVoiceSay().
    const testing = location.search.includes("voicetest");
    r.onerror = (e: any) => { if (!testing && (e.error === "not-allowed" || e.error === "service-not-allowed")) { onError("Microphone access was not allowed, so voice chat cannot hear you."); onClose(); } };
    r.onend = () => { if (alive.current && phaseRef.current === "listening" && !mutedRef.current && !testing && hearingRef.current === "browser") setTimeout(listen, 250); };
    recog.current = r;
    try { r.start(); } catch {}
  };
  // Something was said: the Mac writes it down. If the Mac cannot, the browser hears the rest of this call.
  const saidToMac = async (samples: Float32Array) => {
    if (phaseRef.current !== "listening" || mutedRef.current) return;
    setWriting(true);
    const heard = await transcribe(samples, lastLanguage.current);
    setWriting(false);
    if (!alive.current || phaseRef.current !== "listening" || mutedRef.current) return;
    if (heard === null) { mic.current?.close(); mic.current = null; hearingRef.current = "browser"; setHearing("browser"); listen(); return; }
    // No words in it: a noise, perhaps one that has just started in the room, so the room is measured again.
    if (!heard.text.trim()) { mic.current?.forgetRoom(); listen(); return; }
    lastLanguage.current = heard.language;
    send(heard.text);
  };

  useEffect(() => {
    alive.current = true;
    const testing = location.search.includes("voicetest");
    void (async () => {
      // The Mac's models take about 20 seconds to start when they have not been used for a while. Until they are
      // loaded this says "Getting ready" and does not listen, so nothing is said to models that cannot hear yet.
      let mac = false;
      for (let tries = 0; !testing && alive.current && tries < 90; tries++) {
        let w: { hearing?: boolean; loaded?: boolean; problem?: string };
        try { w = await api("POST", "/api/speech/warm", { listen: true }); } catch { break; }
        if (!w.hearing) break;
        if (w.loaded !== false) { mac = true; break; }
        if (tries > 0 && w.problem) break;   // loading them failed: the browser hears this call
        await new Promise((r) => setTimeout(r, 1000));
      }
      if (!alive.current) return;
      if (mac) {
        const m = new MicListener((samples) => void saidToMac(samples));
        try { await m.open(); } catch { m.close(); onError("Microphone access was not allowed, so voice chat cannot hear you."); onClose(); return; }
        if (!alive.current) { m.close(); return; }
        mic.current = m;
      }
      hearingRef.current = mac ? "mac" : "browser";
      setHearing(hearingRef.current);
      listen();
    })();
    // For checking voice chat without a microphone: window.botclawVoiceSay("...") acts as if it was heard.
    (window as any).botclawVoiceSay = (t: string) => { if (phaseRef.current === "listening") send(t); };
    return () => {
      alive.current = false;
      try { recog.current?.abort(); } catch {}
      mic.current?.close(); mic.current = null;
      speaker.current.stop();
      if ("speechSynthesis" in window) speechSynthesis.cancel();
      delete (window as any).botclawVoiceSay;
      // Hanging up leaves a "Voice chat" card in the chat, if anything was said.
      api("POST", `/api/bots/${bot.id}/calls`, { started: started.current }).catch(() => {});
    };
  }, []); // eslint-disable-line
  useEffect(() => { if (phase === "listening" && !muted) listen(); else stopHearing(); }, [phase, muted]); // eslint-disable-line

  // The Bot's answer is read aloud as it is written: each sentence once it is whole, then whatever is left when the
  // message is finished. If the Bot is waiting for an OK, that is said once.
  useEffect(() => {
    const t = turn.current;
    if (!t) return;
    if (bot.running) t.ran = true;
    const say: string[] = [];
    for (const i of detail.items) {
      if (t.seen.has(i.id)) continue;
      t.seen.add(i.id);
      if (i.kind === "assistant" || i.kind === "error") say.push(...reader.current.finished(String(i.data.text ?? "")));
    }
    say.push(...reader.current.writing(written));
    if (pendingCard && !t.card) say.push("I need your OK on screen to continue.");
    t.card = pendingCard;
    if (say.length) {
      t.said = true;
      lastLanguage.current = languageOf(say[say.length - 1]);
      for (const piece of say) speaker.current.add(piece);
    }
    settle();
  }, [bot.running, detail.items, pendingCard, written]); // eslint-disable-line

  const label = hearing === null ? "Getting ready" : muted && phase === "listening" ? "Muted" : phase === "listening" ? (writing ? "Writing down what you said" : "Listening") : phase === "thinking" ? `${bot.name.trim()} is working` : phase === "speaking" ? "Speaking" : "Waiting for your OK on screen";
  const hint = hearing === "mac" ? "Say something, in Hebrew or English. This Mac turns your speech into text; it is not sent anywhere."
    : hearing === "browser" ? "Say something. Your browser turns speech into text and may send the audio to its maker to do so." : "This Mac is loading its speech models. It takes a few seconds.";
  return (
    <div className="voicecall">
      {settings && (
        <div className="voice-settings">
          <label>Voice<select value={prefs.voice} onChange={(e) => change({ voice: e.target.value })}>{VOICES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
          <label>Speed<select value={String(prefs.speed)} onChange={(e) => change({ speed: Number(e.target.value) })}>{[["0.8", "Slower"], ["1", "Normal"], ["1.15", "Faster"], ["1.3", "Fast"]].map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></label>
          <label>Language<select value={prefs.language} onChange={(e) => change({ language: e.target.value as "" | "he" | "en" })}><option value="">Hebrew or English</option><option value="he">Hebrew</option><option value="en">English</option></select></label>
          <span className="muted small">The voice is for English; Hebrew has its own. Changes apply from the next sentence.</span>
        </div>
      )}
      {lines && (
        <div className="voice-lines" aria-label="Transcript of this call">
          {said.length === 0 ? <span className="muted small">Nothing has been said yet.</span>
            : [...said].reverse().map((i) => <p key={i.id}><strong>{i.kind === "user" ? "You" : bot.name.trim()}</strong> {String(i.data.text)}</p>)}
        </div>
      )}
      <div className="voicebar" role="status">
        <span className={"bob" + (phase === "listening" && !muted && hearing !== null ? "" : " still")}><Avatar bot={bot} size={30} /></span>
        <span className="voice-text"><strong>Voice chat · {label}</strong><span className="muted small clamp1">{heard ? `You: ${heard}` : hint}</span></span>
        <button className={"round" + (lines ? " on" : "")} onClick={() => setLines((v) => !v)} aria-label={lines ? "Hide transcript" : "Show transcript"} title={lines ? "Hide transcript" : "Show transcript"} aria-pressed={lines}><Icon name="chat" size={15} /></button>
        <button className={"round" + (settings ? " on" : "")} onClick={() => setSettings((v) => !v)} aria-label="Voice settings" title="Voice settings" aria-pressed={settings}><Icon name="gear" size={15} /></button>
        <button onClick={() => setMuted((m) => !m)}>{muted ? "Unmute" : "Mute"}</button>
        <button className="danger" onClick={onClose}>Hang up</button>
      </div>
    </div>
  );
}

type Attachment = { path: string; name: string; image: boolean };
type Suggestion = { kind: string; name: string; insert: string; hint: string };

/** Keeps a conversation at its newest message while you are at the bottom, whatever makes it taller: a new
 *  message, a reply being written, a picture that has just loaded. Scrolling up lets go; scrolling back takes hold. */
export function useStickToBottom(scroller: React.RefObject<HTMLDivElement | null>, stick: React.MutableRefObject<boolean>) {
  useLayoutEffect(() => {
    const el = scroller.current, column = el?.firstElementChild;
    if (!el || !column) return;
    const down = () => { if (stick.current) el.scrollTop = el.scrollHeight; };
    down();
    const watch = new ResizeObserver(down);
    watch.observe(column);
    return () => watch.disconnect();
  }, [scroller, stick]);
}

/** What the Bot is writing right now, and the line that says what it is doing. Only this part of the screen is
 *  redrawn as the reply arrives (see stream.ts). */
function Writing({ bot, waiting }: { bot: Bot; waiting: boolean }) {
  const s = useStream();
  return (
    <>
      {s.text && <div className="msg bot"><Md>{s.text}</Md></div>}
      {bot.running && !s.text && !waiting && (
        <div className="activity"><span className="bob"><Avatar bot={bot} size={22} /></span><span>{s.activity || "Working"}</span>{s.thinking && <span className="activity-detail">{s.thinking.slice(-120)}</span>}</div>
      )}
    </>
  );
}

/** The messages of a Bot's own chat. Typing in the message box does not redraw it. */
const Transcript = memo(function Transcript({ bot, items, onError, openPages, onReply }: {
  bot: Bot; items: Item[]; onError: (m: string) => void; openPages: () => void; onReply: (item: Item) => void;
}) {
  const entries = useMemo(() => withSteps(items), [items]);
  let lastTs = 0;
  return (
    <>
      {/* One flat list, every row with its own key: a list of pairs would be matched by position, and adding
          earlier messages at the top would then draw every message again. */}
      {entries.flatMap((e) => {
        const first = "item" in e ? e.item : e.steps[0];
        const stamp = first.ts - lastTs > 30 * 60_000 ? <div className="stamp" key={"t" + first.id}>{timeLabel(first.ts)}</div> : null;
        lastTs = "item" in e ? e.item.ts : e.steps[e.steps.length - 1].ts;
        return [stamp, "item" in e
          ? <ItemView key={e.item.id} item={e.item} bot={bot} onError={onError} openPages={openPages} actions onReply={onReply} />
          : <StepGroup key={"steps" + first.id} steps={e.steps} bot={bot} onError={onError} openPages={openPages} />];
      })}
    </>
  );
}, (a, b) => a.items === b.items && a.bot.id === b.bot.id && a.onError === b.onError && a.openPages === b.openPages && a.onReply === b.onReply);

export function Chat({ bot, detail, state, panel, setPanel, onError, refresh, focus, onFocused, loadEarlier, loadAll }: {
  bot: Bot; detail: Detail; state: State;
  panel: PanelTab | null; setPanel: (p: PanelTab | null) => void; onError: (m: string) => void; refresh: () => Promise<void>;
  focus?: string | null; onFocused?: () => void; loadEarlier: () => Promise<boolean>; loadAll: () => Promise<void>;
}) {
  // The message the next one answers, if any.
  const [replyTo, setReplyTo] = useState<Item | null>(null);
  const [finding, setFinding] = useState(false);
  useAsked("find", () => setFinding(true));
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  useStickToBottom(scroller, stick);
  useFocusItem(scroller, stick, focus, detail.items.length, onFocused);

  // Earlier messages are fetched when you scroll near the top. The message you were looking at stays where it was.
  const anchor = useRef<{ height: number; top: number } | null>(null);
  const firstId = detail.items[0]?.id;
  useLayoutEffect(() => {
    const el = scroller.current, a = anchor.current;
    if (el && a) { el.scrollTop += el.scrollHeight - a.height; anchor.current = null; }
  }, [firstId]);
  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (el.scrollTop < 400 && detail.more && !anchor.current) {
      anchor.current = { height: el.scrollHeight, top: el.scrollTop };
      // The mark stays until the earlier messages are on screen (the effect above), or goes now if none are coming.
      void loadEarlier().then((coming) => { if (!coming) anchor.current = null; }, () => { anchor.current = null; });
    }
  };

  const openPages = useCallback(() => setPanel("pages"), [setPanel]);
  const onReply = useCallback((it: Item) => { setReplyTo(it); input.current?.focus(); }, []);
  const waiting = useMemo(() => detail.items.some((i) => (i.kind === "approval" || i.kind === "secure_form") && i.data.status === "pending"), [detail.items]);

  return (
    // In light mode your messages take this Bot's colour (see .chat.solo in the styles).
    <main className="chat solo" style={{ ["--bubble-bot" as any]: bot.color, ["--on-bubble-bot" as any]: onColor(bot.color) }}>
      <header>
        <span className="spacer" />
        <button className="title" onClick={() => setPanel(panel === "details" ? null : "details")} title="Bot details">
          <Avatar bot={bot} size={22} /><span>{bot.name.trim()}</span>
        </button>
        <span className="spacer right">
          <button className="pill" disabled={bot.running} onClick={() => api("POST", `/api/bots/${bot.id}/reset`, {}).then(refresh).catch((e) => onError(e.message))} title="Start a fresh conversation; memory carries over">New chat</button>
          <button className={"pill" + (panel === "pages" ? " on" : "")} onClick={() => setPanel(panel === "pages" ? null : "pages")}>Pages{detail.pages.length ? ` ${detail.pages.length}` : ""}</button>
          <button className={"pill" + (panel === "library" ? " on" : "")} onClick={() => setPanel(panel === "library" ? null : "library")} title="Everything this Bot has made">Library</button>
          <button className={"round" + (panel === "computer" ? " on" : "")} onClick={() => setPanel(panel === "computer" ? null : "computer")} aria-label="Computer" title="Computer"><Icon name="monitor" /></button>
        </span>
      </header>
      {finding && <FindBar scroller={scroller} stick={stick} stamp={detail.items} more={detail.more} loadAll={loadAll} onClose={() => { setFinding(false); input.current?.focus(); }} />}

      <div className="transcript" ref={scroller} onScroll={onScroll}>
        <div className="column">
          {detail.items.length === 0 && (
            <div className="first">
              <Avatar bot={bot} size={64} />
              <h2>{bot.name.trim()}</h2>
              <p className="muted">Give {bot.name.trim()} one job in your first message: what you want back, where to look, and when to check with you. Ask it to remember how you like the work done.</p>
            </div>
          )}
          {detail.more && <div className="divider earlier">Earlier messages…</div>}
          <Transcript bot={bot} items={detail.items} onError={onError} openPages={openPages} onReply={onReply} />
          <Writing bot={bot} waiting={waiting} />
          {bot.queued > 0 && <div className="divider">{bot.queued} message{bot.queued === 1 ? "" : "s"} waiting for {bot.name.trim()} to finish</div>}
        </div>
      </div>

      <Composer bot={bot} detail={detail} state={state} input={input} replyTo={replyTo} setReplyTo={setReplyTo}
        onError={onError} refresh={refresh} onSent={() => { stick.current = true; }} />
    </main>
  );
}

/** The message box of a Bot's chat: what you type, files, @ suggestions, dictation and voice chat. It is its own
 *  piece so that typing redraws the box and nothing else. Files can be dropped anywhere on the chat. */
function Composer({ bot, detail, state, input, replyTo, setReplyTo, onError, refresh, onSent }: {
  bot: Bot; detail: Detail; state: State; input: React.RefObject<HTMLTextAreaElement | null>;
  replyTo: Item | null; setReplyTo: (i: Item | null) => void; onError: (m: string) => void; refresh: () => Promise<void>; onSent: () => void;
}) {
  const [draft, setDraft] = useState(() => sessionStorage.getItem(`draft.${bot.id}`) ?? "");
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const [mention, setMention] = useState<{ query: string; index: number } | null>(null);
  const [listening, setListening] = useState(false);
  const [voice, setVoice] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const recog = useRef<any>(null);

  const comments = useComments(bot.id);
  useEffect(() => { sessionStorage.setItem(`draft.${bot.id}`, draft); }, [draft, bot.id]);
  useAsked<Prefill>("prefill", (p) => {
    if (p.chat && p.chat !== bot.id) return;
    const next = prefilled(draft, p);
    if (next !== null) setDraft(next);
    requestAnimationFrame(() => { const el = input.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
  });
  useAutoGrow(input, draft);
  useEffect(() => () => recog.current?.stop(), []);

  const suggestions = useMemo<Suggestion[]>(() => {
    if (!mention) return [];
    const q = mention.query.toLowerCase();
    const all: Suggestion[] = [
      ...state.bots.filter((b) => b.id !== bot.id).map((b) => ({ kind: "Bot", name: b.name.trim(), insert: "@" + b.name.trim().replace(/\s+/g, "-"), hint: "hand work to this Bot" })),
      ...state.skills.map((s) => ({ kind: "Skill", name: s.name, insert: "@" + s.name, hint: s.description })),
      ...state.connectors.filter((c) => detail.connectorIds.includes(c.id)).map((c) => ({ kind: "App", name: c.name, insert: "@" + c.name, hint: c.description || "connector" })),
      ...detail.routines.map((r) => ({ kind: "Routine", name: r.name, insert: "@" + r.name.replace(/\s+/g, "-"), hint: r.scheduleText })),
    ];
    return all.filter((s) => s.name.toLowerCase().includes(q)).slice(0, 8);
  }, [mention, state, detail, bot.id]);

  const onDraft = (value: string, caret: number) => {
    setDraft(value);
    const m = /(^|\s)@([\w-]*)$/.exec(value.slice(0, caret));
    setMention(m ? { query: m[2], index: 0 } : null);
  };
  const pick = (s: Suggestion) => {
    const el = input.current!;
    const before = draft.slice(0, el.selectionStart).replace(/@([\w-]*)$/, s.insert + " ");
    setDraft(before + draft.slice(el.selectionStart));
    setMention(null);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(before.length, before.length); });
  };

  const filesRef = useRef(files); filesRef.current = files;
  const addFiles = useCallback(async (list: File[]) => {
    for (const f of list.slice(0, MAX_FILES - filesRef.current.length)) {
      setUploading((n) => n + 1);
      try {
        const r = await upload(`/api/bots/${bot.id}/upload?name=${encodeURIComponent(f.name || "pasted.png")}`, f);
        setFiles((cur) => [...cur, { path: r.path, name: r.name, image: r.image }]);
      } catch (e: any) { onError(e.message); }
      setUploading((n) => n - 1);
    }
  }, [bot.id, onError]);
  const takeWaiting = useCallback(() => { const files = takeFiles(bot.id); if (files.length) void addFiles(files); }, [bot.id, addFiles]);
  useAsked("attach", takeWaiting);
  useEffect(takeWaiting, [takeWaiting]);
  // Files dropped anywhere on this chat are attached.
  useEffect(() => {
    const main = input.current?.closest("main");
    if (!main) return;
    const over = (e: DragEvent) => { if (e.dataTransfer?.types.includes("Files")) e.preventDefault(); };
    const drop = (e: DragEvent) => { if (e.dataTransfer?.files.length) { e.preventDefault(); void addFiles([...e.dataTransfer.files]); } };
    main.addEventListener("dragover", over); main.addEventListener("drop", drop);
    return () => { main.removeEventListener("dragover", over); main.removeEventListener("drop", drop); };
  }, [addFiles, input]);

  const send = async () => {
    const text = draft.trim();
    if ((!text && !files.length && !comments.length) || uploading) return;
    if (typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission();
    const sent = files, answering = replyTo, remarks = comments;
    setDraft(""); setFiles([]); setMention(null); setReplyTo(null); clearComments(bot.id);
    onSent();
    // Comments on a Page go under the message, each with the part it is about.
    const whole = [text, commentsAsText(remarks)].filter(Boolean).join("\n\n");
    try { await api("POST", `/api/bots/${bot.id}/messages`, { text: whole, files: sent.map((f) => f.path), replyTo: answering?.id }); await refresh(); }
    catch (e: any) { setDraft(text); setFiles(sent); setReplyTo(answering); restoreComments(bot.id, remarks); onError(e.message); }
  };

  // Dictation where the browser offers it: speech becomes editable text in the box, nothing is sent by itself.
  const Speech = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
  const dictate = () => {
    if (listening) { recog.current?.stop(); return; }
    const r = new Speech();
    r.continuous = true; r.interimResults = false; r.lang = navigator.language;
    r.onresult = (e: any) => { const said = [...e.results].slice(e.resultIndex).map((x: any) => x[0].transcript).join(" "); setDraft((d) => (d ? d + " " : "") + said.trim()); };
    r.onend = () => setListening(false);
    r.onerror = (e: any) => { setListening(false); if (e.error !== "aborted" && e.error !== "no-speech") onError(e.error === "not-allowed" ? "Microphone access was not allowed." : "Voice input stopped: " + e.error); };
    recog.current = r; r.start(); setListening(true);
  };
  // ⌘D starts and stops dictation, as in Grok Bot.
  const dictateRef = useRef(dictate); dictateRef.current = dictate;
  useEffect(() => {
    if (!Speech) return;
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d" && !e.shiftKey && !e.altKey) { e.preventDefault(); dictateRef.current(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [Speech]);

  const hasText = !!draft.trim() || files.length > 0 || comments.length > 0;
  return (
    <footer>
      <div className="composer-wrap">
        {mention && suggestions.length > 0 && (
          <div className="suggest" role="listbox">
            {suggestions.map((s, i) => (
              <button key={s.kind + s.name} role="option" aria-selected={i === mention.index} className={i === mention.index ? "active" : ""} onMouseDown={(e) => { e.preventDefault(); pick(s); }}>
                <span className="suggest-kind">{s.kind}</span><span>{s.name}</span><span className="muted suggest-hint">{s.hint}</span>
              </button>
            ))}
          </div>
        )}
        {(files.length > 0 || uploading > 0) && (
          <div className="chips attach">
            {files.map((f) => <span className="chip" key={f.path}><Icon name="file" size={12} />{f.name}<button className="chip-x" onClick={() => setFiles(files.filter((x) => x !== f))} aria-label={`Remove ${f.name}`}><Icon name="x" size={11} /></button></span>)}
            {uploading > 0 && <span className="chip muted">Uploading…</span>}
          </div>
        )}
        {voice && <VoiceChat bot={bot} detail={detail} onClose={() => setVoice(false)} onError={onError} />}
        {comments.length > 0 && (
          <div className="page-comments">
            {comments.map((c) => (
              <div className="replying" key={c.id}>
                <Icon name="reply" size={13} />
                <button className="replying-text as-text" title="Change this comment" onClick={() => { const t = prompt(`Comment on ${c.part}`, c.text); if (t === null) return; if (t.trim()) editComment(bot.id, c.id, t.trim().slice(0, 500)); else removeComment(bot.id, c.id); }}>
                  <strong>{c.text}</strong> on {c.part}, in {c.pageTitle}
                </button>
                <button className="chip-x" onClick={() => removeComment(bot.id, c.id)} aria-label="Remove this comment"><Icon name="x" size={11} /></button>
              </div>
            ))}
          </div>
        )}
        {replyTo && (
          <div className="replying">
            <Icon name="reply" size={13} />
            <span className="replying-text"><strong>Replying to {replyTo.kind === "user" ? "yourself" : bot.name.trim()}</strong> {String(replyTo.data.text ?? "").replace(/[*_`#>|]+/g, "").replace(/\s+/g, " ").slice(0, 120)}</span>
            <button className="chip-x" onClick={() => setReplyTo(null)} aria-label="Cancel reply"><Icon name="x" size={11} /></button>
          </div>
        )}
        <div className="composer">
          <button className="round" onClick={() => picker.current?.click()} aria-label="Attach files" title="Attach files"><Icon name="plus" /></button>
          <input ref={picker} type="file" multiple hidden onChange={(e) => { void addFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
          <textarea ref={input} value={draft} rows={1} placeholder={`Message ${bot.name.trim()}`} spellCheck={document.documentElement.dataset.spell !== "off"}
            onChange={(e) => onDraft(e.target.value, e.target.selectionStart)}
            onPaste={(e) => { const imgs = [...e.clipboardData.files]; if (imgs.length) { e.preventDefault(); void addFiles(imgs); } }}
            onKeyDown={(e) => {
              if (mention && suggestions.length) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setMention({ ...mention, index: (mention.index + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length }); return; }
                if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(suggestions[mention.index]); return; }
                if (e.key === "Escape") { setMention(null); return; }
              }
              if (e.key === "Escape" && replyTo) { setReplyTo(null); return; }
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
            }} />
          {Speech && <button className={"round" + (listening ? " live" : "")} onClick={dictate} aria-label={listening ? "Stop voice input" : "Start voice input"} title="Voice input (⌘D)"><Icon name="mic" /></button>}
          {bot.running && !hasText
            ? <button className="round solid" onClick={() => api("POST", `/api/bots/${bot.id}/stop`, {}).catch((e) => onError(e.message))} aria-label="Stop" title="Stop"><Icon name="stop" /></button>
            : hasText || !Speech || voice
              ? <button className="round solid" disabled={!hasText || uploading > 0} onClick={send} aria-label="Send" title={bot.running ? "Send (waits until the Bot is free)" : "Send"}><Icon name="send" /></button>
              : <button className="round solid" onClick={() => { recog.current?.stop(); voiceAudio(); setVoice(true); }} aria-label="Start voice chat" title="Start voice chat"><Icon name="wave" /></button>}
        </div>
      </div>
    </footer>
  );
}
const MAX_FILES = 10;
