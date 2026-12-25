import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, door, localLook, untilLoaded, type Bot, type Detail, type Item, type State } from "./api.ts";
import { Avatar, Icon, Loading, Menu, inky, onColor, type MenuItem } from "./ui.tsx";
import { AskBox, askText, sure } from "./ask-box.tsx";
import { stopReading } from "./speech.ts";
import { Chat, ask, setLiveApps } from "./chat.tsx";
import { RightPanel, type PanelTab } from "./panels.tsx";
import { Connectors } from "./connectors.tsx";
import { NewBot, Palette, PrimaryIntro, SettingsDialog, Shortcuts, applySpellcheck, type Found } from "./dialogs.tsx";
import { Today } from "./today.tsx";
import { GroupView, NewGroup } from "./group.tsx";
import { stream } from "./stream.ts";

type ModalName = "new" | "new-primary" | "new-group" | "settings" | "keys" | "connectors" | "palette" | "primary" | "shortcuts" | null;
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);

// Sidebar time, as the reference shows it: a clock time today, then "Yesterday", then a short date.
function shortTime(ts: number) {
  if (!ts) return "";
  const d = new Date(ts), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const y = new Date(now); y.setDate(now.getDate() - 1);
  return d.toDateString() === y.toDateString() ? "Yesterday" : `${d.getMonth() + 1}/${d.getDate()}`;
}

function notify(bot: Bot, body: string) {
  if (!bot.notifications || typeof Notification === "undefined" || Notification.permission !== "granted") return;
  if (document.visibilityState === "visible" && document.hasFocus()) return;
  new Notification(bot.name.trim(), { body, tag: bot.id });
}

const PAGE = 300;
// Earlier messages arrive in smaller parts than a chat opens with.
const EARLIER = 100;
const sameItem = (a: Item, b: Item) => a.ts === b.ts && a.kind === b.kind && JSON.stringify(a.data) === JSON.stringify(b.data);
/** A message no Bot has read: it is waiting its turn, or was stopped before it. It can move or go. */
const unread = (i: Item) => i.kind === "user" && !!(i.data.waiting || i.data.unsent);
/** Puts an item that arrived live in its place: a new one at the end, a changed one where it is. One with a new time
 *  (a message whose turn came) moves to the end. */
function placed(items: Item[], item: Item): Item[] {
  const at = items.findIndex((x) => x.id === item.id);
  if (at >= 0 && items[at].ts === item.ts) return items.map((x) => (x.id === item.id ? item : x));
  return [...(at >= 0 ? items.filter((x) => x.id !== item.id) : items), item];
}
/** A freshly fetched chat laid over the one on screen: unchanged messages stay the very same objects (so they are
 *  not drawn again), earlier messages already paged in stay, and so does anything newer that arrived meanwhile. */
function mergeDetail(prev: Detail | null, next: Detail): Detail {
  if (!prev || prev.bot.id !== next.bot.id || !next.items.length) return next;
  const old = new Map(prev.items.map((i) => [i.id, i]));
  const ids = new Set(next.items.map((i) => i.id));
  const items = next.items.map((i) => { const o = old.get(i.id); return o && sameItem(o, i) ? o : i; });
  const at = prev.items.findIndex((i) => i.id === items[0].id);
  const earlier = (at >= 0 ? prev.items.slice(0, at) : prev.items.filter((i) => i.ts < items[0].ts)).filter((i) => !ids.has(i.id) && !unread(i));
  const lastTs = items[items.length - 1].ts;
  const newer = prev.items.filter((i) => !ids.has(i.id) && i.ts > lastTs && !unread(i));
  return { ...next, items: [...earlier, ...items, ...newer], more: earlier.length ? prev.more : next.more };
}

const FIRST_FACES = [["circle", "#1285ff"], ["cloud", "#8b5cf6"], ["splat", "#ff2d92"]].map(([shape, color], i) => ({ id: `first-${i}`, name: "", shape, color, avatar: 0 }));

export function App() {
  const [state, setState] = useState<State | null>(null);
  const [selected, setSelected] = useState<string | null>(() => localStorage.getItem("botclaw.selected"));
  const [detail, setDetail] = useState<Detail | null>(null);
  // A group chat can be open instead of a Bot. Opening one closes the other.
  const [groupId, setGroupIdRaw] = useState<string | null>(null);
  // The Today screen replaces the chat in the middle. Opening a Bot or a group leaves it; the app reopens on it
  // if that is where you were.
  const [today, setTodayRaw] = useState(() => localStorage.getItem("botclaw.view") === "today");
  const setToday = (on: boolean) => { setTodayRaw(on); localStorage.setItem("botclaw.view", on ? "today" : ""); };
  const setGroupId = (id: string | null) => { if (id) setToday(false); setGroupIdRaw(id); };
  const [todayTick, setTodayTick] = useState(0);
  // After a search or a tap on Today: the message to scroll to, and the Page to open in the panel.
  const [focus, setFocus] = useState<string | null>(null);
  const [pageTarget, setPageTarget] = useState<string | null>(null);
  const [groupItems, setGroupItems] = useState<Item[]>([]);
  const groupRef = useRef(groupId);
  groupRef.current = groupId;
  const todayRef = useRef(today);
  todayRef.current = today;
  const loadGroup = useCallback(async (id: string) => {
    const g = await api("GET", `/api/groups/${id}`);
    if (groupRef.current === id) setGroupItems(g.items);
  }, []);
  useEffect(() => {
    setGroupItems([]);
    if (!groupId) return;
    // Gone: back to the Bots. Nothing answered: it stays open and is asked for again.
    return untilLoaded(() => loadGroup(groupId), (e) => { if (e.status === 404) setGroupId(null); else setError(e.message); });
  }, [groupId, loadGroup]); // eslint-disable-line
  const [modal, setModal] = useState<ModalName>(null);
  const [appToAdd, setAppToAdd] = useState<string | null>(null); // Connect apps opened for this one, from "@" in a chat
  const [panel, setPanel] = useState<PanelTab | null>(null);
  // "Open" on a chat step that wrote a Page: that Page, beside the chat.
  const openPageHere = useCallback((pageId: string) => { setPageTarget(pageId); setPanel("pages"); }, []);
  const [tick, setTick] = useState(0);
  // What went wrong and what you should know, newest last. Each stays until you close it; a notice leaves by itself.
  const [notes, setNotes] = useState<{ id: number; text: string; error: boolean }[]>([]);
  const noteId = useRef(0);
  const addNote = useCallback((text: string, error: boolean) => {
    if (!text) return;
    const id = ++noteId.current;
    setNotes((cur) => [...cur.filter((n) => n.text !== text), { id, text, error }].slice(-5));
    if (!error) setTimeout(() => setNotes((cur) => cur.filter((n) => n.id !== id)), 15_000);
  }, []);
  const setError = useCallback((m: string) => addNote(m, true), [addNote]);
  const setNotice = useCallback((m: string) => addNote(m, false), [addNote]);
  const error = notes.find((n) => n.error)?.text ?? "";
  const [offline, setOffline] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  // A Bot being dragged in the sidebar, and the part of the list it is over (see `drag` below).
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  // Chats you have been in, for Back and Forward, and the one before this for Ctrl+Tab.
  const trail = useRef<{ list: string[]; at: number; moving: boolean }>({ list: [], at: -1, moving: false });
  const actions = useRef<{ go: (key: string) => void; order: () => string[]; here: () => string; prompt: (id: string | null, text: string) => void; files: (list: File[]) => void; limited: boolean } | null>(null);
  const [compact, setCompact] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const stateRef = useRef(state);
  stateRef.current = state;
  const detailRef = useRef(detail);
  detailRef.current = detail;

  const loadState = useCallback(async () => {
    const s = await api<State>("GET", "/api/state");
    door.limited = !!s.limited;
    if (s.limited) s.settings = { ...s.settings, ...localLook() };
    setState(s);
    setSelected((cur) => (cur && s.bots.some((b) => b.id === cur) ? cur : (s.bots.find((b) => b.is_primary) ?? s.bots[0])?.id ?? null));
  }, []);
  // A chat opens on its newest part; earlier messages are fetched as you scroll up to them (or all at once, to
  // jump to a search result). What is already on screen is kept as it is, so a refresh redraws only what changed.
  const loadDetail = useCallback(async (id: string, all = false) => {
    const d = await api<Detail>("GET", `/api/bots/${id}${all ? "" : `?limit=${PAGE}`}`);
    if (selectedRef.current === id) setDetail((prev) => mergeDetail(prev, d));
  }, []);
  const loadingEarlier = useRef(false);
  // Answers true when earlier messages are on their way to the screen. They are drawn as a transition: reading
  // their Markdown is the slow part (about 2 ms a message), and this way it is done in slices between frames
  // instead of holding one frame back, so scrolling does not catch.
  const loadEarlier = useCallback(async () => {
    const d = detailRef.current, first = d?.items[0];
    if (!d || !first || !d.more || loadingEarlier.current) return false;
    loadingEarlier.current = true;
    try {
      const older = await api<Detail>("GET", `/api/bots/${d.bot.id}?limit=${EARLIER}&before=${first.ts}&beforeId=${encodeURIComponent(first.id)}`);
      const now = detailRef.current;
      if (!now || now.bot.id !== d.bot.id || now.items[0]?.id !== first.id || !older.items.length) return false;
      startTransition(() => setDetail((cur) => (cur && cur.bot.id === d.bot.id && cur.items[0]?.id === first.id ? { ...cur, items: [...older.items, ...cur.items], more: older.more } : cur)));
      return true;
    } finally { loadingEarlier.current = false; }
  }, []);
  const refresh = useCallback(async () => {
    await loadState();
    if (selectedRef.current) await loadDetail(selectedRef.current);
  }, [loadState, loadDetail]);

  useEffect(() => { applySpellcheck(); loadState().catch((e) => setError(e.message)); }, [loadState]); // eslint-disable-line
  useEffect(() => {
    setDetail(null);
    stream.reset();
    if (!selected) return;
    localStorage.setItem("botclaw.selected", selected);
    return untilLoaded(() => loadDetail(selected), (e) => setError(e.message));
  }, [selected, loadDetail, loadState]);

  // A chat counts as read when it is really in front of you: on screen (not behind Today or a group), in a window that
  // is showing and has the focus. `opened` is you going to it, which also ends "Mark as unread"; otherwise that holds.
  const markSeen = useCallback((opened = false) => {
    if (todayRef.current || document.visibilityState !== "visible" || !document.hasFocus()) return;
    const group = groupRef.current, bot = selectedRef.current, s = stateRef.current;
    if (!group && !bot) return;
    const at = group ? s?.groups.find((g) => g.id === group)?.read_at : s?.bots.find((b) => b.id === bot)?.read_at;
    if (!opened && (at ?? 0) < 0) return;
    api("POST", group ? `/api/groups/${group}/read` : `/api/bots/${bot}/read`, {}).then(loadState).catch(() => {});
  }, [loadState]);
  useEffect(() => { if (selected || groupId) markSeen(true); }, [selected, groupId, today, markSeen]);
  useEffect(() => {
    const back = () => {
      const s = stateRef.current, group = groupRef.current;
      if (group ? s?.groups.find((g) => g.id === group)?.unread : s?.bots.find((b) => b.id === selectedRef.current)?.unread) markSeen();
    };
    addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => { removeEventListener("focus", back); document.removeEventListener("visibilitychange", back); };
  }, [markSeen]);

  // While you are here, with this window in front and recently touched, say so every little while: the Mac
  // then leaves your phone quiet about things you are watching happen (see server/push.ts).
  useEffect(() => {
    let touched = Date.now();
    const touch = () => { touched = Date.now(); };
    // From another Mac this window is not "at the Mac", so it says nothing (and the door would refuse it).
    const say = (here: boolean) => { if (!door.limited) api("PUT", "/api/presence", { here }).catch(() => {}); };
    const check = () => { if (document.visibilityState === "visible" && document.hasFocus() && Date.now() - touched < 60_000) say(true); };
    const left = () => say(false);
    const moves = ["pointermove", "pointerdown", "keydown", "wheel"];
    moves.forEach((n) => addEventListener(n, touch, { passive: true }));
    addEventListener("blur", left);
    addEventListener("focus", check);
    check();
    const timer = setInterval(check, 20_000);
    return () => { clearInterval(timer); moves.forEach((n) => removeEventListener(n, touch)); removeEventListener("blur", left); removeEventListener("focus", check); };
  }, []);

  // Theme follows the setting; "system" defers to the Mac's appearance.
  // It is followed as it changes: a Mac that turns dark in the evening takes the open window with it.
  useEffect(() => {
    if (!state) return;
    const theme = state.settings.theme ?? "dark", mac = matchMedia("(prefers-color-scheme: dark)");
    const paint = () => { document.documentElement.dataset.theme = (theme === "system" ? mac.matches : theme === "dark") ? "dark" : "light"; };
    paint();
    try { localStorage.setItem("botclaw.theme", theme); } catch { /* the next start begins in the Mac's own appearance */ } // read in index.html
    if (theme !== "system") return;
    mac.addEventListener("change", paint);
    return () => mac.removeEventListener("change", paint);
  }, [state?.settings.theme]); // eslint-disable-line
  // A file dropped beside a chat must not replace the app with that file.
  useEffect(() => {
    const keep = (e: DragEvent) => { if (e.dataTransfer?.types.includes("Files") && !e.defaultPrevented) { e.preventDefault(); e.dataTransfer.dropEffect = "none"; } };
    window.addEventListener("dragover", keep); window.addEventListener("drop", keep);
    return () => { window.removeEventListener("dragover", keep); window.removeEventListener("drop", keep); };
  }, []);
  // Reading aloud stops when you leave the chat it belongs to.
  useEffect(() => () => stopReading(), [selected, groupId, today]);

  useEffect(() => {
    let es: EventSource, dropped = false, heard = Date.now();
    let reload: number | undefined, again: number | undefined, tell: number | undefined;
    const soon = () => { clearTimeout(reload); reload = window.setTimeout(() => loadState().catch(() => {}), 250); };
    // Nothing is sent twice, so what happened while the stream was down (a restart, a lost connection) is fetched.
    const catchUp = () => {
      stream.reset();
      loadState().catch(() => {});
      if (selectedRef.current) loadDetail(selectedRef.current).catch(() => {});
      if (groupRef.current) loadGroup(groupRef.current).catch(() => {});
      setTodayTick((t) => t + 1); setTick((t) => t + 1);
    };
    // A connection can also die without a word while this Mac sleeps: coming back after a quiet while looks again.
    const back = () => { if (document.visibilityState === "visible" && Date.now() - heard > 60_000) { heard = Date.now(); catchUp(); } };
    const onMessage = (msg: MessageEvent) => {
      heard = Date.now();
      const e = JSON.parse(msg.data);
      const mine = e.botId === selectedRef.current;
      const bot = stateRef.current?.bots.find((b) => b.id === e.botId);
      if (e.type === "status" || e.type === "item" || e.type === "spending") setTodayTick((t) => t + 1);
      if (e.type === "status") {
        soon();
        if (mine && !e.running) {
          stream.reset();
          loadDetail(e.botId).catch(() => {});
          if (!groupRef.current) markSeen();
        }
        if (e.finished && bot) notify(bot, e.groupId ? "Replied in a group chat." : "Finished.");
      } else if (e.type === "activity" && mine) {
        stream.activity(e.text);
      } else if (e.type === "delta" && mine) {
        if (e.kind === "clear") stream.clearText();
        else stream.add(e.kind, e.text);
      } else if (e.type === "browser" && (mine || e.botId === "*")) {
        setTick((t) => t + 1);
        if (selectedRef.current) loadDetail(selectedRef.current).catch(() => {});
      } else if (e.type === "connectors" || e.type === "read") {
        soon();
      } else if (e.type === "setup") { // a Bot, group, routine, Page or setting was changed, here or in another app
        soon(); setTodayTick((t) => t + 1);
        if (selectedRef.current) loadDetail(selectedRef.current).catch(() => {});
      } else if (e.type === "spending") {
        setNotice(e.kind === "near" ? "Today's spending has reached 80% of your daily cap. See Settings → Usage." : "Today's spending cap is reached: routines and other unattended work stop until tomorrow.");
        if (typeof Notification !== "undefined" && Notification.permission === "granted" && !(document.visibilityState === "visible" && document.hasFocus())) {
          new Notification("KodeBots", { body: e.kind === "near" ? "Today's spending has reached 80% of your daily cap." : "Today's spending cap is reached.", tag: "spending" });
        }
      } else if (e.type === "item" && e.item.group_id) {
        const item: Item = e.item;
        if (item.group_id === groupRef.current) {
          setGroupItems((cur) => placed(cur, item));
          if (item.kind === "assistant") markSeen();
        }
        if (item.kind === "assistant" || item.kind === "user") soon();
      } else if (e.type === "removed") {
        if (mine) setDetail((d) => d && { ...d, items: d.items.filter((x) => x.id !== e.id) });
      } else if (e.type === "item") {
        const item: Item = e.item;
        if (mine) {
          setDetail((d) => d && { ...d, items: placed(d.items, item) });
          if (item.kind === "tool" && item.data.status !== "running") {
            setTick((t) => t + 1);
            if (/^page_|^remember|^forget|^create_|^save_/.test(item.data.tool)) refresh().catch(() => {});
          }
        }
        if (item.kind === "approval" && item.data.status === "pending") { soon(); if (bot) notify(bot, `Needs your OK to ${item.data.title}.`); }
        else if (item.kind === "approval" || item.kind === "assistant" || item.kind === "handoff") soon();
      }
    };
    const connect = () => {
      es = new EventSource("/api/events");
      es.onmessage = onMessage;
      es.onopen = () => { clearTimeout(tell); tell = undefined; setOffline(false); if (dropped) catchUp(); dropped = false; };
      // The browser tries again by itself, unless it was refused outright: then it gives up, and this does not.
      // A drop of a moment is not worth a word; one that lasts is said at the top of the window until it is over.
      es.onerror = () => { dropped = true; tell ??= window.setTimeout(() => setOffline(true), 2500); if (es.readyState === EventSource.CLOSED) { clearTimeout(again); again = window.setTimeout(connect, 3000); } };
    };
    connect();
    addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => { es.close(); clearTimeout(reload); clearTimeout(again); clearTimeout(tell); removeEventListener("focus", back); document.removeEventListener("visibilitychange", back); };
  }, [loadDetail, loadState, loadGroup, refresh, markSeen]);

  // Offer a primary Bot once, when there are Bots and none has the role.
  const needsPrimary = !!state && state.bots.length > 0 && !state.bots.some((b) => b.is_primary);
  useEffect(() => {
    if (needsPrimary && !localStorage.getItem("botclaw.primaryIntro")) setModal((m) => m ?? "primary");
  }, [needsPrimary]);

  // Keyboard shortcuts, the same set as Grok Bot. A browser tab keeps some for itself (⌘N, ⌘L, ⌘1–9); the Mac
  // app has them all. ⌘D (dictate) lives with the message box.
  // A connected app's card in a chat reads the apps as they are now, and its button opens Connect apps.
  useEffect(() => { if (state) setLiveApps(state.connectors, detail ? { id: detail.bot.id, connectorIds: detail.connectorIds } : undefined); }, [state?.connectors, detail?.bot.id, detail?.connectorIds]);
  useEffect(() => {
    const open = (e: Event) => { if (!door.limited) { setAppToAdd((e as CustomEvent).detail ?? null); setModal("connectors"); } };
    const keys = () => { if (!door.limited) setModal("keys"); };
    window.addEventListener("botclaw-apps", open); window.addEventListener("botclaw-keys", keys);
    return () => { window.removeEventListener("botclaw-apps", open); window.removeEventListener("botclaw-keys", keys); };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const a = actions.current;
      if (!a) return;
      const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey, k = e.key.toLowerCase();
      const done = () => e.preventDefault();
      if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === "Tab") { done(); const t = trail.current; const prev = t.list[t.at - 1] ?? t.list[t.at + 1]; if (prev) a.go(prev); return; }
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        const order = a.order(), i = order.indexOf(a.here());
        if (!order.length) return;
        done(); a.go(order[(i < 0 ? 0 : i + (e.key === "ArrowUp" ? -1 : 1) + order.length) % order.length]); return;
      }
      if (!mod || e.altKey) return;
      if (e.shiftKey) {
        if (k === "f") { done(); setModal("palette"); }
        else if (k === "n") { done(); setModal("new-group"); }
        else if (k === "m" && !a.limited) { done(); setModal("connectors"); }
        else if (k === "," || k === "<") { done(); setPanel("details"); }
        else if (k === "i") { done(); setPanel((p) => (p ? null : "details")); }
        return;
      }
      if (k === "k") { done(); setModal((m) => (m === "palette" ? null : "palette")); }
      else if (k === "b") { done(); setCompact((c) => !c); }
      else if (k === "i") { done(); document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus(); }
      else if (k === "n") { done(); setModal("new"); }
      else if (k === "/") { done(); setModal((m) => (m === "shortcuts" ? null : "shortcuts")); }
      else if (k === ",") { done(); setModal("settings"); }
      else if (k === "f") { done(); ask.find(); }
      else if (k === "l") { const picked = String(getSelection() ?? "").trim(); if (picked) { done(); ask.prefill(picked.slice(0, 4000), { quote: true }); } }
      else if (k === "[" || k === "]") {
        const t = trail.current, to = t.list[t.at + (k === "[" ? -1 : 1)];
        if (to) { done(); t.at += k === "[" ? -1 : 1; t.moving = true; a.go(to); }
      } else if (/^[1-9]$/.test(k)) { const to = a.order()[Number(k) - 1]; if (to) { done(); a.go(to); } }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // The Mac app hands a kodebots://app/v1/prompt link to this; a web address can carry one as #/prompt?id=…&text=….
  useEffect(() => {
    (window as any).kodebotsPrompt = (id: string | null, text: string) => actions.current?.prompt(id || null, String(text ?? ""));
    return () => { delete (window as any).kodebotsPrompt; };
  }, []);
  const heldFiles = useRef<File[] | null>(null);
  // The Mac app hands over files opened with it (Open With, or dropped on its Dock icon): they are attached to the
  // message being written in the chat on screen, or in the primary Bot's when no chat is open. Nothing is sent.
  useEffect(() => {
    (window as any).kodebotsFiles = (list: { name: string; type?: string; data: string }[]) => {
      const files = (Array.isArray(list) ? list : []).slice(0, 10).map((f) => {
        const raw = atob(String(f.data ?? "")), bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        return new File([bytes], String(f.name || "file").slice(0, 200), { type: String(f.type ?? "") });
      });
      // Handed over before the Bots are known (the app was opened with a file): kept until they are.
      if (files.length) { if (actions.current) actions.current.files(files); else heldFiles.current = files; }
    };
    return () => { delete (window as any).kodebotsFiles; };
  }, []);
  const here = today ? "today" : groupId ? `g:${groupId}` : selected ? `b:${selected}` : "";
  useEffect(() => {
    const t = trail.current;
    if (!here) return;
    if (t.moving) { t.moving = false; return; }
    if (t.list[t.at] === here) return;
    t.list = [...t.list.slice(0, t.at + 1), here].slice(-50);
    t.at = t.list.length - 1;
  }, [here]);
  const ready = !!state;
  useEffect(() => {
    const files = heldFiles.current;
    if (ready && files) { heldFiles.current = null; actions.current?.files(files); }
  }, [ready]);
  useEffect(() => {
    const m = /^#\/prompt\?(.*)$/.exec(location.hash);
    if (!ready || !m) return;
    const q = new URLSearchParams(m[1]);
    history.replaceState(null, "", location.pathname + location.search);
    actions.current?.prompt(q.get("id"), q.get("text") ?? "");
  }, [ready]);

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

  if (!state) return error
    ? <div className="empty"><div className="welcome"><h1>KodeBots is not answering</h1><p>{error}</p><button className="primary" onClick={() => location.reload()}>Try again</button></div></div>
    : <div className="app starting"><aside className="sidebar"><Loading rows={6} /></aside><main className="chat"><Loading chat rows={4} /></main></div>;
  const keyed = state.providers.some((p) => p.hasKey);
  const group = today ? null : state.groups.find((g) => g.id === groupId) ?? null;
  const bot = group || today ? null : state.bots.find((b) => b.id === selected) ?? null;
  const openBot = (id: string, itemId?: string) => {
    setGroupId(null); setToday(false); setSelected(id); setFocus(itemId ?? null);
    // A found message may be further back than the part of the chat that is loaded.
    if (itemId && !(detail?.bot.id === id && detail.items.some((i) => i.id === itemId))) { selectedRef.current = id; loadDetail(id, true).catch(() => {}); }
  };
  const openPage = (botId: string, pageId: string) => { openBot(botId); setPageTarget(pageId); setPanel("pages"); };
  const onFound = (f: Found) => {
    setModal(null);
    if (f.kind === "page") openPage(f.botId, f.pageId);
    else if (f.kind === "routine") { openBot(f.botId); setPanel("details"); }
    else if (f.groupId) { setGroupId(f.groupId); setFocus(f.itemId); }
    else openBot(f.botId, f.itemId);
  };
  const go = (key: string) => {
    if (key === "today") { setGroupId(null); setToday(true); }
    else if (key.startsWith("g:")) { if (state.groups.some((g) => g.id === key.slice(2))) setGroupId(key.slice(2)); }
    else if (state.bots.some((b) => b.id === key.slice(2))) openBot(key.slice(2));
  };
  // A message handed to the app from outside (a link, Siri): it goes into that Bot's message box, or the primary
  // Bot's, only if the box is empty, and is never sent by itself.
  const promptBot = (id: string | null, text: string) => {
    const target = state.bots.find((b) => b.id === id) ?? state.bots.find((b) => b.is_primary) ?? state.bots[0];
    text = text.slice(0, 1000);
    if (!target || !text.trim()) return;
    const key = `draft.${target.id}`;
    if (!(sessionStorage.getItem(key) ?? "").trim()) sessionStorage.setItem(key, text);
    setModal(null); openBot(target.id);
    setTimeout(() => ask.prefill(text, { chat: target.id }), 80);
  };
  const attachFiles = (files: File[]) => {
    setModal(null);
    if (groupId || (selected && !today && state.bots.some((b) => b.id === selected))) return ask.attach(files);
    const target = state.bots.find((b) => b.is_primary) ?? state.bots[0];
    if (!target) return;
    openBot(target.id);
    setTimeout(() => ask.attach(files, target.id), 120);
  };
  actions.current = {
    go, here: () => here, prompt: promptBot, files: attachFiles, limited: !!state.limited,
    order: () => [...groups.pinned.map((b) => `b:${b.id}`), ...state.groups.map((g) => `g:${g.id}`), ...groups.loose.map((b) => `b:${b.id}`), ...groups.sections.flatMap((x) => x.bots.map((b) => `b:${b.id}`))],
  };
  const waitingCount = state.bots.filter((b) => b.attention).length;
  const asks = (g: { memberIds: string[] }) => state.bots.some((b) => b.running && b.attention && g.memberIds.includes(b.id));
  const act = (p: Promise<unknown>) => p.then(refresh).catch((e) => setError(e.message));
  const patch = (b: Bot, body: Record<string, unknown>) => act(api("PATCH", `/api/bots/${b.id}`, body));

  const botMenu = (b: Bot, e: React.MouseEvent) => {
    e.preventDefault();
    const sections = [...new Set(state.bots.map((x) => x.section).filter(Boolean))];
    setMenu({
      x: e.clientX, y: e.clientY, items: [
        { label: b.unread ? "Mark as read" : "Mark as unread", onClick: () => act(api("POST", `/api/bots/${b.id}/${b.unread ? "read" : "unread"}`, {})) },
        { label: b.pinned ? "Unpin" : "Pin", onClick: () => patch(b, { pinned: !b.pinned }) },
        b.is_primary ? { label: "Replace with different Bot…", onClick: () => setModal("primary") } : { label: "Make primary Bot", onClick: () => act(api("POST", `/api/bots/${b.id}/primary`, {})) },
        { label: "Rename Bot", onClick: () => setRenaming(b.id) },
        { label: "Duplicate", onClick: () => act(api("POST", `/api/bots/${b.id}/duplicate`, {})) },
        "-" as const,
        ...sections.filter((s) => s !== b.section).map((s) => ({ label: `Move to ${s}`, onClick: () => patch(b, { section: s, pinned: false }) })),
        { label: "Move to new section…", onClick: () => void askText("New section", { placeholder: "Work, Home, Clients…", yes: "Move here" }).then((s) => { if (s?.trim()) patch(b, { section: s.trim().slice(0, 40), pinned: false }); }) },
        ...(b.section ? [{ label: `Remove from ${b.section}`, onClick: () => patch(b, { section: "" }) }] : []),
        "-" as const,
        { label: b.hidden ? "Show in sidebar" : "Hide from sidebar", onClick: () => patch(b, { hidden: !b.hidden }) },
        { label: "Delete Bot…", danger: true, onClick: () => void sure(`Delete ${b.name.trim()}?`, { text: "Its conversation, memory, routines and Pages go with it. Files in the workspace stay.", yes: "Delete Bot", danger: true }).then((ok) => { if (ok) act(api("DELETE", `/api/bots/${b.id}`)); }) },
      ],
    });
  };

  const groupMenu = (g: State["groups"][number], e: React.MouseEvent) => {
    e.preventDefault();
    setMenu({
      x: e.clientX, y: e.clientY, items: [
        { label: g.unread ? "Mark as read" : "Mark as unread", onClick: () => act(api("POST", `/api/groups/${g.id}/${g.unread ? "read" : "unread"}`, {})) },
        { label: "Rename chat", onClick: () => void askText("Rename this chat", { value: g.name, yes: "Rename" }).then((name) => { if (name?.trim() && name.trim() !== g.name) act(api("PATCH", `/api/groups/${g.id}`, { name: name.trim().slice(0, 60) })); }) },
        { label: "Members…", onClick: () => { setGroupId(g.id); setTimeout(() => ask.members(), 150); } },
        "-" as const,
        { label: "Delete chat…", danger: true, onClick: () => void sure(`Delete “${g.name}”?`, { text: "The group and its conversation go. The Bots themselves stay.", yes: "Delete", danger: true }).then((ok) => { if (!ok) return; if (groupRef.current === g.id) setGroupId(null); act(api("DELETE", `/api/groups/${g.id}`)); }) },
      ],
    });
  };

  // Drag a Bot to pin it, move it to a section, or hide it: the same as its menu, which stays for the keyboard. The
  // parts of the list say which they are in `data-zone`; some show only while
  // something is dragged: Pin and Hide stay in sight at the ends, however long the list is.
  const zoneOf = (b: Bot) => (b.hidden ? "hidden" : b.pinned ? "pinned" : b.section ? `s:${b.section}` : "loose");
  const dragged = state.bots.find((b) => b.id === dragging) ?? null;
  const zoneAt = (e: React.DragEvent) => {
    const zone = dragged && (e.target as Element).closest<HTMLElement>("[data-zone]")?.dataset.zone;
    return zone && zone !== zoneOf(dragged) ? zone : null;
  };
  const drag = {
    onDragStart: (e: React.DragEvent) => {
      const id = (e.target as Element).closest?.<HTMLElement>("[data-bot]")?.dataset.bot;
      if (!id) return;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("application/x-kodebots-bot", id);
      setTimeout(() => setDragging(id), 0); // the list may change only once the drag has begun, or the browser ends it
    },
    onDragEnter: (e: React.DragEvent) => setOver(zoneAt(e)),
    onDragOver: (e: React.DragEvent) => { const zone = zoneAt(e); if (zone) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; } if (zone !== over) setOver(zone); },
    onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); },
    onDragEnd: () => { setDragging(null); setOver(null); },
    onDrop: (e: React.DragEvent) => {
      const zone = zoneAt(e);
      if (zone && dragged) {
        e.preventDefault();
        patch(dragged, zone === "hidden" ? { hidden: true } : zone === "pinned" ? { pinned: true, hidden: false }
          : { pinned: false, hidden: false, section: zone === "loose" ? "" : zone.slice(2) });
      }
      setDragging(null); setOver(null);
    },
  };
  const zone = (name: string) => ({ "data-zone": name, "data-over": over === name || undefined });
  const emptyZone = (name: string, words: string) => dragged && zoneOf(dragged) !== name && <div className={"drop-here " + name} {...zone(name)}>{words}</div>;

  // The dot shows on a chat you are not in, and on the open one when you marked it unread yourself.
  const mark = (b: Bot) =>
    b.attention ? <span className="badge" title="Needs your OK">!</span>
      : b.unread && (b.id !== selected || !!group || today || (b.read_at ?? 0) < 0) ? <span className="dot unread" title="Unread" /> : null;
  const face = (b: Bot, size: number) => (
    <span className={"face" + (b.running ? " busy" : "")}><Avatar bot={b} size={size} />{b.running && <span className="dot working" title="Working" />}</span>
  );
  const row = (b: Bot) => renaming === b.id ? (
    <div key={b.id} className="bot-row active renaming">
      {face(b, 34)}
      <input dir="auto" autoFocus defaultValue={b.name.trim()} maxLength={60} aria-label="Bot name" onFocus={(e) => e.target.select()}
        onBlur={(e) => { const name = e.target.value.trim(); setRenaming(null); if (name && name !== b.name.trim()) patch(b, { name }); }}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); else if (e.key === "Escape") { e.currentTarget.value = b.name; e.currentTarget.blur(); } }} />
    </div>
  ) : (
    <button key={b.id} data-bot={b.id} draggable className={"bot-row" + (b.id === dragging ? " dragged" : "") + (b.id === selected && !group && !today ? " active" : "")} onClick={() => openBot(b.id)} onDoubleClick={() => setRenaming(b.id)} onContextMenu={(e) => botMenu(b, e)} title={compact ? b.name : undefined}>
      {face(b, 34)}
      <span className="bot-text">
        <span className="bot-line">
          <span className="bot-name" dir="auto">{b.name.trim()}</span>
          {b.is_primary ? <span className="star" title="Primary Bot"><Icon name="star" size={11} /></span> : null}
          {b.label && <span className="label-chip">{b.label}</span>}
          <span className="bot-time">{mark(b) ?? shortTime(b.lastTs)}</span>
        </span>
        <span className="bot-preview" dir="auto">{b.attention ? "Needs your OK" : b.running ? "Working…" : b.preview || "No messages yet"}</span>
      </span>
    </button>
  );

  return (
    <div className={"app" + (panel && bot ? " with-panel" : "") + (compact ? " compact" : "") + (bot && inky(bot.color) ? " inky-bot" : "")} style={{ ["--bot" as any]: bot?.color ?? "#8a8f98", ["--on-bot" as any]: onColor(bot?.color ?? "#8a8f98") }} data-accent={state.settings.accent}>
      <aside className="sidebar" aria-label="Chats">
        <div className="side-top">
          <button className="side-search" onClick={() => setModal("palette")} aria-label="Search" title="Search (⌘K)"><Icon name="search" size={14} /><span>Search</span></button>
          <button className="round" aria-label="New Bot or group chat" title="New"
            onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 6, items: [{ label: "New Bot", onClick: () => setModal("new") }, { label: "New group chat", onClick: () => setModal("new-group") }] }); }}><Icon name="plus" /></button>
        </div>
        <nav aria-label="Chats" {...drag}>
          <button className={"bot-row today-link" + (today ? " active" : "")} onClick={() => { setGroupId(null); setToday(true); }} title={compact ? "Today" : undefined}>
            <span className="face today-icon"><Icon name="sun" size={18} /></span>
            <span className="bot-text"><span className="bot-line"><span className="bot-name">Today</span>
              <span className="bot-time">{!!state.held && <span className="held-tag">Stopped</span>}{waitingCount > 0 ? <span className="badge" title="Waiting for your OK">{waitingCount}</span> : null}</span></span></span>
          </button>
          {groups.pinned.length === 0 && emptyZone("pinned", "Pin")}
          {groups.pinned.length > 0 && (
            <div className="tiles" {...zone("pinned")}>
              {groups.pinned.map((b) => (
                <button key={b.id} data-bot={b.id} draggable className={"tile" + (b.id === dragging ? " dragged" : "") + (b.id === selected && !group && !today ? " active" : "")} onClick={() => openBot(b.id)} onContextMenu={(e) => botMenu(b, e)}>
                  <span className="tile-avatar">{face(b, compact ? 34 : 54)}{mark(b)}</span>
                  <span className="tile-name" dir="auto">{b.name.trim()}</span>
                </button>
              ))}
            </div>
          )}
          {state.groups.length > 0 && (
            <div className="section first-section">
              <div className="section-name">Groups</div>
              {state.groups.map((g) => (
                <button key={g.id} className={"bot-row" + (g.id === groupId && !today ? " active" : "")} onClick={() => setGroupId(g.id)} onContextMenu={(e) => groupMenu(g, e)} title={compact ? g.name : undefined}>
                  <span className="stack two">{g.memberIds.slice(0, 2).map((id) => { const b = state.bots.find((x) => x.id === id); return b ? <Avatar key={id} bot={b} size={20} /> : null; })}</span>
                  <span className="bot-text">
                    <span className="bot-line"><span className="bot-name" dir="auto">{g.name}</span><span className="bot-time">{g.unread && (g.id !== groupId || (g.read_at ?? 0) < 0) ? <span className="dot unread" /> : shortTime(g.lastTs)}</span></span>
                    <span className="bot-preview" dir="auto">{g.running ? (asks(g) ? "Needs your OK" : "Working…") : g.preview || `${g.memberIds.length} Bots`}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
          {groups.loose.length === 0 && emptyZone("loose", "No section")}
          {groups.loose.length > 0 && (
            <div className="section loose" {...zone("loose")}>
              {state.groups.length > 0 && <div className="section-name gap">Bots</div>}
              {groups.loose.map(row)}
            </div>
          )}
          {groups.sections.map((s) => (
            <div key={s.name} className="section" {...zone(`s:${s.name}`)}>
              <div className="section-name">{s.name}</div>
              {s.bots.map(row)}
            </div>
          ))}
          {state.bots.length === 0 && <p className="muted small pad no-bots">No Bots yet.</p>}
          {groups.hidden.length > 0 && (
            <div className="section" {...zone("hidden")}>
              <button className="section-name as-button" onClick={() => setShowHidden((v) => !v)}>Hidden Bots ({groups.hidden.length})</button>
              {showHidden && groups.hidden.map(row)}
            </div>
          )}
          {emptyZone("hidden", "Hide")}
        </nav>
        <div className="side-bottom">
          {state.limited
            ? <div className="side-note muted small" title="Keys, saved logins, connecting apps and other setup are done on that Mac.">Showing the Bots on another Mac</div>
            : <button className="side-link" onClick={() => setModal("connectors")}><Icon name="plug" /><span>Connect apps</span>{state.connectors.length > 0 && <span className="count">{state.connectors.length}</span>}</button>}
          <button className="side-link" onClick={() => setModal("settings")}><Icon name="gear" /><span>Settings</span></button>
        </div>
      </aside>

      {today ? (
        <Today state={state} tick={todayTick} onError={setError} openBot={openBot} openGroup={(id) => setGroupId(id)} openPage={openPage} />
      ) : group ? (
        <GroupView key={group.id} group={group} items={groupItems} state={state} onError={setError} refresh={refresh} onDeleted={() => { setGroupId(null); void loadState(); }} openBot={openBot}
          focus={focus} onFocused={() => setFocus(null)} />
      ) : bot && detail?.bot.id === bot.id ? (
        <Chat key={bot.id} bot={bot} detail={detail} state={state} loadEarlier={loadEarlier} loadAll={() => loadDetail(bot.id, true)} panel={panel} setPanel={setPanel} onError={setError} refresh={refresh}
          focus={focus} onFocused={() => setFocus(null)} openPage={openPageHere} />
      ) : (
        <main className={state.bots.length === 0 ? "empty" : "chat"}>
          {state.bots.length === 0 ? (
            <div className="welcome">
              <div className="stack big welcome-faces">{FIRST_FACES.map((f) => <Avatar key={f.id} bot={f} size={64} />)}</div>
              <h1>Meet your first Bot</h1>
              <p>A Bot has a name, one job, a model you choose, and its own computer on this Mac to do the work with.</p>
              {/* Without a key a Bot has nothing to think with, so that comes first and is said here, not found out later. */}
              {!keyed && !state.limited ? <>
                <p>First add a key for the model it will use, such as Claude, OpenAI or Grok. It is kept encrypted on this Mac.</p>
                <div className="row"><button className="primary" onClick={() => setModal("keys")}>Add a model key</button><button onClick={() => setModal("new")}>Create a Bot</button></div>
              </> : <button className="primary" onClick={() => setModal("new")}>Create a Bot</button>}
            </div>
          ) : <Loading chat rows={4} />}
        </main>
      )}

      {bot && detail?.bot.id === bot.id && panel && (
        <RightPanel tab={panel} setTab={setPanel} bot={bot} detail={detail} state={state} tick={tick} refresh={refresh} onError={setError}
          pageId={pageTarget} onPageOpened={() => setPageTarget(null)} />
      )}

      {(modal === "new" || modal === "new-primary") && (
        <NewBot state={state} makePrimary={modal === "new-primary"} startTemplate={modal === "new-primary" ? "Chief of Staff" : undefined}
          onClose={() => setModal(null)} onCreated={async (id) => { await loadState(); openBot(id); setModal(null); }}
          onTeam={async (groupId) => { setModal(null); await loadState(); setGroupId(groupId); }} />
      )}
      {modal === "new-group" && <NewGroup state={state} onClose={() => setModal(null)} onCreated={(id) => { setModal(null); void loadState().then(() => setGroupId(id)); }} />}
      {modal === "primary" && (
        <PrimaryIntro state={state} onClose={() => { localStorage.setItem("botclaw.primaryIntro", "seen"); setModal(null); }}
          onPick={(id) => { localStorage.setItem("botclaw.primaryIntro", "seen"); setModal(null); setSelected(id); act(api("POST", `/api/bots/${id}/primary`, {})); }}
          onCreate={() => { localStorage.setItem("botclaw.primaryIntro", "seen"); setModal("new-primary"); }} />
      )}
      {modal === "connectors" && <Connectors state={state} refresh={refresh} start={appToAdd} close={() => { setModal(null); setAppToAdd(null); }} />}
      {(modal === "settings" || modal === "keys") && <SettingsDialog at={modal === "keys" ? "Models & keys" : "General"} state={state} refresh={refresh} onClose={() => setModal(null)} onError={setError} openBot={(id) => { openBot(id); setModal(null); }} />}
      {modal === "palette" && <Palette state={state} onClose={() => setModal(null)} onPick={(id) => { openBot(id); setModal(null); }}
        onAction={(m) => { if (m === "today") { setModal(null); setGroupId(null); setToday(true); } else setModal(m); }} onFound={onFound} />}
      {menu && <Menu {...menu} onClose={() => setMenu(null)} />}
      {modal === "shortcuts" && <Shortcuts onClose={() => setModal(null)} />}
      <AskBox />
      {offline && <div className="offline" role="status"><i />{state.limited ? "Lost the connection to that Mac." : "KodeBots stopped answering."} Trying again…</div>}
      {notes.length > 0 && (
        <div className="toasts" aria-label="Notifications">
          {notes.length > 1 && <div className="toasts-head"><span>Notifications</span><button className="link" onClick={() => setNotes([])}>Clear all</button></div>}
          {notes.map((n) => (
            <div key={n.id} className={"toast" + (n.error ? "" : " notice")} role={n.error ? "alert" : "status"}>
              <span>{n.text}</span>
              <button className="chip-x" onClick={() => setNotes((cur) => cur.filter((x) => x.id !== n.id))} aria-label="Dismiss"><Icon name="x" size={12} /></button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
