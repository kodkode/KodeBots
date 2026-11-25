import { useEffect, useRef, type ReactNode } from "react";
import Markdown from "react-markdown";
import type { Bot } from "./api.ts";

// Avatars in the style the reference app uses: a flat shape in the Bot's colour with two tilted white
// eye bars. The shapes are drawn here from scratch; an uploaded picture replaces the face.
export const SHAPES: Record<string, { d: string; eye: [number, number] }> = {
  circle: { d: "M50 4A46 46 0 1 1 50 96A46 46 0 1 1 50 4Z", eye: [57, 43] },
  blob: { d: "M52 12c26-2 44 14 44 38 0 26-20 40-46 40C24 90 4 78 4 52 4 28 24 14 52 12Z", eye: [59, 46] },
  square: { d: "M30 7h40c15 0 23 8 23 23v40c0 15-8 23-23 23H30C15 93 7 85 7 70V30C7 15 15 7 30 7Z", eye: [57, 43] },
  pill: { d: "M30 23h40a27 27 0 0 1 0 54H30a27 27 0 0 1 0-54Z", eye: [62, 49] },
  triangle: { d: "M50 9c5 0 8 3 11 8l31 54c6 10 0 19-11 19H19C8 90 2 81 8 71l31-54c3-5 6-8 11-8Z", eye: [53, 63] },
  hex: { d: "M58 7.500 86 23.700a16 16 0 0 1 8 13.900v24.800a16 16 0 0 1-8 13.900L58 92.500a16 16 0 0 1-16 0L14 76.300a16 16 0 0 1-8-13.900V37.600a16 16 0 0 1 8-13.900L42 7.500a16 16 0 0 1 16 0Z", eye: [56, 45] },
  cloud: { d: "M27 86a21 21 0 0 1-9-40 25 25 0 0 1 45-17 21 21 0 0 1 24 22 18 18 0 0 1-9 35Z", eye: [54, 57] },
  drop: { d: "M50 4c6 0 10 5 16 14 12 17 24 30 24 46a40 40 0 0 1-80 0c0-16 12-29 24-46C40 9 44 4 50 4Z", eye: [53, 62] },
};
// Black first, as in the reference's picker.
export const COLORS = ["#111111", "#8a6a3c", "#d5534a", "#e07f2e", "#e3a637", "#6fc16d", "#6cb3a4", "#5f8df0", "#8b5cf6", "#de5598", "#777777"];
/** True for a colour so dark it would vanish on the dark theme; such a Bot is drawn white with dark eyes there (see .avatar.inky). */
const inky = (hex: string) => { const n = parseInt(hex.replace("#", ""), 16); return 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) < 40; };

export function Avatar({ bot, size = 32 }: { bot: Pick<Bot, "id" | "name" | "color" | "shape" | "avatar">; size?: number }) {
  const shape = SHAPES[bot.shape] ?? SHAPES.circle;
  const clip = `clip-${bot.id}-${size}`;
  return (
    <svg className={"avatar" + (/^#[0-9a-f]{6}$/i.test(bot.color) && inky(bot.color) ? " inky" : "")} width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <defs><clipPath id={clip}><path d={shape.d} /></clipPath></defs>
      <path className="face-fill" d={shape.d} fill={bot.color} />
      {bot.avatar
        ? <image href={`/api/bots/${bot.id}/avatar?v=${bot.avatar}`} width="100" height="100" preserveAspectRatio="xMidYMid slice" clipPath={`url(#${clip})`} />
        : <g className="eyes" transform={`translate(${shape.eye[0]} ${shape.eye[1]}) rotate(13)`} fill="#fff">
            <rect x="-12" y="-10.500" width="9" height="21" rx="4.500" /><rect x="4" y="-10.500" width="9" height="21" rx="4.500" />
          </g>}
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
  back: <path d="m15 6-6 6 6 6" />,
  wave: <path d="M5 10v4M9 6.500v11M13 9v6M17 4.500v15M21 10v4" />,
  clock: <><circle cx="12" cy="12" r="8.500" /><path d="M12 7.500V12l3 2" /></>,
  share: <><path d="M12 15V4M8 7.500 12 4l4 3.500" /><path d="M6 12v6.500a1.500 1.500 0 0 0 1.500 1.500h9a1.500 1.500 0 0 0 1.500-1.500V12" /></>,
  key: <><circle cx="8" cy="15" r="4" /><path d="m11 12 8-8M16 7l2.500 2.500" /></>,
  chat: <path d="M5 5.500h14a1.500 1.500 0 0 1 1.500 1.500v9a1.500 1.500 0 0 1-1.500 1.500h-7l-4.500 3.500v-3.500H5A1.500 1.500 0 0 1 3.500 16V7A1.500 1.500 0 0 1 5 5.500Z" />,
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
