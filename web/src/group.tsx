import { useEffect, useMemo, useRef, useState } from "react";
import { api, type GroupChat, type Item, type State } from "./api.ts";
import { Avatar, Icon, Modal, timeLabel, useAutoGrow } from "./ui.tsx";
import { ItemView, StepGroup, useFocusItem, withSteps } from "./chat.tsx";

export function NewGroup({ state, onClose, onCreated }: { state: State; onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [err, setErr] = useState("");
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length < 6 ? [...p, id] : p));
  return (
    <Modal title="New group chat" onClose={onClose}>
      <p className="muted small">Put two to six Bots in one conversation. The first Bot you pick answers when you mention no one; use @Name or @everyone to address others. Bots can pass the turn to each other, a few times per message.</p>
      <label className="field">Name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="Optional" maxLength={60} /></label>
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

export function GroupView({ group, items, state, onError, refresh, onDeleted, focus, onFocused }: {
  group: GroupChat; items: Item[]; state: State; onError: (m: string) => void; refresh: () => Promise<void>; onDeleted: () => void;
  focus?: string | null; onFocused?: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [mention, setMention] = useState<{ query: string; index: number } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  const members = useMemo(() => group.memberIds.map((id) => state.bots.find((b) => b.id === id)).filter((b): b is NonNullable<typeof b> => !!b), [group.memberIds, state.bots]);
  const byId = useMemo(() => new Map(state.bots.map((b) => [b.id, b])), [state.bots]);
  useEffect(() => { const el = scroller.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [items]);
  useFocusItem(scroller, stick, focus, items.length, onFocused);
  useAutoGrow(input, draft);

  const suggestions = useMemo(() => {
    if (!mention) return [];
    const q = mention.query.toLowerCase();
    return [...members.map((b) => ({ name: b.name.trim(), insert: "@" + b.name.trim().replace(/\s+/g, "-") })), { name: "everyone", insert: "@everyone" }]
      .filter((s) => s.name.toLowerCase().includes(q));
  }, [mention, members]);
  const pick = (s: { insert: string }) => {
    const el = input.current!;
    const before = draft.slice(0, el.selectionStart).replace(/@([\w-]*)$/, s.insert + " ");
    setDraft(before + draft.slice(el.selectionStart));
    setMention(null);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(before.length, before.length); });
  };
  const send = async () => {
    const text = draft.trim();
    if (!text) return;
    setDraft(""); setMention(null); stick.current = true;
    try { await api("POST", `/api/groups/${group.id}/messages`, { text }); await refresh(); } catch (e: any) { setDraft(text); onError(e.message); }
  };
  const working = members.filter((b) => b.running);
  let lastTs = 0, lastSpeaker = "";

  return (
    <main className="chat">
      <header>
        <span className="spacer" />
        <button className="title" title="Rename this group" onClick={() => { const name = prompt("Group name", group.name); if (name?.trim()) void api("PATCH", `/api/groups/${group.id}`, { name: name.trim() }).then(refresh).catch((e) => onError(e.message)); }}>
          <span className="stack">{members.slice(0, 4).map((b) => <Avatar key={b.id} bot={b} size={20} />)}</span><span>{group.name}</span>
        </button>
        <span className="spacer right">
          <button className="pill" onClick={() => { if (confirm(`Delete the group "${group.name}" and its conversation? The Bots themselves stay.`)) void api("DELETE", `/api/groups/${group.id}`).then(onDeleted).catch((e) => onError(e.message)); }}>Delete group</button>
        </span>
      </header>
      <div className="transcript" ref={scroller} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        <div className="column">
          {items.length === 0 && (
            <div className="first">
              <span className="stack big">{members.map((b) => <Avatar key={b.id} bot={b} size={44} />)}</span>
              <h2>{group.name}</h2>
              <p className="muted">Write to the group. {members[0]?.name.trim()} answers unless you mention someone with @Name, or @everyone. Approval cards appear in each Bot's own chat.</p>
            </div>
          )}
          {withSteps(items).map((e) => {
            const item = "item" in e ? e.item : e.steps[0];
            const stamp = item.ts - lastTs > 30 * 60_000 ? <div className="stamp" key={"t" + item.id}>{timeLabel(item.ts)}</div> : null;
            lastTs = "item" in e ? item.ts : e.steps[e.steps.length - 1].ts;
            const bot = byId.get(item.bot_id);
            const speaks = item.kind === "assistant" || item.kind === "tool" || item.kind === "thinking";
            const label = speaks && bot && lastSpeaker !== item.bot_id ? <div className="speaker" key={"s" + item.id}><Avatar bot={bot} size={18} />{bot.name.trim()}</div> : null;
            if (speaks || item.kind === "user") lastSpeaker = item.kind === "user" ? "" : item.bot_id;
            return [stamp, label, "item" in e
              ? <ItemView key={item.id} item={item} bot={bot ?? members[0]} onError={onError} openPages={() => {}} actions />
              : <StepGroup key={"steps" + item.id} steps={e.steps} bot={bot ?? members[0]} onError={onError} openPages={() => {}} />];
          })}
          {working.length > 0 && <div className="activity"><span className="stack">{working.map((b) => <span className="bob" key={b.id}><Avatar bot={b} size={20} /></span>)}</span><span>{working.map((b) => b.name.trim()).join(", ")} working</span></div>}
        </div>
      </div>
      <footer>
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
          <div className="composer">
            <textarea ref={input} value={draft} rows={1} placeholder={`Message ${group.name}`}
              onChange={(e) => { setDraft(e.target.value); const m = /(^|\s)@([\w-]*)$/.exec(e.target.value.slice(0, e.target.selectionStart)); setMention(m ? { query: m[2], index: 0 } : null); }}
              onKeyDown={(e) => {
                if (mention && suggestions.length) {
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setMention({ ...mention, index: (mention.index + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length }); return; }
                  if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(suggestions[mention.index]); return; }
                  if (e.key === "Escape") { setMention(null); return; }
                }
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
              }} />
            {group.running && !draft.trim()
              ? <button className="round solid" onClick={() => api("POST", `/api/groups/${group.id}/stop`, {}).catch((e) => onError(e.message))} aria-label="Stop" title="Stop all Bots in this group"><Icon name="stop" /></button>
              : <button className="round solid" disabled={!draft.trim()} onClick={send} aria-label="Send"><Icon name="send" /></button>}
          </div>
        </div>
      </footer>
    </main>
  );
}
