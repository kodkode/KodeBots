import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, upload, type Bot, type GroupChat, type Item, type State } from "./api.ts";
import { Avatar, Icon, Menu, Modal, messageHint, timeLabel, useAutoGrow, type MenuItem } from "./ui.tsx";
import { askText, sure } from "./ask-box.tsx";
import { SignInAgain } from "./connectors.tsx";
import { AttachStrip, JumpDown, useDropFiles, useJump } from "./composer-parts.tsx";
import { FindBar, uploadName, ItemView, StepGroup, prefilled, takeFiles, useAsked, useFocusItem, typedMention, useStickToBottom, withSteps, withoutTypedMention, type Prefill } from "./chat.tsx";

export function NewGroup({ state, onClose, onCreated }: { state: State; onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [err, setErr] = useState("");
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length < 6 ? [...p, id] : p));
  return (
    <Modal title="New group chat" onClose={onClose}>
      <p className="muted small">Put two to six Bots in one conversation. The first Bot you pick answers when you mention no one; use @Name or @everyone to address others. Bots can pass the turn to each other, a few times per message.</p>
      <label className="field">Name<input dir="auto" value={name} onChange={(e) => setName(e.target.value)} placeholder="Optional" maxLength={60} /></label>
      <div className="field-label">To:</div>
      <div className="files">
        {state.bots.map((b) => (
          <label key={b.id} className="pick-row">
            <input type="checkbox" checked={picked.includes(b.id)} onChange={() => toggle(b.id)} />
            <Avatar bot={b} size={26} /><span>{b.name.trim()}</span>
            {picked[0] === b.id && <span className="label-chip">answers first</span>}
          </label>
        ))}
      </div>
      {state.bots.length < 2 && <p className="note">You need at least two Bots to start a group.</p>}
      {err && <p className="error">{err}</p>}
      <div className="row end">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={picked.length < 2} onClick={() => api("POST", "/api/groups", { name, botIds: picked }).then((r) => onCreated(r.id)).catch((e) => setErr(e.message))}>Create</button>
      </div>
    </Modal>
  );
}

/** Who is in a group chat: add or take out Bots (two to six stay). The first one answers when no one is mentioned. */
function Members({ group, state, onClose, refresh }: { group: GroupChat; state: State; onClose: () => void; refresh: () => Promise<void> }) {
  const [picked, setPicked] = useState<string[]>(group.memberIds);
  const [err, setErr] = useState("");
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length < 6 ? [...p, id] : p));
  const same = picked.length === group.memberIds.length && picked.every((id, i) => id === group.memberIds[i]);
  return (
    <Modal title="Members" onClose={onClose}>
      <p className="muted small">Two to six Bots. The first one picked answers when you mention no one. A Bot you take out keeps its own chat; what it said here stays.</p>
      <div className="files">
        {state.bots.map((b) => (
          <label key={b.id} className="pick-row">
            <input type="checkbox" checked={picked.includes(b.id)} onChange={() => toggle(b.id)} />
            <Avatar bot={b} size={26} /><span>{b.name.trim()}</span>
            {picked[0] === b.id && <span className="label-chip">answers first</span>}
          </label>
        ))}
      </div>
      {err && <p className="error">{err}</p>}
      <div className="row end">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={picked.length < 2 || same} onClick={() => api("PATCH", `/api/groups/${group.id}`, { botIds: picked }).then(refresh).then(onClose).catch((e) => setErr(e.message))}>Save</button>
      </div>
    </Modal>
  );
}

const noPages = () => {};
/** The messages of a group chat. Typing in the message box does not redraw it. */
const GroupTranscript = memo(function GroupTranscript({ items, members, byId, onError }: { items: Item[]; members: Bot[]; byId: Map<string, Bot>; onError: (m: string) => void }) {
  const entries = useMemo(() => withSteps(items), [items]);
  let lastTs = 0, lastSpeaker = "";
  return (
    <>
      {entries.flatMap((e) => {
        const item = "item" in e ? e.item : e.steps[0];
        const stamp = item.ts - lastTs > 30 * 60_000 ? <div className="stamp" key={"t" + item.id}>{timeLabel(item.ts)}</div> : null;
        lastTs = "item" in e ? item.ts : e.steps[e.steps.length - 1].ts;
        const bot = byId.get(item.bot_id);
        const speaks = item.kind !== "user" && item.kind !== "divider" && item.kind !== "handoff";
        const label = speaks && bot && lastSpeaker !== item.bot_id ? <div className="speaker" key={"s" + item.id}><Avatar bot={bot} size={18} />{bot.name.trim()}</div> : null;
        if (speaks || item.kind === "user") lastSpeaker = item.kind === "user" ? "" : item.bot_id;
        return [stamp, label, "item" in e
          ? <ItemView key={item.id} item={item} bot={bot ?? members[0]} onError={onError} openPages={noPages} actions />
          : <StepGroup key={"steps" + item.id} steps={e.steps} bot={bot ?? members[0]} onError={onError} openPages={noPages} />];
      })}
    </>
  );
});

export function GroupView({ group, items, state, onError, refresh, onDeleted, openBot, focus, onFocused }: {
  group: GroupChat; items: Item[]; state: State; onError: (m: string) => void; refresh: () => Promise<void>; onDeleted: () => void; openBot: (id: string) => void;
  focus?: string | null; onFocused?: () => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  const [finding, setFinding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const members = useMemo(() => group.memberIds.map((id) => state.bots.find((b) => b.id === id)).filter((b): b is Bot => !!b), [group.memberIds, state.bots]);
  const byId = useMemo(() => new Map(state.bots.map((b) => [b.id, b])), [state.bots]);
  useStickToBottom(scroller, stick);
  useFocusItem(scroller, stick, focus, items.length, onFocused);
  useAsked("find", () => setFinding(true));
  useAsked("members", () => setEditing(true));
  const jump = useJump(scroller, stick, items);
  const working = members.filter((b) => b.running), asking = working.filter((b) => b.attention), busy = working.filter((b) => !b.attention);
  const rename = () => void askText("Rename this chat", { value: group.name, yes: "Rename" }).then((name) => { if (name?.trim() && name.trim() !== group.name) void api("PATCH", `/api/groups/${group.id}`, { name: name.trim().slice(0, 60) }).then(refresh).catch((e) => onError(e.message)); });
  const remove = () => void sure(`Delete “${group.name}”?`, { text: "The group and its conversation go. The Bots themselves stay.", yes: "Delete", danger: true }).then((ok) => { if (ok) void api("DELETE", `/api/groups/${group.id}`).then(onDeleted).catch((e) => onError(e.message)); });

  return (
    <main className="chat">
      <header>
        <span className="spacer" />
        <h1 className="title-line"><button className="title" title="Rename this chat" onClick={rename}>
          <span className="stack">{members.slice(0, 4).map((b) => <Avatar key={b.id} bot={b} size={20} />)}</span><span dir="auto">{group.name}</span>
        </button></h1>
        <span className="spacer right">
          <button className="pill" onClick={() => setEditing(true)} title="Add or take out Bots">{members.length} Bots</button>
          <button className="round" aria-label="More" title="More" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.right - 200, y: r.bottom + 6, items: [
            { label: "Find in chat", onClick: () => setFinding(true) }, { label: "Members…", onClick: () => setEditing(true) }, { label: "Rename chat", onClick: rename }, "-", { label: "Delete chat…", danger: true, onClick: remove }] }); }}><Icon name="dots" /></button>
        </span>
      </header>
      {finding && <FindBar scroller={scroller} stick={stick} stamp={items} onClose={() => { setFinding(false); input.current?.focus(); }} />}
      <div className="transcript" ref={scroller} onScroll={(e) => jump.moved(e.currentTarget)}>
        <div className="column">
          {items.length === 0 && (
            <div className="first">
              <span className="stack big">{members.map((b) => <Avatar key={b.id} bot={b} size={44} />)}</span>
              <h2>{group.name}</h2>
              <p className="muted">Write to the group. {members[0]?.name.trim()} answers unless you mention someone with @Name, or @everyone. Approval cards appear in each Bot's own chat.</p>
            </div>
          )}
          <GroupTranscript items={items} members={members} byId={byId} onError={onError} />
          {/* A Bot that waits for you is not working: nothing goes on until its card, in its own chat, is answered. */}
          {asking.map((b) => <div className="activity" role="status" key={b.id}><Avatar bot={b} size={20} /><span>{b.name.trim()} is waiting for your OK.</span><button className="pill" onClick={() => openBot(b.id)}>Open its chat</button></div>)}
          {busy.length > 0 && <div className="activity"><span className="stack">{busy.map((b) => <span className="bob" key={b.id}><Avatar bot={b} size={20} /></span>)}</span><span>{busy.map((b) => b.name.trim()).join(", ")} busy</span></div>}
        </div>
      </div>
      <JumpDown jump={jump} />
      <SignInAgain apps={state.connectors.filter((c) => c.bots?.some((id) => group.memberIds.includes(id)))} busy={working.length > 0}
        goOn={async (text, apps) => { // said to the Bots that use the app: without a name only the first member would answer
          const to = members.filter((b) => apps.some((c) => c.bots?.includes(b.id))).map((b) => `@${b.name.trim()}`).join(" ");
          try { await api("POST", `/api/groups/${group.id}/messages`, { text: `${to} ${text}`, files: [] }); } catch (e: any) { onError(e.message); throw e; }
          stick.current = true; await refresh().catch(() => {});
        }} />
      <GroupComposer group={group} members={members} input={input} onError={onError} refresh={refresh} onSent={() => { stick.current = true; }} />
      {editing && <Members group={group} state={state} onClose={() => setEditing(false)} refresh={refresh} />}
      {menu && <Menu {...menu} onClose={() => setMenu(null)} />}
    </main>
  );
}

type Attached = { path: string; name: string };
const MAX_FILES = 10;
/** The message box of a group chat, with files and @ suggestions. Its own piece, so typing redraws only the box. */
function GroupComposer({ group, members, input, onError, refresh, onSent }: {
  group: GroupChat; members: Bot[]; input: React.RefObject<HTMLTextAreaElement | null>; onError: (m: string) => void; refresh: () => Promise<void>; onSent: () => void;
}) {
  const [draft, setDraft] = useState(() => sessionStorage.getItem(`draft.g.${group.id}`) ?? "");
  const [files, setFiles] = useState<Attached[]>([]);
  const [uploading, setUploading] = useState(0);
  const [mention, setMention] = useState<{ query: string; index: number } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  useAutoGrow(input, draft);
  useEffect(() => { sessionStorage.setItem(`draft.g.${group.id}`, draft); }, [draft, group.id]);
  useAsked<Prefill>("prefill", (p) => {
    if (p.chat && p.chat !== group.id) return;
    const next = prefilled(draft, p);
    if (next !== null) setDraft(next);
    if (p.files?.length) setFiles((cur) => [...cur, ...p.files!.filter((f) => !cur.some((x) => x.path === f)).map((path) => ({ path, name: uploadName(path) }))].slice(0, MAX_FILES));
    requestAnimationFrame(() => { const el = input.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
  });

  const suggestions = useMemo(() => {
    if (!mention) return [];
    const q = mention.query.toLowerCase();
    return [...members.map((b) => ({ name: b.name.trim(), insert: "@" + b.name.trim().replace(/\s+/g, "-") })), { name: "everyone", insert: "@everyone" }]
      .filter((s) => s.name.toLowerCase().includes(q));
  }, [mention, members]);
  const pick = (s: { insert: string }) => {
    const el = input.current!;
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
        const r = await upload(`/api/groups/${group.id}/upload?name=${encodeURIComponent(f.name || "pasted.png")}`, f);
        setFiles((cur) => [...cur, { path: r.path, name: r.name }]);
      } catch (e: any) { onError(e.message); }
      setUploading((n) => n - 1);
    }
  }, [group.id, onError]);
  const takeWaiting = useCallback(() => { const files = takeFiles(group.id); if (files.length) void addFiles(files); }, [group.id, addFiles]);
  useAsked("attach", takeWaiting);
  useEffect(takeWaiting, [takeWaiting]);
  const dropping = useDropFiles(input, addFiles);

  const send = async () => {
    const text = draft.trim();
    if ((!text && !files.length) || uploading) return;
    const sent = files;
    setDraft(""); setFiles([]); setMention(null); onSent();
    try { await api("POST", `/api/groups/${group.id}/messages`, { text, files: sent.map((f) => f.path) }); }
    catch (e: any) { setDraft(text); setFiles(sent); onError(e.message); return; }
    await refresh().catch(() => {}); // it is sent: a chat that could not be drawn again is not a reason to put it back
  };
  const hasText = !!draft.trim() || files.length > 0;

  return (
    <footer>
      {dropping && <div className="dropzone"><span><Icon name="file" size={18} />Drop to attach for the group</span></div>}
      <div className="composer-wrap">
        {mention && suggestions.length > 0 && (
          <div className="suggest" role="listbox">
            {suggestions.map((s, i) => (
              <button key={s.name} role="option" aria-selected={i === mention.index} className={i === mention.index ? "active" : ""} onMouseDown={(e) => { e.preventDefault(); pick(s); }}>
                <span className="suggest-kind">{s.name === "everyone" ? "All" : "Bot"}</span><span>{s.name}</span>
              </button>
            ))}
          </div>
        )}
        <AttachStrip files={files} uploading={uploading} onRemove={(f) => setFiles(files.filter((x) => x.path !== f.path))} />
        <div className="composer">
          <button className="round" onClick={() => picker.current?.click()} aria-label="Attach files" title="Attach files"><Icon name="plus" /></button>
          <input ref={picker} type="file" multiple hidden onChange={(e) => { void addFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
          <textarea ref={input} dir="auto" value={draft} rows={1} placeholder={messageHint(group.name)} spellCheck={document.documentElement.dataset.spell !== "off"}
            onChange={(e) => { setDraft(e.target.value); const typed = typedMention(e.target.value.slice(0, e.target.selectionStart)); setMention(typed !== undefined ? { query: typed, index: 0 } : null); }}
            onPaste={(e) => { const pasted = [...e.clipboardData.files]; if (pasted.length) { e.preventDefault(); void addFiles(pasted); } }}
            onKeyDown={(e) => {
              if (mention && suggestions.length) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setMention({ ...mention, index: (mention.index + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length }); return; }
                if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(suggestions[mention.index]); return; }
                if (e.key === "Escape") { setMention(null); return; }
              }
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
            }} />
          {group.running && !hasText
            ? <button className="round solid" onClick={() => api("POST", `/api/groups/${group.id}/stop`, {}).catch((e) => onError(e.message))} aria-label="Stop" title="Stop all Bots in this group"><Icon name="stop" /></button>
            : <button className="round solid" disabled={!hasText || uploading > 0} onClick={send} aria-label="Send"><Icon name="send" /></button>}
        </div>
      </div>
    </footer>
  );
}
