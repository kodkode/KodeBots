import { useEffect, useRef, type ReactNode } from "react";
import Markdown from "react-markdown";
import type { Bot } from "./api.ts";

// BotClaw's own avatar set: six soft shapes in the Bot's colour, with its initial or an uploaded picture.
export const SHAPES: Record<string, string> = {
  squircle: "M50 4C82 4 96 18 96 50S82 96 50 96 4 82 4 50 18 4 50 4Z",
  circle: "M50 4A46 46 0 1 1 50 96A46 46 0 1 1 50 4Z",
  hex: "M58 7.5 86 23.7a16 16 0 0 1 8 13.9v24.8a16 16 0 0 1-8 13.9L58 92.5a16 16 0 0 1-16 0L14 76.3a16 16 0 0 1-8-13.9V37.6a16 16 0 0 1 8-13.9L42 7.5a16 16 0 0 1 16 0Z",
  shield: "M50 5c14 8 26 10 38 10 4 0 6 2 6 6v24c0 24-18 42-40 50a12 12 0 0 1-8 0C24 87 6 69 6 45V21c0-4 2-6 6-6 12 0 24-2 38-10Z",
  drop: "M50 4c6 0 10 5 16 14 12 17 24 30 24 46a40 40 0 0 1-80 0c0-16 12-29 24-46C40 9 44 4 50 4Z",
  flower: "M50 5a24 24 0 0 1 22 14 24 24 0 0 1 9 37 24 24 0 0 1-14 33 24 24 0 0 1-34 0 24 24 0 0 1-14-33 24 24 0 0 1 9-37A24 24 0 0 1 50 5Z",
};
export const COLORS = ["#7c6cf0", "#5b8def", "#3fb6a8", "#63b36a", "#d9a23b", "#e0763a", "#d9534f", "#d4589b", "#8a8f98"];

export function Avatar({ bot, size = 32 }: { bot: Pick<Bot, "id" | "name" | "color" | "shape" | "avatar">; size?: number }) {
  const path = SHAPES[bot.shape] ?? SHAPES.squircle;
  const clip = `clip-${bot.id}-${size}`;
  return (
    <svg className="avatar" width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <defs><clipPath id={clip}><path d={path} /></clipPath></defs>
      <path d={path} fill={bot.color} />
      {bot.avatar
        ? <image href={`/api/bots/${bot.id}/avatar?v=${bot.avatar}`} width="100" height="100" preserveAspectRatio="xMidYMid slice" clipPath={`url(#${clip})`} />
        : <text x="50" y="52" textAnchor="middle" dominantBaseline="central" fontSize="44" fontWeight="650" fill="rgba(0,0,0,0.72)">{bot.name.trim().charAt(0).toUpperCase() || "?"}</text>}
    </svg>
  );
}

const ICONS: Record<string, ReactNode> = {
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></>,
  send: <path d="M12 19V5M6 11l6-6 6 6" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none" />,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1" /></>,
  star: <path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9L3.500 9.7l5.900-.8Z" fill="currentColor" stroke="none" />,
  monitor: <><rect x="3" y="4.5" width="18" height="12" rx="2" /><path d="M8.5 20h7M12 16.500V20" /></>,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  plug: <path d="M9 3v5M15 3v5M6.500 8h11v3a5.500 5.500 0 0 1-11 0ZM12 16.500V21" />,
  file: <><path d="M7 3h7l4 4v14H7Z" /><path d="M14 3v4h4" /></>,
  dots: <><circle cx="5" cy="12" r="1.4" fill="currentColor" /><circle cx="12" cy="12" r="1.4" fill="currentColor" /><circle cx="19" cy="12" r="1.4" fill="currentColor" /></>,
  chevron: <path d="m9 6 6 6-6 6" />,
  sidebar: <><rect x="3" y="4.500" width="18" height="15" rx="2.500" /><path d="M9 4.500v15" /></>,
};
export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}

export function Modal({ title, wide, onClose, children }: { title: string; wide?: boolean; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={"modal" + (wide ? " wide" : "")} role="dialog" aria-label={title}>
        <div className="modal-head"><h2>{title}</h2><button className="round quiet" onClick={onClose} aria-label="Close"><Icon name="x" /></button></div>
        {children}
      </div>
    </div>
  );
}

export type MenuItem = { label: string; onClick: () => void; danger?: boolean } | "-";
export function Menu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", onKey); };
  }, [onClose]);
  const left = Math.min(x, window.innerWidth - 220), top = Math.min(y, window.innerHeight - items.length * 32 - 16);
  return (
    <div className="menu" ref={ref} style={{ left, top }} role="menu">
      {items.map((it, i) => it === "-" ? <hr key={i} /> : (
        <button key={i} role="menuitem" className={it.danger ? "danger-text" : ""} onClick={() => { onClose(); it.onClick(); }}>{it.label}</button>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="toggle-row">
      <span><span className="toggle-label">{label}</span>{hint && <span className="hint-text">{hint}</span>}</span>
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

// Bot-written Markdown, rendered without anything that makes the browser fetch an address by itself.
// A remote image is a request to whatever address the Bot wrote, with whatever it put in that address,
// so images are shown as a link the user can choose to open instead.
export function Md({ children }: { children: string }) {
  return (
    <Markdown
      components={{
        img: ({ src, alt }) => <a href={typeof src === "string" ? src : undefined} target="_blank" rel="noreferrer noopener">[image: {alt || "open"}]</a>,
        a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>,
      }}>
      {children}
    </Markdown>
  );
}

export const timeLabel = (ts: number) => {
  const d = new Date(ts), now = new Date();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return `Today ${time}`;
  const days = (now.getTime() - d.getTime()) / 86400_000;
  return `${d.toLocaleDateString([], days < 6 ? { weekday: "long" } : { month: "short", day: "numeric" })} ${time}`;
};
