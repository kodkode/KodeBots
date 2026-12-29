import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FEATURED, SignInAgain } from "./connectors.tsx";
import { yesOrNo } from "./yes-no.ts";
import { FilesTouched } from "./kept.tsx";
import { api, door, upload, type Bot, type Detail, type Item, type State } from "./api.ts";
import { AppTile, FilePreview, Pictures, fileSize, isImageName, Avatar, Icon, Md, behindText, messageHint, onColor, timeLabel, useAutoGrow } from "./ui.tsx";
import type { PanelTab } from "./panels.tsx";
import { useStream } from "./stream.ts";
import { canSpeak, readAloud, stopReading, useReading } from "./speech.ts";
import { askText, sure } from "./ask-box.tsx";
import { AttachStrip, JumpDown, useDropFiles, useJump } from "./composer-parts.tsx";
import { clearComments, commentsAsText, editComment, removeComment, restoreComments, useComments } from "./comments.ts";

const TOOL_LABEL: Record<string, string> = {
  phone_calendar: "Used the iPhone's calendar", phone_reminders: "Used the iPhone's reminders", phone_contacts: "Looked in the iPhone's contacts",
  phone_location: "Read where the iPhone is", phone_timer: "Used a timer on the iPhone", phone_home: "Used Apple Home", phone_health: "Read Apple Health",
  shell: "Ran a command", read_file: "Read a file", view_image: "Looked at a picture", write_file: "Wrote a file", list_dir: "Looked in a folder",
  web_search: "Searched the web", remember: "Saved to memory", forget: "Removed from memory", save_skill: "Saved a skill", list_skills: "Listed skills", read_skill: "Loaded a skill",
  create_routine: "Created a routine", browser_open: "Opened a page", browser_read: "Read the page", browser_click: "Clicked",
  browser_type: "Typed", browser_sign_in: "Signed in", browser_key: "Pressed a key", browser_back: "Went back", browser_select: "Chose an option", browser_scroll: "Scrolled", browser_look: "Looked at the page", connector_list_tools: "Checked a connector", connector_card: "Showed an app's card",
  connector_call: "Used a connector", message_bot: "Messaged a Bot", page_save: "Wrote a Page", page_read: "Read a Page",
  ask_user: "Asked you", suggest_routine: "Suggested a routine", send_file: "Sent a file", create_image: "Created a picture", create_watch: "Set up a watch", list_routines: "Looked at its routines",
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
/** What a step did, in a few words ("Ran a command"). */
export const stepLabel = (i: Item) =>
  i.kind === "thinking" ? "Thought" : i.kind === "approval" ? decidedLabel(i.data)
    : i.data.status === "running" ? "Working" : i.data.status === "error" ? "Did not finish" : TOOL_LABEL[i.data.tool] ?? i.data.tool;

type StepProps = { steps: Item[]; bot: Bot; onError: (m: string) => void; /** Opens the Page of that title, or the list of Pages. */ openPages: (title?: string) => void };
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
  // Files that were there before and are gone are said even with the steps folded away; the rest waits inside.
  const lost = open ? [] : steps.filter((st) => st.kind === "tool" && st.data.lost > 0 && !loose.includes(st));
  return (
    <>
      <div className={"stepfold" + (open ? " open" : "")} data-steps={steps.map((s) => s.id).join(" ")}>
        <div className="stepfold-line">
          <button className="stepfold-head" onClick={() => setOpen(!open)} aria-expanded={open} title={open ? "Hide the steps" : "Show the steps"}>
            <span className="stepfold-count">{steps.length} steps</span><span className="stepfold-outline">{outline}</span>
          </button>
          {pages.map((pg) => <button key={pg.id} className="link" onClick={() => openPages(pg.data.summary)}>Open {pg.data.summary || "the Page"}</button>)}
        </div>
        {open && <div className="stepfold-body">{steps.map((st) => <ItemView key={st.id} item={st} bot={bot} onError={onError} openPages={openPages} />)}</div>}
      </div>
      {loose.map((st) => <ItemView key={st.id} item={st} bot={bot} onError={onError} openPages={openPages} />)}
      {lost.map((st) => <FilesTouched key={st.id} step={st.id} did={st.data} onlyLost onError={onError} />)}
      {pics.length > 0 && <Pictures paths={pics} />}
    </>
  );
}

/** Things asked of the chat on screen from elsewhere in the app (a shortcut, a menu, a link). */
export const ask = {
  find: () => window.dispatchEvent(new CustomEvent("botclaw-find")),
  /** Put text in the message box of the open chat. `quote` adds it as a quotation to what is there, `add` as it is;
   *  without either the text goes in only if the box is empty. */
  prefill: (text: string, o: { chat?: string; quote?: boolean; add?: boolean; files?: string[] } = {}) => window.dispatchEvent(new CustomEvent("botclaw-prefill", { detail: { text, ...o } })),
  members: () => window.dispatchEvent(new CustomEvent("botclaw-members")),
  /** Put one of your own messages back in the message box of its chat, to change it and send it again. */
  edit: (item: Item) => window.dispatchEvent(new CustomEvent("botclaw-edit", { detail: item })),
  /** Open Connect apps (a connected app's card in a chat). `name`: with the form for that app filled in. */
  apps: (name?: string) => window.dispatchEvent(new CustomEvent("botclaw-apps", { detail: name })),
  /** Open Settings at Models & keys. */
  keys: () => window.dispatchEvent(new CustomEvent("botclaw-keys")),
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
// A message on its way back into a Bot's message box. One that had not been read yet is taken out of the chat first,
// so its words wait here until a box takes them, also when you moved to another chat meanwhile. `over` is what the
// box held when you agreed to replace it: anything that came into the box after that is kept.
type Refill = { text: string; files: Attachment[]; replyTo: Item | null; over: { draft: string; files: Attachment[] } };
const refills = new Map<string, Refill>();
export function useAsked<T = undefined>(name: "find" | "prefill" | "members" | "attach" | "edit" | "refill", then: (detail: T) => void) {
  const ref = useRef(then); ref.current = then;
  useEffect(() => {
    const on = (e: Event) => ref.current((e as CustomEvent).detail);
    window.addEventListener("botclaw-" + name, on);
    return () => window.removeEventListener("botclaw-" + name, on);
  }, [name]);
}
export type Prefill = { text: string; chat?: string; quote?: boolean; add?: boolean; /** Files already in the workspace. */ files?: string[] };
/** What the message box holds after a prefill, or null to leave it alone. */
export const prefilled = (draft: string, p: Prefill) =>
  p.quote ? (draft.trim() ? draft.replace(/\s+$/, "") + "\n\n" : "") + p.text.trim().split("\n").map((l) => "> " + l).join("\n") + "\n\n"
    : draft.trim() ? (p.add ? draft.replace(/\s+$/, "") + "\n\n" + p.text : null) : p.text;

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
      <input dir="auto" ref={input} autoFocus value={q} placeholder="Find in this chat" aria-label="Find in this chat" onChange={(e) => setQ(e.target.value)}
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
    const find = (what: string) => scroller.current?.querySelector<HTMLElement>(what);
    const id = CSS.escape(focus), here = `[data-item="${id}"]`;
    let clear: number | undefined;
    const show = (el: HTMLElement) => {
      stick.current = false;
      el.scrollIntoView({ block: "center" });
      el.classList.add("found");
      setTimeout(() => el.classList.remove("found"), 2400);
      done?.();
    };
    const el = find(here);
    if (el) { show(el); return; }
    // A step inside a closed "N steps" line: open that line, then show it.
    const fold = find(`[data-steps~="${id}"] .stepfold-head[aria-expanded="false"]`);
    if (fold) { stick.current = false; fold.click(); clear = window.setTimeout(() => { const step = find(here); if (step) show(step); }, 60); }
    return () => clearTimeout(clear);
  }, [focus, ready]); // eslint-disable-line
}

// Names are written in any alphabet: "@Dana" and "@דנה".
/** The mention being typed at the end of `text`, if there is one. */
export const typedMention = (text: string) => /(?:^|\s)@([\p{L}\p{N}\p{M}_-]*)$/u.exec(text)?.[1];
export const withoutTypedMention = (text: string) => text.replace(/@[\p{L}\p{N}\p{M}_-]*$/u, "");
// Tint @mentions in plain message text.
function withMentions(text: string) {
  return text.split(/((?<![\p{L}\p{N}_.])@[\p{L}\p{N}\p{M}_-]+)/gu).map((part, i) => (/^@[\p{L}\p{N}\p{M}_-]+$/u.test(part) ? <span key={i} className="mention">{part}</span> : part));
}

export const REACTIONS = ["👍", "❤️", "😂", "😮", "🙏", "👎"];

/** Your own message in a Bot's own chat: the only kind that can be edited and sent again. */
const isEditable = (i: Item) => i.kind === "user" && i.data.origin === "chat" && !i.group_id;

/** On hover: react to a message, and reply to it where replies are offered. The reaction shows under it. */
function Actions({ item, onReply, onError }: { item: Item; onReply?: (item: Item) => void; onError: (m: string) => void }) {
  const react = (emoji: string | null) => api("POST", `/api/items/${item.id}/react`, { emoji }).catch((e) => onError(e.message));
  return (
    <>
      <span className="msg-actions" role="toolbar" aria-label="Message actions">
        {REACTIONS.map((r) => <button key={r} className={item.data.reaction === r ? "on" : ""} onClick={() => react(item.data.reaction === r ? null : r)} aria-label={`React ${r}`}>{r}</button>)}
        {item.kind === "user"
          ? <button onClick={() => (isEditable(item) ? ask.edit(item) : ask.prefill(String(item.data.text ?? ""), { add: true, files: item.data.files }) /* a group's message box */)} aria-label="Edit and send again" title="Edit and send again (a new message; this one stays)"><Icon name="pencil" size={14} /></button>
          : <ReadButton id={item.id} text={String(item.data.text ?? "")} />}
        {onReply && <button onClick={() => onReply(item)} aria-label="Reply" title="Reply"><Icon name="reply" size={14} /></button>}
        <CopyButton text={String(item.data.text ?? "")} />
        <time className="msg-time" title={new Date(item.ts).toLocaleString()}>{new Date(item.ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>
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

/** Has this Mac's own voice read an answer to you. While it does, the button stays on the message to stop it. */
function ReadButton({ id, text }: { id: string; text: string }) {
  const on = useReading(id);
  if (!canSpeak || !text) return null;
  return <button className={on ? "on reading" : ""} onClick={() => readAloud(id, text)} aria-label={on ? "Stop reading" : "Read aloud"} title={on ? "Stop reading" : "Read aloud"}><Icon name={on ? "stop" : "speaker"} size={14} /></button>;
}

/** A voice memo from a Bot: its words, read aloud by this Mac's own voice when played. Nothing is recorded. */
function VoiceMemo({ id, text }: { id: string; text: string }) {
  const state = useReading("memo-" + id) ? "playing" : "idle";
  useEffect(() => () => stopReading("memo-" + id), [id]);
  const play = () => readAloud("memo-" + id, text);
  const secs = Math.max(2, Math.round(text.split(/\s+/).length / 2.6));
  return (
    <button className="memo-play" onClick={play} aria-label={state === "idle" ? "Play voice memo" : "Stop voice memo"}>
      <span className="memo-icon"><Icon name={state === "idle" ? "play" : "stop"} size={13} /></span>
      <span className="memo-wave" aria-hidden="true">{Array.from({ length: 22 }, (_, i) => <i key={i} style={{ height: 4 + ((i * 7) % 11) }} className={state === "playing" ? "on" : ""} />)}</span>
      <span className="muted small">{`Voice memo · ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`}</span>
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

/** Under a message no Bot has read: why, and what you can do with it. */
function NotRead({ item, bot, onError }: { item: Item; bot: Bot; onError: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  const act = (method: string, path: string) => { setBusy(true); api(method, path, method === "POST" ? {} : undefined).catch((e) => onError(e.message)).finally(() => setBusy(false)); };
  return (
    <div className="notread">
      <span>{item.data.soon ? `Next: ${bot.name.trim()} takes it in after this step` : item.data.waiting ? `Waiting for ${bot.name.trim()} to finish` : "Not sent: stopped before its turn"}</span>
      {item.data.waiting && !item.data.soon && <button className="link" disabled={busy} title="Hand it over after the step the Bot is on, instead of when all its work is done" onClick={() => act("POST", `/api/items/${item.id}/now`)}>Send now</button>}
      {item.data.unsent && <button className="link" disabled={busy} onClick={() => act("POST", `/api/items/${item.id}/send`)}>Send</button>}
      {isEditable(item) && <button className="link" disabled={busy} onClick={() => ask.edit(item)} title="Take it out of the chat and back into the message box">Edit</button>}
      <button className="link" disabled={busy} onClick={() => act("DELETE", `/api/items/${item.id}`)}>Remove</button>
    </div>
  );
}

/** On a run that failed or that you stopped: the Bot carries on from the last step it finished. */
function TryAgain({ item, word, onError }: { item: Item; word: string; onError: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  return <button className="again" disabled={busy} title="Carries on from the last finished step. Nothing is sent or done twice."
    onClick={() => { setBusy(true); api("POST", `/api/items/${item.id}/retry`, {}).catch((e) => { onError(e.message); setBusy(false); }); }}><Icon name="retry" size={13} />{word}</button>;
}

type ItemProps = {
  item: Item; bot: Bot; onError: (m: string) => void; openPages: (title?: string) => void;
  /** Show the react bar (and Reply, with onReply) on chat messages. */
  actions?: boolean; onReply?: (item: Item) => void;
  /** This is the error or the stop the chat ended at, and it can be tried again. */ retry?: boolean;
};
/** A message is drawn again only when it changed itself, not when another arrives or the Bot's status moves. */
export const ItemView = memo(ItemViewInner, (a, b) => a.item === b.item && a.bot.id === b.bot.id && a.actions === b.actions
  && a.onError === b.onError && a.openPages === b.openPages && a.onReply === b.onReply && a.retry === b.retry);
function ItemViewInner({ item, bot, onError, openPages, actions, onReply, retry }: ItemProps) {
  const d = item.data;
  const bar = actions ? <Actions item={item} onReply={onReply} onError={onError} /> : null;
  switch (item.kind) {
    case "user":
      // A routine or a watch sends the same instructions every run: one line, and a click shows them.
      if (d.origin === "routine" || (d.origin === "webhook" && d.started === "watch")) return (
        <details className="trace started" data-item={item.id}>
          <summary><span>{d.origin === "routine" ? "Routine" : "Watch"} · {d.routineName}</span></summary>
          <div className="msg user auto" dir="auto">{withMentions(d.text)}</div>
        </details>
      );
      return (
        <>
        <div className={"msg user" + (d.origin !== "chat" ? " auto" : "") + (d.reaction ? " reacted" : "") + (d.waiting || d.unsent ? " unread" : "")} data-item={item.id} tabIndex={bar && isEditable(item) && !d.waiting && !d.unsent ? 0 : undefined /* the way to its actions without a mouse */}>
          {d.origin === "chat" && !d.waiting && !d.unsent && bar}
          {d.replyTo && <Quote to={d.replyTo} />}
          {d.origin === "routine" && <div className="tag">Routine · {d.routineName}</div>}
          {d.origin === "webhook" && <div className="tag">{d.started === "watch" ? "Watch" : "Webhook"} · {d.routineName}</div>}
          {d.origin === "bot" && <div className="tag">From {d.from}</div>}
          {d.via && <div className="tag via">via {d.via}</div>}
          <div dir="auto">{withMentions(d.text)}</div>
          {d.files?.some(isImageName) && <Pictures paths={d.files.filter(isImageName)} />}
          {d.files?.some((f: string) => !isImageName(f)) && <div className="filecards">{d.files.filter((f: string) => !isImageName(f)).map((f: string) => <FileCard key={f} path={f} name={uploadName(f)} />)}</div>}
        </div>
        {(d.waiting || d.unsent) && <NotRead item={item} bot={bot} onError={onError} />}
        </>
      );
    case "assistant":
      return <><div className={"msg bot" + (d.reaction ? " reacted" : "") + (d.voice ? " memo" : "")} data-item={item.id}>{bar}{d.voice && <VoiceMemo id={item.id} text={d.text} />}<Md>{d.text}</Md></div>{d.pics?.length > 0 && <Pictures paths={d.pics} />}{d.links?.length > 0 && <LinkCards links={d.links} bot={item.bot_id} />}</>;
    case "handoff":
      return (
        <div className={"msg bot handoff" + (d.reaction ? " reacted" : "")} data-item={item.id}>
          {bar}
          <div className="tag">{d.to ? `Sent to ${d.to}` : `Answer from ${d.from}`}</div>
          <div dir="auto">{d.text}</div>
        </div>
      );
    case "thinking":
      return <details className="trace"><summary>Thought</summary><div className="trace-body">{d.text}</div></details>;
    case "tool":
      return (
        <>
        <details className={"trace " + d.status} data-item={item.id}>
          <summary>
            <span>{d.status === "running" ? "Working" : d.status === "error" ? "Did not finish" : TOOL_LABEL[d.tool] ?? d.tool}</span>
            {d.summary && <code>{d.summary}</code>}
            {d.tool === "page_save" && d.status === "done" && <button className="link" onClick={(e) => { e.preventDefault(); openPages(d.summary); }}>Open</button>}
          </summary>
          {d.output && <pre>{d.output}</pre>}
        </details>
        {d.touched?.length > 0 && <FilesTouched step={item.id} did={d} onError={onError} />}
        {d.pics?.length > 0 && <Pictures paths={d.pics} />}
        </>
      );
    case "approval": {
      if (d.status !== "pending") {
        return (
          <div className={"decided " + d.status} data-item={item.id}>
            <span>{decidedLabel(d)}</span> · {d.title}
            {d.status === "auto" && d.reason ? <span className="muted"> · {d.reason}</span> : null}
            <code>{String(d.summary).split("\n")[0].slice(0, 120)}</code>
          </div>
        );
      }
      if (Array.isArray(d.draft)) return <DraftCard item={item} onError={onError} />;
      const decide = (decision: string) => api("POST", `/api/approvals/${item.id}`, { decision }).catch((e) => onError(e.message));
      return (
        <div className="card approval" data-answer={item.id}>
          <div className="card-label">Needs your OK{d.origin !== "chat" ? " · started without you, expires in 30 minutes" : ""}</div>
          <div className="card-title">{cap(d.title)}</div>
          <pre className="card-detail" dir="auto">{d.summary}</pre>
          {d.reason && <div className="card-reason">{d.reason}</div>}
          {d.warning && <div className="card-warning">{d.warning}</div>}
          <div className="row">
            {!(d.macOnly && door.limited) && <button className="primary" data-yes onClick={() => decide("once")}>Allow once</button>}
            {d.rule && !door.limited && <button onClick={() => decide("always")}>Always allow {d.rule.kind === "command" ? <code>{d.rule.pattern}</code> : d.rule.kind === "connector" ? "this tool" : d.rule.kind === "phone" ? "this on your iPhone" : d.rule.kind === "image" ? "creating pictures" : d.rule.kind === "search" ? "web searches" : "on this site"}</button>}
            <button data-no onClick={() => decide("deny")}>Deny</button>
          </div>
          {d.macOnly && door.limited && <div className="muted small">To allow this, answer on the Mac.</div>}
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
      return retry ? <div className="divider stopped">{d.text} <TryAgain item={item} word="Continue" onError={onError} /></div> : <div className="divider">{d.text}</div>;
    case "error":
      return <div className="msg bot error-msg" data-item={item.id}><div dir="auto">{d.text}</div>{(retry || d.fix === "keys") && <div className="error-ways">
        {retry && <TryAgain item={item} word={/^Stopped after/.test(d.text) ? "Continue" : "Try again"} onError={onError} />}
        {/* Keys are kept on the Mac and can only be put in there. */}
        {d.fix === "keys" && !door.limited && <button className="again" onClick={ask.keys}>Models &amp; keys</button>}
      </div>}</div>;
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
    <div className="card approval draft" data-answer={item.id}>
      <div className="draft-head">
        <AppTile name={app} size={18} />
        <span className="draft-app-name">{app}</span>
        <span className="draft-state">Needs approval{d.origin !== "chat" ? " · started without you, expires in 30 minutes" : ""}</span>
      </div>
      {heading && (heading.editable
        ? <input dir="auto" className="draft-subject" value={values[heading.key]} disabled={busy} onChange={(e) => set(heading.key, e.target.value)} aria-label={heading.label} placeholder={heading.label} />
        : <div dir="auto" className="draft-subject">{heading.value}</div>)}
      <div className="draft-fields">
        {fields.filter((f) => !f.long && f !== heading).map((f) => (
          <label className="draft-line" key={f.key}>
            <span>{f.label}</span>
            {f.editable ? <input dir="auto" value={values[f.key]} disabled={busy} onChange={(e) => set(f.key, e.target.value)} aria-label={f.label} /> : <span dir="auto" className="draft-fixed">{f.value}</span>}
          </label>
        ))}
        {fields.filter((f) => f.long).map((f, _i, all) => (<Fragment key={f.key}>
          {all.length > 1 && <span className="muted small">{f.label}</span>}
          <textarea dir="auto" className="draft-body" value={values[f.key]} disabled={busy} aria-label={f.label}
            rows={Math.min(14, Math.max(2, values[f.key].split("\n").length))} onChange={(e) => set(f.key, e.target.value)} />
        </Fragment>))}
      </div>
      {d.reason && <div className="card-reason">{d.reason}</div>}
      {d.warning && <div className="card-warning">{d.warning}</div>}
      <div className="draft-foot">
        {d.rule && !door.limited && <button className="link" disabled={busy} title="Send this, and let this Bot use this tool without a draft from now on"
          onClick={() => void sure("Send this and stop drafting?", { text: "From now on this Bot uses this tool without showing you a draft first.", yes: "Send and stop drafting" }).then((ok) => { if (ok) decide("always"); })}>Stop drafting</button>}
        <span className="grow" />
        <button className="link" disabled={busy} data-no onClick={() => decide("deny")}>Discard</button>
        <button className="link" disabled={busy} title="Keep it as a Page, with your changes. Nothing is sent." onClick={() => decide("save")}>Save Draft</button>
        <button className="primary" disabled={busy} data-yes onClick={() => decide("once")}>{edited ? "Send with my edits" : "Send"}</button>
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
    return <div className={"decided " + (d.status === "filled" ? "auto" : "deny")} data-item={item.id}><span>{d.status === "filled" ? "Filled into the page" : "Sign-in form closed"}</span> · {d.site}{d.status === "filled" ? <span className="muted"> · secret values were never shown to your Bot</span> : null}</div>;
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

type Attachment = { path: string; name: string; image: boolean };
type Suggestion = { kind: string; name: string; insert: string; hint: string;
  /** An app this Bot cannot use yet: what picking it does. True when its name may then go in the message. */ first?: () => Promise<boolean> };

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
const Transcript = memo(function Transcript({ bot, items, retryId, onError, openPages, onReply }: {
  bot: Bot; items: Item[]; /** The error that can be tried again now, if any. */ retryId: string | null; onError: (m: string) => void; openPages: (title?: string) => void; onReply: (item: Item) => void;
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
          ? <ItemView key={e.item.id} item={e.item} bot={bot} onError={onError} openPages={openPages} actions onReply={onReply} retry={e.item.id === retryId} />
          : <StepGroup key={"steps" + first.id} steps={e.steps} bot={bot} onError={onError} openPages={openPages} />];
      })}
    </>
  );
}, (a, b) => a.items === b.items && a.retryId === b.retryId && a.bot.id === b.bot.id && a.onError === b.onError && a.openPages === b.openPages && a.onReply === b.onReply);

export function Chat({ bot, detail, state, panel, setPanel, onError, refresh, focus, onFocused, loadEarlier, loadAll, openPage }: {
  bot: Bot; detail: Detail; state: State;
  panel: PanelTab | null; setPanel: (p: PanelTab | null) => void; onError: (m: string) => void; refresh: () => Promise<void>;
  focus?: string | null; onFocused?: () => void; loadEarlier: () => Promise<boolean>; loadAll: () => Promise<void>;
  /** Opens one of this Bot's Pages beside the chat. */ openPage?: (pageId: string) => void;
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
  const jump = useJump(scroller, stick, detail.items);
  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    jump.moved(el);
    if (el.scrollTop < 400 && detail.more && !anchor.current) {
      anchor.current = { height: el.scrollHeight, top: el.scrollTop };
      // The mark stays until the earlier messages are on screen (the effect above), or goes now if none are coming.
      void loadEarlier().then((coming) => { if (!coming) anchor.current = null; }, () => { anchor.current = null; });
    }
  };

  // "Open" on the step that wrote a Page opens that Page, as in Grok Bot; the list when it is gone or renamed.
  const pagesNow = useRef(detail.pages); pagesNow.current = detail.pages;
  const openPages = useCallback((title?: string) => {
    const wanted = typeof title === "string" ? title.trim().toLowerCase() : "";
    const page = wanted ? pagesNow.current.find((p) => p.title.trim().toLowerCase() === wanted) : undefined;
    if (page && openPage) openPage(page.id); else setPanel("pages");
  }, [setPanel, openPage]);
  const onReply = useCallback((it: Item) => { setReplyTo(it); input.current?.focus(); }, []);
  // Messages waiting their turn come after what the Bot is doing now, whenever they were written.
  const read = useMemo(() => (detail.items.some((i) => i.data?.waiting) ? detail.items.filter((i) => !i.data?.waiting) : detail.items), [detail.items]);
  const inLine = useMemo(() => detail.items.filter((i) => i.data?.waiting), [detail.items]);
  const waiting = useMemo(() => detail.items.some((i) => (i.kind === "approval" || i.kind === "secure_form") && i.data.status === "pending"), [detail.items]);
  // An error or a stop can be taken up again while it is the last thing in the chat and the Bot is free.
  const newest = useMemo(() => { for (let n = detail.items.length - 1; n >= 0; n--) if (detail.items[n].kind !== "divider") return detail.items[n]; }, [detail.items]);
  const end = read.filter((i) => !i.data?.unsent).at(-1);
  const retryId = bot.running ? null : end?.kind === "divider" && end.data.retry === true ? end.id : newest?.kind === "error" && newest.data.retry === true ? newest.id : null;

  return (
    // In light mode your messages take this Bot's colour (see .chat.solo in the styles).
    <main className="chat solo" style={{ ["--bubble-bot" as any]: behindText(bot.color), ["--on-bubble-bot" as any]: onColor(bot.color) }}>
      <header>
        <span className="spacer" />
        <h1 className="title-line"><button className="title" onClick={() => setPanel(panel === "details" ? null : "details")} title="Bot details">
          <Avatar bot={bot} size={22} /><span dir="auto">{bot.name.trim()}</span>
        </button></h1>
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
              <p className="muted">Give {bot.name.trim()} one job in your first message: what you want back, where to look, and when to check with you.</p>
              <Starters bot={bot} />
            </div>
          )}
          {detail.more && <div className="divider earlier">Earlier messages…</div>}
          <Transcript bot={bot} items={read} retryId={retryId} onError={onError} openPages={openPages} onReply={onReply} />
          <Writing bot={bot} waiting={waiting} />
          {inLine.map((i) => <ItemView key={i.id} item={i} bot={bot} onError={onError} openPages={openPages} />)}
          {bot.queuedOther > 0 && <div className="divider">{bot.queuedOther} other {bot.queuedOther === 1 ? "job is" : "jobs are"} waiting for {bot.name.trim()} to finish</div>}
        </div>
      </div>

      <JumpDown jump={jump} />
      <NoModel bot={bot} state={state} refresh={refresh} onError={onError} choose={() => setPanel("details")} />
      <SignInAgain apps={state.connectors.filter((c) => detail.connectorIds.includes(c.id))} busy={bot.running}
        goOn={async (text) => { try { await api("POST", `/api/bots/${bot.id}/messages`, { text, files: [] }); } catch (e: any) { onError(e.message); throw e; } stick.current = true; await refresh().catch(() => {}); }} />
      <Composer bot={bot} detail={detail} state={state} input={input} replyTo={replyTo} setReplyTo={setReplyTo}
        onError={onError} refresh={refresh} onSent={() => { stick.current = true; }} />
    </main>
  );
}

/** Over the message box of a Bot that has no real model to think with: what that means, and the one step that mends it.
 *  Without it a first Bot made before a key was added plays its scripted example, and nothing says so. */
const KEYED = ["anthropic", "openai", "xai", "openrouter"];
function NoModel({ bot, state, refresh, onError, choose }: { bot: Bot; state: State; refresh: () => Promise<void>; onError: (m: string) => void; choose: () => void }) {
  const [busy, setBusy] = useState(false);
  const p = state.providers.find((x) => x.id === bot.provider_id), name = bot.name.trim();
  const example = p?.kind === "mock", lost = !!p && KEYED.includes(p.id) && !p.hasKey;
  if (!example && !lost) return null;
  const claude = state.providers.find((x) => x.id === "anthropic")?.hasKey ? state.claudeModels[0] : "";
  const useClaude = () => { setBusy(true); api("PATCH", `/api/bots/${bot.id}`, { provider_id: "anthropic", model: claude }).then(refresh).catch((e) => onError(e.message)).finally(() => setBusy(false)); };
  const step = claude ? <button className="pill" disabled={busy || bot.running} onClick={useClaude} title="Starts a new conversation; memory carries over">Use {claude}</button>
    : state.providers.some((x) => x.hasKey) ? <button className="pill" onClick={choose}>Choose its model</button>
    : door.limited ? null : <button className="pill" onClick={ask.keys}>Add a model key</button>;
  return (
    <div className="nomodel" role="status">
      <span>{example ? `${name} has no model yet. What it says and does here is a scripted example.` : `No key is saved for ${p!.name}, so ${name} cannot answer.`}{!step && " Add a key on that Mac."}</span>{step}
    </div>
  );
}

/** Ways to begin, in a chat with nothing in it. One goes into the message box to be finished; nothing is sent. */
const STARTERS: { icon: string; name: string; text: string; needs?: (b: Bot) => boolean }[] = [
  { icon: "sun", name: "Plan my day", text: "Help me plan today. Ask me what is on my plate, then give me a short plan in order." },
  { icon: "search", name: "Look something up", text: "Find the best options for … Compare the top three in a table, with links, and say which one you would pick.", needs: (b) => !!b.browser },
  { icon: "pencil", name: "Draft something", text: "Draft a message to … about … Keep it short and friendly, and show it to me first." },
  { icon: "clock", name: "Do it every week", text: "Every Monday at 9:00, …" },
  { icon: "file", name: "Work through a file", text: "I've attached a file. Sum it up in five points and list what needs doing, by when." },
];
function Starters({ bot }: { bot: Bot }) {
  return (
    <div className="starters">
      {STARTERS.filter((s) => s.needs?.(bot) ?? true).slice(0, 4).map((s) => (
        <button key={s.name} onClick={() => ask.prefill(s.text, { chat: bot.id })}><Icon name={s.icon} size={15} /><span><strong>{s.name}</strong><span className="muted small clamp">{s.text}</span></span></button>
      ))}
    </div>
  );
}

/** The message box of a Bot's chat: what you type, files, @ suggestions and dictation. It is its own
 *  piece so that typing redraws the box and nothing else. Files can be dropped anywhere on the chat. */
function Composer({ bot, detail, state, input, replyTo, setReplyTo, onError, refresh, onSent }: {
  bot: Bot; detail: Detail; state: State; input: React.RefObject<HTMLTextAreaElement | null>;
  replyTo: Item | null; setReplyTo: (i: Item | null) => void; onError: (m: string) => void; refresh: () => Promise<void>; onSent: () => void;
}) {
  const [draft, setDraft] = useState(() => sessionStorage.getItem(`draft.${bot.id}`) ?? "");
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const [mention, setMention] = useState<{ query: string; index: number; /** Chosen with the arrow keys. */ moved?: boolean } | null>(null);
  const [listening, setListening] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const recog = useRef<any>(null);

  const comments = useComments(bot.id);
  useEffect(() => { sessionStorage.setItem(`draft.${bot.id}`, draft); }, [draft, bot.id]);
  useAsked<Prefill>("prefill", (p) => {
    if (p.chat && p.chat !== bot.id) return;
    const next = prefilled(draft, p);
    if (next !== null) setDraft(next);
    if (p.files?.length) setFiles((cur) => [...cur, ...p.files!.filter((f) => !cur.some((x) => x.path === f)).map((path) => ({ path, name: uploadName(path), image: isImageName(path) }))].slice(0, MAX_FILES));
    // A starter has a gap to fill in: the caret goes there. Otherwise it goes to the end.
    requestAnimationFrame(() => { const el = input.current; if (!el) return; el.focus(); const gap = next === p.text ? el.value.indexOf("…") : -1; if (gap >= 0) el.setSelectionRange(gap, gap + 1); else el.setSelectionRange(el.value.length, el.value.length); el.scrollTop = el.scrollHeight; });
  });
  // "Edit" on one of your messages: its words and files take the place of what is in the box, never without asking.
  // One the Bot has not read leaves the chat first; if the Bot has it by now, nothing changes.
  const takingBack = useRef(false);
  useAsked<Item>("edit", async (it) => {
    if (it.bot_id !== bot.id || takingBack.current) return;
    const d = it.data, over = { draft, files };
    if ((draft.trim() || files.length || uploading || replyTo) && !(await sure("Replace what you’re writing?", { text: "What you wrote, attached or were replying to in the message box will be lost.", yes: "Replace", danger: true }))) return;
    if (d.waiting || d.unsent) {
      takingBack.current = true;
      try { await api("DELETE", `/api/items/${it.id}`); } catch (e: any) { onError(e.message); return; } finally { takingBack.current = false; }
    }
    refills.set(bot.id, {
      text: String(d.text ?? ""), over,
      files: ((d.files ?? []) as string[]).map((path) => ({ path, name: uploadName(path), image: isImageName(path) })),
      replyTo: d.replyTo ? { id: d.replyTo.id, bot_id: bot.id, ts: 0, kind: d.replyTo.who === "You" ? "user" : "assistant", data: { text: d.replyTo.text }, group_id: "" } : null,
    });
    window.dispatchEvent(new CustomEvent("botclaw-refill"));
  });
  const takeRefill = useCallback(() => {
    const r = refills.get(bot.id);
    if (!r) return;
    refills.delete(bot.id);
    hush(); // words still being heard were for the message that was there before
    setDraft((cur) => (cur.trim() && cur !== r.over.draft ? `${r.text}\n\n${cur}` : r.text));
    setFiles((cur) => [...r.files, ...cur.filter((f) => ![...r.over.files, ...r.files].some((x) => x.path === f.path))]);
    setReplyTo(r.replyTo); setMention(null);
    requestAnimationFrame(() => { const el = input.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
  }, [bot.id]); // eslint-disable-line
  useAsked("refill", takeRefill);
  useEffect(takeRefill, [takeRefill]);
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
    // Also the apps it cannot use yet, once you type a letter: one to switch on for it, or one to add first.
    if (q && !door.limited) {
      const mine = bot.name.trim(), known = new Set(state.connectors.map((c) => c.url));
      all.push(...state.connectors.filter((c) => !detail.connectorIds.includes(c.id)).map((c) => ({ kind: "App", name: c.name, insert: "@" + c.name, hint: `Off for ${mine}. Switch it on…`, first: async () => {
        if (!(await sure(`Let ${mine} use ${c.name}?`, { text: `Each thing it does there asks you first, except what you always allow${bot.auto_review ? " and what Auto Review lets through" : ""}. You can switch it off again under Details.`, yes: "Switch on" }))) return false;
        await api("PUT", `/api/bots/${bot.id}/connectors`, { ids: [...detail.connectorIds, c.id] });
        await refresh().catch(() => {});
        return true;
      } })));
      all.push(...FEATURED.filter((a) => !known.has(a.url)).map((a) => ({ kind: "App", name: a.title, insert: "", hint: "Not connected. Connect…", first: async () => { ask.apps(a.name); return false; } })));
    }
    const at = (s: Suggestion) => { const n = s.name.toLowerCase(); return n.startsWith(q) ? 0 : n.includes(q) || n.replace(/\s+/g, "-").includes(q) ? 1 : 2; };
    // What can be used comes before what cannot, and names that begin with what you typed before the others.
    return all.filter((s) => at(s) < (s.first ? 1 : 2) || (s.first && s.name.toLowerCase().split(/[\s-]+/).some((w) => w.startsWith(q)))).sort((a, b) => Number(!!a.first) - Number(!!b.first) || at(a) - at(b)).slice(0, 8);
  }, [mention, state, detail, bot.id, bot.name, refresh]);

  // Return takes the marked one. An app that is not switched on is marked only by the arrow keys: "meet at @google"
  // and Return still sends the message instead of opening a dialog.
  const aimed = mention && suggestions[mention.index] && (mention.moved || !suggestions[mention.index].first) ? mention.index : -1;

  const onDraft = (value: string, caret: number) => {
    setDraft(value);
    const typed = typedMention(value.slice(0, caret));
    setMention(typed !== undefined ? { query: typed, index: 0 } : null);
  };
  const pick = async (s: Suggestion) => {
    const el = input.current!;
    if (s.first) {
      setMention(null);
      try { if (!(await s.first())) return; } catch (e: any) { onError(e.message); return; }
    }
    const before = withoutTypedMention(draft.slice(0, el.selectionStart)) + s.insert + " ";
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
  const dropping = useDropFiles(input, addFiles); // anywhere on this chat

  // A card waiting for a yes or no can be answered by typing it (yes-no.ts). Only when there is one such card, and it was
  // there before this message was begun: a "yes" meant for something else must not land on a card that has just come up.
  const cards = detail.items.filter((i) => i.kind === "approval" && i.data.status === "pending"), open = cards.length === 1 ? cards[0] : null;
  const begun = useRef("");
  useEffect(() => { if (!draft) begun.current = open?.id ?? ""; }, [draft, open?.id]);
  const plain = open && begun.current === open.id && !files.length && !comments.length && !replyTo && !(open.data.macOnly && door.limited);
  const typed = plain ? yesOrNo(draft, Array.isArray(open.data.draft)) : null;
  const typedDoes = typed === "yes" ? (Array.isArray(open?.data.draft) ? "sends the draft above" : "allows this once") : Array.isArray(open?.data.draft) ? "discards the draft above" : "denies this";

  const send = async () => {
    const text = draft.trim();
    if (typed) {
      // The card's own button is pressed, so a draft goes out as it was edited there. Out of sight, it is shown first.
      const card = document.querySelector(`[data-answer="${open!.id}"]`), button = card?.querySelector<HTMLButtonElement>(`[data-${typed}]`);
      if (!button || button.disabled) return;
      const at = button.getBoundingClientRect(), pane = button.closest(".transcript")?.getBoundingClientRect();
      if (pane && (at.top < pane.top || at.bottom > pane.bottom)) { button.scrollIntoView({ block: "center" }); return; }
      hush(); setDraft(""); setMention(null); button.click();
      return;
    }
    if ((!text && !files.length && !comments.length) || uploading) return;
    if (typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission();
    hush();
    const sent = files, answering = replyTo, remarks = comments;
    setDraft(""); setFiles([]); setMention(null); setReplyTo(null); clearComments(bot.id);
    onSent();
    // Comments on a Page go under the message, each with the part it is about.
    const whole = [text, commentsAsText(remarks)].filter(Boolean).join("\n\n");
    try { await api("POST", `/api/bots/${bot.id}/messages`, { text: whole, files: sent.map((f) => f.path), replyTo: answering?.id }); }
    catch (e: any) { setDraft(text); setFiles(sent); setReplyTo(answering); restoreComments(bot.id, remarks); onError(e.message); return; }
    // The message is in. Drawing the chat again can fail by itself (a lost connection), and must not put it back in the box.
    await refresh().catch(() => {});
  };

  // Dictation where the browser offers it: speech becomes editable text in the box, nothing is sent by itself.
  // Sending ends it there: words still on their way would otherwise land in the emptied box.
  const hush = () => { const r = recog.current; if (!r) return; r.onresult = null; r.abort(); recog.current = null; setListening(false); };
  const Speech = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
  const dictate = () => {
    if (listening && recog.current) { recog.current.stop(); return; }
    const r = new Speech();
    r.continuous = true; r.interimResults = false; r.lang = navigator.language;
    r.onresult = (e: any) => { const said = [...e.results].slice(e.resultIndex).map((x: any) => x[0].transcript).join(" "); setDraft((d) => (d ? d + " " : "") + said.trim()); };
    r.onend = () => { if (recog.current === r) { recog.current = null; setListening(false); } };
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
      {dropping && <div className="dropzone"><span><Icon name="file" size={18} />Drop to attach for {bot.name.trim()}</span></div>}
      <div className="composer-wrap">
        {mention && suggestions.length > 0 && (
          <div className="suggest" role="listbox">
            {suggestions.map((s, i) => (
              <button key={s.kind + s.name} role="option" aria-selected={i === aimed} className={i === aimed ? "active" : ""} onMouseDown={(e) => { e.preventDefault(); void pick(s); }}>
                <span className="suggest-kind">{s.kind}</span><span>{s.name}</span><span className="muted suggest-hint">{s.hint}</span>
              </button>
            ))}
          </div>
        )}
        <AttachStrip files={files} uploading={uploading} onRemove={(f) => setFiles(files.filter((x) => x.path !== f.path))} />
        {comments.length > 0 && (
          <div className="page-comments">
            {comments.map((c) => (
              <div className="replying" key={c.id}>
                <Icon name="reply" size={13} />
                <button className="replying-text as-text" title="Change this comment" onClick={() => void askText(`Comment on ${c.part}`, { value: c.text, long: true, mayBeEmpty: true, text: "Leave it empty to remove the comment." }).then((t) => { if (t === null) return; if (t.trim()) editComment(bot.id, c.id, t.trim().slice(0, 500)); else removeComment(bot.id, c.id); })}>
                  <strong>{c.text}</strong> on {c.part}, in {c.pageTitle}
                </button>
                <button className="chip-x" onClick={() => removeComment(bot.id, c.id)} aria-label="Remove this comment"><Icon name="x" size={11} /></button>
              </div>
            ))}
          </div>
        )}
        {typed && <p className="typed-answer" role="status">Return {typedDoes}.</p>}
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
          <textarea ref={input} dir="auto" value={draft} rows={1} placeholder={messageHint(bot.name)} spellCheck={document.documentElement.dataset.spell !== "off"}
            onChange={(e) => onDraft(e.target.value, e.target.selectionStart)}
            onPaste={(e) => { const imgs = [...e.clipboardData.files]; if (imgs.length) { e.preventDefault(); void addFiles(imgs); } }}
            onKeyDown={(e) => {
              if (mention && suggestions.length) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setMention({ ...mention, moved: true, index: aimed < 0 ? (e.key === "ArrowDown" ? 0 : suggestions.length - 1) : (aimed + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length }); return; }
                if ((e.key === "Enter" || e.key === "Tab") && aimed >= 0) { e.preventDefault(); void pick(suggestions[aimed]); return; }
                if (e.key === "Escape") { setMention(null); return; }
              }
              if (e.key === "Escape" && replyTo) { setReplyTo(null); return; }
              // Up in an empty box brings back your last message, to change and send again.
              if (e.key === "ArrowUp" && !draft && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
                const mine = detail.items.findLast((i) => isEditable(i) && i.data.text);
                if (mine) { e.preventDefault(); ask.edit(mine); return; }
              }
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
            }} />
          {Speech && <button className={"round" + (listening ? " live" : "")} onClick={dictate} aria-label={listening ? "Stop voice input" : "Start voice input"} title="Voice input (⌘D)"><Icon name="mic" /></button>}
          {bot.running && !hasText
            ? <button className="round solid" onClick={() => api("POST", `/api/bots/${bot.id}/stop`, {}).catch((e) => onError(e.message))} aria-label="Stop" title="Stop"><Icon name="stop" /></button>
            : <button className="round solid" disabled={!hasText || uploading > 0} onClick={send} aria-label="Send" title={bot.running ? "Send (waits until the Bot is free)" : "Send"}><Icon name="send" /></button>}
        </div>
      </div>
    </footer>
  );
}
const MAX_FILES = 10;
export const uploadName = (path: string) => path.replace(/^uploads\/[a-z0-9]+-/, "");
