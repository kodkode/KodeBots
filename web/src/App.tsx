import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type Bot, type Detail, type Item, type State } from "./api.ts";
import { Avatar, Icon, Menu, type MenuItem } from "./ui.tsx";
import { Chat } from "./chat.tsx";
import { RightPanel, type PanelTab } from "./panels.tsx";
import { Connectors } from "./connectors.tsx";
import { NewBot, Palette, SettingsDialog } from "./dialogs.tsx";

type ModalName = "new" | "settings" | "connectors" | "palette" | null;

function notify(bot: Bot, body: string) {
  if (!bot.notifications || typeof Notification === "undefined" || Notification.permission !== "granted") return;
  if (document.visibilityState === "visible" && document.hasFocus()) return;
  new Notification(bot.name.trim(), { body, tag: bot.id });
}

export function App() {
  const [state, setState] = useState<State | null>(null);
  const [selected, setSelected] = useState<string | null>(() => localStorage.getItem("botclaw.selected"));
  const [detail, setDetail] = useState<Detail | null>(null);
  const [stream, setStream] = useState({ text: "", thinking: "", activity: "" });
  const [modal, setModal] = useState<ModalName>(null);
  const [panel, setPanel] = useState<PanelTab | null>(null);
  const [tick, setTick] = useState(0);
  const [error, setError] = useState("");
  const [compact, setCompact] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const stateRef = useRef(state);
  stateRef.current = state;

  const loadState = useCallback(async () => {
    const s = await api<State>("GET", "/api/state");
    setState(s);
    setSelected((cur) => (cur && s.bots.some((b) => b.id === cur) ? cur : (s.bots.find((b) => b.is_primary) ?? s.bots[0])?.id ?? null));
  }, []);
  const loadDetail = useCallback(async (id: string) => {
    const d = await api<Detail>("GET", `/api/bots/${id}`);
    if (selectedRef.current === id) setDetail(d);
  }, []);
  const refresh = useCallback(async () => {
    await loadState();
    if (selectedRef.current) await loadDetail(selectedRef.current);
  }, [loadState, loadDetail]);

  useEffect(() => { loadState().catch((e) => setError(e.message)); }, [loadState]);
  useEffect(() => {
    setDetail(null);
    setStream({ text: "", thinking: "", activity: "" });
    if (!selected) return;
    localStorage.setItem("botclaw.selected", selected);
    loadDetail(selected).catch((e) => setError(e.message));
    api("POST", `/api/bots/${selected}/read`, {}).then(loadState).catch(() => {});
  }, [selected, loadDetail, loadState]);

  // Theme follows the setting; "system" defers to the Mac's appearance.
  useEffect(() => {
    const theme = state?.settings.theme ?? "dark";
    const dark = theme === "system" ? matchMedia("(prefers-color-scheme: dark)").matches : theme === "dark";
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [state?.settings.theme]);

  useEffect(() => {
    const es = new EventSource("/api/events");
    let reload: number | undefined;
    const soon = () => { clearTimeout(reload); reload = window.setTimeout(() => loadState().catch(() => {}), 250); };
    es.onmessage = (msg) => {
      const e = JSON.parse(msg.data);
      const mine = e.botId === selectedRef.current;
      const bot = stateRef.current?.bots.find((b) => b.id === e.botId);
      if (e.type === "status") {
        soon();
        if (mine && !e.running) {
          setStream({ text: "", thinking: "", activity: "" });
          loadDetail(e.botId).catch(() => {});
          api("POST", `/api/bots/${e.botId}/read`, {}).catch(() => {});
        }
        if (e.finished && bot) notify(bot, "Finished.");
      } else if (e.type === "activity" && mine) {
        setStream((s) => ({ ...s, activity: e.text }));
      } else if (e.type === "delta" && mine) {
        if (e.kind === "clear") setStream((s) => ({ ...s, text: "", thinking: "" }));
        else setStream((s) => ({ ...s, [e.kind]: s[e.kind as "text" | "thinking"] + e.text }));
      } else if (e.type === "browser" && (mine || e.botId === "*")) {
        setTick((t) => t + 1);
        if (selectedRef.current) loadDetail(selectedRef.current).catch(() => {});
      } else if (e.type === "connectors") {
        soon();
      } else if (e.type === "item") {
        const item: Item = e.item;
        if (mine) {
          setDetail((d) => {
            if (!d) return d;
            const i = d.items.findIndex((x) => x.id === item.id);
            return { ...d, items: i >= 0 ? d.items.map((x) => (x.id === item.id ? item : x)) : [...d.items, item] };
          });
          if (item.kind === "tool" && item.data.status !== "running") {
            setTick((t) => t + 1);
            if (/^page_|^remember|^create_|^save_/.test(item.data.tool)) refresh().catch(() => {});
          }
        }
        if (item.kind === "approval" && item.data.status === "pending") { soon(); if (bot) notify(bot, `Needs your OK to ${item.data.title}.`); }
        else if (item.kind === "approval" || item.kind === "assistant" || item.kind === "handoff") soon();
      }
    };
    return () => { es.close(); clearTimeout(reload); };
  }, [loadDetail, loadState, refresh]);

  // Shortcuts a browser tab lets a page have.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key === "k") { e.preventDefault(); setModal((m) => (m === "palette" ? null : "palette")); }
      else if (e.key === "b") { e.preventDefault(); setCompact((c) => !c); }
      else if (e.key === "i") { e.preventDefault(); document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const groups = useMemo(() => {
    const bots = state?.bots ?? [];
    const visible = bots.filter((b) => !b.hidden);
    const rest = visible.filter((b) => !b.pinned);
    const sections = [...new Set(rest.map((b) => b.section).filter(Boolean))].sort();
    return {
      pinned: visible.filter((b) => b.pinned),
      loose: rest.filter((b) => !b.section).sort((a, b) => b.lastTs - a.lastTs),
      sections: sections.map((name) => ({ name, bots: rest.filter((b) => b.section === name) })),
      hidden: bots.filter((b) => b.hidden),
    };
  }, [state?.bots]);

  if (!state) return <div className="empty">{error || "Loading…"}</div>;
  const bot = state.bots.find((b) => b.id === selected) ?? null;
  const act = (p: Promise<unknown>) => p.then(refresh).catch((e) => setError(e.message));
  const patch = (b: Bot, body: Record<string, unknown>) => act(api("PATCH", `/api/bots/${b.id}`, body));

  const botMenu = (b: Bot, e: React.MouseEvent) => {
    e.preventDefault();
    const sections = [...new Set(state.bots.map((x) => x.section).filter(Boolean))];
    setMenu({
      x: e.clientX, y: e.clientY, items: [
        { label: b.pinned ? "Unpin" : "Pin", onClick: () => patch(b, { pinned: !b.pinned }) },
        ...(!b.is_primary ? [{ label: "Make primary Bot", onClick: () => act(api("POST", `/api/bots/${b.id}/primary`, {})) }] : []),
        { label: "Rename", onClick: () => { const name = prompt("Bot name", b.name.trim()); if (name?.trim()) patch(b, { name: name.trim() }); } },
        { label: "Duplicate", onClick: () => act(api("POST", `/api/bots/${b.id}/duplicate`, {})) },
        "-" as const,
        ...sections.filter((s) => s !== b.section).map((s) => ({ label: `Move to ${s}`, onClick: () => patch(b, { section: s, pinned: false }) })),
        { label: "Move to new section…", onClick: () => { const s = prompt("Section name"); if (s?.trim()) patch(b, { section: s.trim().slice(0, 40), pinned: false }); } },
        ...(b.section ? [{ label: `Remove from ${b.section}`, onClick: () => patch(b, { section: "" }) }] : []),
        "-" as const,
        { label: b.hidden ? "Show in sidebar" : "Hide from sidebar", onClick: () => patch(b, { hidden: !b.hidden }) },
        { label: "Delete Bot…", danger: true, onClick: () => { if (confirm(`Delete ${b.name.trim()}, its conversation, memory, routines and Pages? Files in the workspace stay.`)) act(api("DELETE", `/api/bots/${b.id}`)); } },
      ],
    });
  };

  const status = (b: Bot) =>
    b.attention ? <span className="badge" title="Needs your OK">!</span>
      : b.running ? <span className="dot working" title="Working" />
        : b.unread && b.id !== selected ? <span className="dot unread" title="Unread" /> : null;
  const row = (b: Bot) => (
    <button key={b.id} className={"bot-row" + (b.id === selected ? " active" : "")} onClick={() => setSelected(b.id)} onContextMenu={(e) => botMenu(b, e)} title={compact ? b.name : undefined}>
      <Avatar bot={b} size={34} />
      <span className="bot-text">
        <span className="bot-name">{b.name.trim()}{b.is_primary ? <span className="star" title="Primary Bot"><Icon name="star" size={11} /></span> : null}</span>
        <span className="bot-preview">{b.running ? "Working…" : b.preview || "No messages yet"}</span>
      </span>
      {status(b)}
    </button>
  );

  return (
    <div className={"app" + (panel && bot ? " with-panel" : "") + (compact ? " compact" : "")} style={{ ["--bot" as any]: bot?.color ?? "#8a8f98" }} data-accent={state.settings.accent}>
      <aside className="sidebar">
        <div className="side-top">
          <span className="brand">BotClaw</span>
          <button className="round" onClick={() => setModal("palette")} aria-label="Search" title="Search (⌘K)"><Icon name="search" /></button>
          <button className="round" onClick={() => setModal("new")} aria-label="New Bot" title="New Bot"><Icon name="plus" /></button>
        </div>
        <nav>
          {groups.pinned.length > 0 && (
            <div className="tiles">
              {groups.pinned.map((b) => (
                <button key={b.id} className={"tile" + (b.id === selected ? " active" : "")} onClick={() => setSelected(b.id)} onContextMenu={(e) => botMenu(b, e)}>
                  <span className="tile-avatar"><Avatar bot={b} size={compact ? 34 : 52} />{status(b)}</span>
                  <span className="tile-name">{b.name.trim()}</span>
                </button>
              ))}
            </div>
          )}
          {groups.loose.map(row)}
          {groups.sections.map((s) => (
            <div key={s.name} className="section">
              <div className="section-name">{s.name}</div>
              {s.bots.map(row)}
            </div>
          ))}
          {state.bots.length === 0 && <p className="muted small pad">No Bots yet.</p>}
          {groups.hidden.length > 0 && (
            <div className="section">
              <button className="section-name as-button" onClick={() => setShowHidden((v) => !v)}>Hidden Bots ({groups.hidden.length})</button>
              {showHidden && groups.hidden.map(row)}
            </div>
          )}
        </nav>
        <div className="side-bottom">
          <button className="side-link" onClick={() => setModal("connectors")}><Icon name="plug" /><span>Connect apps</span>{state.connectors.length > 0 && <span className="count">{state.connectors.length}</span>}</button>
          <button className="side-link" onClick={() => setModal("settings")}><Icon name="gear" /><span>Settings</span></button>
        </div>
      </aside>

      {bot && detail ? (
        <Chat key={bot.id} bot={bot} detail={detail} state={state} stream={stream} panel={panel} setPanel={setPanel} onError={setError} refresh={refresh} />
      ) : (
        <main className="empty">
          {state.bots.length === 0 ? (
            <div className="welcome">
              <h1>Meet your first Bot</h1>
              <p>A Bot has a name, one job, a model you choose, and its own computer on this Mac to do the work with.</p>
              <button className="primary" onClick={() => setModal("new")}>Create a Bot</button>
            </div>
          ) : "Loading…"}
        </main>
      )}

      {bot && detail && panel && (
        <RightPanel tab={panel} setTab={setPanel} bot={bot} detail={detail} state={state} tick={tick} refresh={refresh} onError={setError} />
      )}

      {modal === "new" && <NewBot state={state} onClose={() => setModal(null)} onCreated={async (id) => { await loadState(); setSelected(id); setModal(null); }} />}
      {modal === "connectors" && <Connectors state={state} refresh={refresh} close={() => setModal(null)} />}
      {modal === "settings" && <SettingsDialog state={state} refresh={refresh} onClose={() => setModal(null)} onError={setError} openBot={(id) => { setSelected(id); setModal(null); }} />}
      {modal === "palette" && <Palette state={state} onClose={() => setModal(null)} onPick={(id) => { setSelected(id); setModal(null); }} onAction={(m) => setModal(m)} />}
      {menu && <Menu {...menu} onClose={() => setMenu(null)} />}
      {error && <div className="toast" role="alert" onClick={() => setError("")}>{error}</div>}
    </div>
  );
}
