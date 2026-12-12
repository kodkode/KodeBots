// A Bot's Library (as in Grok Bot): what it has made and sent, in one list, newest first. Pages it wrote, pictures
// its steps saved, files it wrote or sent, and links in its replies. Nothing is stored for it: the list is read
// from the Bot's chat and Pages each time, so it cannot drift from them. Only pins are kept.
import fs from "node:fs";
import path from "node:path";
import { all, run } from "./db.ts";
import { resolveInWorkspace } from "./sandbox.ts";
import { privatePath } from "./pictures.ts";

export type LibraryEntry = {
  /** Stable name of the thing, used for pinning: "page:<id>", "image:<path>", "file:<path>", "link:<url>". */
  key: string;
  kind: "page" | "image" | "file" | "link";
  title: string; ts: number; pinned: boolean;
  pageId?: string; shared?: boolean; path?: string; url?: string; size?: number; itemId?: string;
};

const LINK = /\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]{4,1000})\)|(?<![(\w])(https?:\/\/[^\s<>()\]"'`]{4,1000})/g;
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;

function fileSize(rel: string): number | null {
  try { const st = fs.statSync(resolveInWorkspace(rel)); return st.isFile() ? st.size : null; } catch { return null; }
}

export function libraryOf(botId: string, forPhone: boolean): LibraryEntry[] {
  const pins = new Set(all<{ key: string }>("SELECT key FROM library_pins WHERE bot_id = ?", botId).map((p) => p.key));
  const found = new Map<string, LibraryEntry>();
  const add = (e: Omit<LibraryEntry, "pinned">) => {
    const old = found.get(e.key);
    if (!old || e.ts > old.ts) found.set(e.key, { ...e, pinned: pins.has(e.key) });
  };
  for (const p of all("SELECT id, title, updated, share != '' AS shared FROM pages WHERE bot_id = ?", botId)) {
    add({ key: `page:${p.id}`, kind: "page", title: p.title, ts: p.updated, pageId: p.id, shared: !!p.shared });
  }
  // The Bot's own chat, newest first, far enough back for a long-lived Bot without reading everything.
  const rows = all<{ id: string; ts: number; kind: string; data: string }>(
    "SELECT id, ts, kind, data FROM items WHERE bot_id = ? AND group_id = '' AND kind IN ('assistant', 'tool', 'file') ORDER BY ts DESC LIMIT 4000", botId);
  for (const r of rows) {
    let d: any;
    try { d = JSON.parse(r.data); } catch { continue; }
    for (const pic of Array.isArray(d.pics) ? d.pics : []) {
      if (typeof pic === "string") add({ key: `image:${pic}`, kind: "image", title: path.basename(pic), ts: r.ts, path: pic, itemId: r.id });
    }
    if (r.kind === "file" && typeof d.path === "string") {
      add({ key: `${IMAGE.test(d.path) ? "image" : "file"}:${d.path}`, kind: IMAGE.test(d.path) ? "image" : "file", title: d.name || path.basename(d.path), ts: r.ts, path: d.path, itemId: r.id });
    }
    if (r.kind === "tool" && d.tool === "write_file" && d.status === "done" && typeof d.summary === "string") {
      const rel = path.normalize(d.summary.replace(/ \(\d+ chars\)$/, ""));
      if (rel && !rel.startsWith("..")) add({ key: `${IMAGE.test(rel) ? "image" : "file"}:${rel}`, kind: IMAGE.test(rel) ? "image" : "file", title: path.basename(rel), ts: r.ts, path: rel, itemId: r.id });
    }
    if (r.kind === "assistant" && typeof d.text === "string" && d.text.includes("http")) {
      for (const m of d.text.slice(0, 100_000).matchAll(LINK)) {
        const url = (m[2] ?? m[3]).replace(/[.,;:!?]+$/, "");
        let host = "";
        try { host = new URL(url).host.replace(/^www\./, ""); } catch { continue; }
        const label = m[1] && !/^https?:\/\//.test(m[1]) ? m[1].replace(/[*_`]+/g, "").trim() : "";
        add({ key: `link:${url}`, kind: "link", title: label || host, ts: r.ts, url, itemId: r.id });
      }
    }
  }
  const out: LibraryEntry[] = [];
  for (const e of found.values()) {
    if (e.path !== undefined) {
      if (forPhone && privatePath(e.path)) continue;
      const size = fileSize(e.path);
      if (size === null) continue;   // moved or deleted since
      e.size = size;
    }
    out.push(e);
  }
  return out.sort((a, b) => b.ts - a.ts).slice(0, 600);
}

export function pinInLibrary(botId: string, key: string, pinned: boolean) {
  if (pinned) run("INSERT INTO library_pins (bot_id, key, ts) VALUES (?, ?, ?) ON CONFLICT(bot_id, key) DO NOTHING", botId, key, Date.now());
  else run("DELETE FROM library_pins WHERE bot_id = ? AND key = ?", botId, key);
}
